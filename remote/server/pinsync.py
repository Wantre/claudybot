"""Un seul PIN pour tous les PC de Monsieur.
- PIN créé sur un PC : copié sur les PC qui n'en ont pas encore (jamais d'écrasement).
- PIN changé (avec l'ancien PIN) : copié partout (c'est l'action explicite de Monsieur).
- Un PC sans PIN va le chercher chez ses pairs (au démarrage puis toutes les minutes tant qu'il n'en a pas).
Seule l'empreinte (PBKDF2 / scrypt) circule, et seulement entre PC appairés (identité Tailscale ou jeton de relais)."""
import json, threading, time
from core import vault
from remote.server import auth

PEERS = lambda: {}          # branché par server.py (peers, peer_open) : pas de réimport du module principal
OPEN = None

def _hd():
    hd = {"Content-Type": "application/json", "X-CBR": "1", "X-CBR-Login": (auth.cfg().get("allowed_logins") or [""])[0]}
    try:
        tok = vault.get("REMOTE_PROXY_TOKEN")
    except BaseException:
        tok = None
    if tok:
        hd["X-CBR-Proxy-Token"] = tok
    return hd

def set_hash(h):
    """Range une empreinte reçue d'un pair : coffre d'abord, sinon fichier (ACL utilisateur)."""
    if not (isinstance(h, str) and h.split("$")[0] in ("pbkdf2", "scrypt") and len(h) < 400):
        raise ValueError("empreinte invalide")
    try:
        vault.set_secret("REMOTE_PIN_HASH", h)
        if vault.get("REMOTE_PIN_HASH") == h:
            try:
                auth._pin_file().unlink()
            except OSError:
                pass
            return "vault"
    except BaseException:
        pass
    from core import common
    common.save_json(auth._pin_file(), {"hash": h, "ts": common.iso(), "from": "pair"})
    return "file"

def push(force=False):
    h = auth.pin_stored()
    if not h:
        return {}
    out = {}
    for name, peer in PEERS().items():
        try:
            r, _ = OPEN(peer, "/api/peer/pin", _hd(), data=json.dumps({"hash": h, "force": bool(force)}).encode(), method="POST", timeout=8)
            out[name] = json.loads(r.read() or b"{}").get("result") or getattr(r, "code", "?")
        except Exception as e:
            out[name] = type(e).__name__
    auth.audit("pin-sync-push", force=bool(force), result=out)
    return out

def pull():
    if auth.pin_is_set():
        return None
    for name, peer in PEERS().items():
        try:
            r, _ = OPEN(peer, "/api/peer/pin", _hd(), timeout=8)
            if getattr(r, "code", 200) >= 400:
                continue
            h = json.loads(r.read() or b"{}").get("hash")
            if h and not auth.pin_is_set():
                where = set_hash(h); auth.audit("pin-sync-pull", source=name, store=where)
                return name
        except Exception:
            continue
    return None

def push_async(force=False):
    threading.Thread(target=push, args=(force,), daemon=True).start()

def loop():
    time.sleep(5)
    try:
        pull_devices()
    except Exception:
        pass
    while True:
        try:
            pull()
        except Exception:
            pass
        time.sleep(60 if not auth.pin_is_set() else 600)

def handle(method, body):
    """/api/peer/pin — appelé seulement par un pair (le serveur vérifie `proxied`)."""
    if method == "GET":
        return {"hash": auth.pin_stored()}
    h, force = (body or {}).get("hash"), bool((body or {}).get("force"))
    if auth.pin_is_set() and not force:
        return {"result": "déjà défini"}
    where = set_hash(h); auth.audit("pin-sync-received", force=force, store=where)
    return {"result": "copié"}

# ---- Appareils déverrouillés : partagés entre PC (le téléphone ne retape pas le PIN en changeant de PC)
def push_device(ip, login, exp):
    def run():
        out = {}
        for name, peer in PEERS().items():
            try:
                r, _ = OPEN(peer, "/api/peer/device", _hd(), data=json.dumps({"ip": ip, "login": login, "exp": exp}).encode(), method="POST", timeout=8)
                out[name] = getattr(r, "status", None) or getattr(r, "code", "?")
            except Exception as e:
                out[name] = type(e).__name__
        auth.audit("device-sync-push", ip=ip, revoke=exp <= time.time(), result=out)
    threading.Thread(target=run, daemon=True).start()

def pull_devices():
    """Au démarrage : récupère les appareils déjà déverrouillés chez les pairs."""
    for name, peer in PEERS().items():
        try:
            r, _ = OPEN(peer, "/api/peer/device", _hd(), timeout=8)
            if getattr(r, "code", 200) >= 400:
                continue
            for ip, d in (json.loads(r.read() or b"{}").get("devices") or {}).items():
                if not auth.device_ok(ip, d.get("login")):
                    auth.trust_device(ip, d.get("login"), float(d.get("exp", 0)), "pair:" + name)
        except Exception:
            continue

def handle_device(method, body):
    if method == "GET":
        return {"devices": auth.devices_for_sync()}
    b = body or {}
    allowed = [a.lower() for a in auth.cfg().get("allowed_logins", [])]
    if str(b.get("login", "")).lower() not in allowed:
        raise ValueError("compte non autorisé")
    ok = auth.trust_device(str(b.get("ip", "")), b["login"], float(b.get("exp", 0)), "pair")
    auth.audit("device-sync-received", ip=b.get("ip"), revoke=float(b.get("exp", 0)) <= time.time(), ok=ok)
    return {"ok": ok}
