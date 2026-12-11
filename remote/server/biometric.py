"""Déverrouillage par empreinte du téléphone (2.21.0).
La clé privée reste dans le coffre matériel d'Android et ne sert qu'après l'empreinte. Le PC ne garde que la clé
publique, enregistrée depuis une session ouverte avec le PIN. Pour déverrouiller, le téléphone signe un défi à usage
unique (60 s). Changer le PIN efface les empreintes enregistrées. Le même téléphone vaut pour tous les PC appairés."""
import base64, hashlib, secrets, threading, time
from core import common
from remote.server import auth, cng

_challenges = {}   # défi -> (id de clé, expiration)
_lock = threading.Lock()
MAX_KEYS = 10


def _file():
    return common.state("biometric.json")


def _load():
    return common.load_json(_file(), {}) or {}


def listing(login):
    return [{"id": k, "name": v["name"], "added": v["added"]} for k, v in _load().items() if v.get("login") == login]


def enroll(key_b64, name, login):
    """Retourne l'enregistrement (à recopier sur les autres PC)."""
    try:
        der = base64.b64decode(str(key_b64), validate=True)
        cng.public_from_spki(der)
    except Exception:
        raise ValueError("clé du téléphone illisible")
    kid = hashlib.sha256(der).hexdigest()[:16]
    rec = {"pub": base64.b64encode(der).decode(), "name": str(name or "Téléphone")[:40], "login": login, "added": common.iso()}
    with _lock:
        d = _load()
        if kid not in d and len(d) >= MAX_KEYS:
            raise ValueError("trop de téléphones enregistrés : retirez-en un")
        d[kid] = rec
        common.save_json(_file(), d)
    auth.audit("bio-enroll", login=login, key=kid, name=rec["name"])
    return {"id": kid, **rec}


def accept(rec):
    """Enregistrement recopié par un autre PC appairé."""
    der = base64.b64decode(str(rec.get("pub")), validate=True)
    cng.public_from_spki(der)
    kid = hashlib.sha256(der).hexdigest()[:16]
    login = str(rec.get("login"))
    if login.lower() not in [a.lower() for a in auth.cfg().get("allowed_logins", [])]:
        raise ValueError("compte non autorisé")
    with _lock:
        d = _load()
        d[kid] = {"pub": rec["pub"], "name": str(rec.get("name"))[:40], "login": login, "added": str(rec.get("added"))[:32]}
        common.save_json(_file(), d)
    return kid


def revoke(kid, login=None):
    with _lock:
        d = _load()
        if kid == "*":
            gone = list(d)
            d = {}
        else:
            gone = [kid] if kid in d and (login is None or d[kid].get("login") == login) else []
            for k in gone:
                d.pop(k)
        common.save_json(_file(), d)
    if gone:
        auth.audit("bio-revoke", login=login, keys=len(gone))
    return len(gone)


def challenge(kid, login):
    rec = _load().get(str(kid))
    if not rec or rec.get("login") != login:
        raise LookupError("empreinte non enregistrée sur ce PC")
    c = secrets.token_urlsafe(32)
    with _lock:
        now = time.time()
        for k in [k for k, v in _challenges.items() if v[1] < now]:
            del _challenges[k]
        if len(_challenges) > 50:
            _challenges.clear()
        _challenges[c] = (str(kid), now + 60)
    return c


def check(kid, chal, signature_b64, login, ip):
    """La signature du défi est-elle bonne ? Rend le code HTTP (200, 401, 429) ; mêmes limites d'essais que l'ouverture."""
    key = f"bio|{login}|{ip}"
    if auth.rate_limited(key):
        return 429
    with _lock:
        hit = _challenges.pop(str(chal), None)   # un défi ne sert qu'une fois
    rec = _load().get(str(kid))
    ok = False
    if hit and hit[0] == str(kid) and hit[1] > time.time() and rec and rec.get("login") == login:
        try:
            pub = cng.public_from_spki(base64.b64decode(rec["pub"]))
            ok = cng.verify(pub, ("cbr-unlock:" + str(chal)).encode(), cng.sig_from_der(base64.b64decode(str(signature_b64), validate=True)))
        except Exception:
            ok = False
    if not ok:
        auth.note_failure(key)
        auth.audit("bio-fail", login=login, ip=ip)
        return 401
    return 200


def unlock(kid, chal, signature_b64, login, ip):
    """(jeton de session, code HTTP)."""
    code = check(kid, chal, signature_b64, login, ip)
    if code != 200:
        return None, code
    tok = auth.new_session(login, ip, via="empreinte")
    auth.trust_device(ip, login, time.time() + auth.ttl(), "empreinte")
    auth.audit("login", login=login, ip=ip, via="empreinte")
    return tok, 200
