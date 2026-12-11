"""Coffre personnel (2.28) : identifiants, cartes bancaires, identités, comptes, Wi-Fi, notes.

Le contenu est chiffré par Windows (DPAPI) pour la session de Monsieur, dans state/coffre.bin. Il n'est jamais donné à Claude
ni aux agents (aucune variable d'environnement, aucun outil), jamais écrit dans un journal, jamais envoyé à un autre PC.
Relire une valeur demande le code PIN ou l'empreinte : cela ouvre une fenêtre de deux minutes pour la session qui l'a demandée."""
import hashlib, json, secrets, threading, time
from core import common
from remote.server.accounts import dpapi

GRACE = 120
MAX_ITEMS, MAX_NAME, MAX_VALUE, MAX_NOTE = 500, 120, 2000, 20_000

# (clé, libellé, genre, secret) — genre : text, url, email, tel, password, number, month, date, multiline
_ADDRESS = [("address", "Adresse", "text", False), ("address2", "Complément d'adresse", "text", False), ("zip", "Code postal", "text", False),
            ("city", "Ville", "text", False), ("region", "Région ou État", "text", False), ("country", "Pays", "text", False)]
TYPES = {
    "login": ("Identifiant", "key", [("site", "Site web", "url", False), ("username", "Nom d'utilisateur ou e-mail", "text", False),
                                     ("password", "Mot de passe", "password", True), ("totp", "Code de secours", "password", True)]),
    "card": ("Carte bancaire", "card", [("holder", "Nom sur la carte", "text", False), ("number", "Numéro de carte", "number", True),
                                        ("expiry", "Expiration (MM/AA)", "month", False), ("cvv", "Cryptogramme (facultatif)", "password", True)] + _ADDRESS),
    "identity": ("Identité et adresse", "agent", [("firstname", "Prénom", "text", False), ("lastname", "Nom", "text", False), ("birthdate", "Date de naissance", "date", False),
                                                  ("email", "E-mail", "email", False), ("phone", "Téléphone", "tel", False)] + _ADDRESS),
    "bank": ("Compte bancaire (IBAN)", "archive", [("holder", "Titulaire", "text", False), ("bank", "Banque", "text", False), ("iban", "IBAN", "text", True), ("bic", "BIC", "text", False)]),
    "wifi": ("Réseau Wi-Fi", "globe", [("network", "Nom du réseau", "text", False), ("password", "Mot de passe", "password", True)]),
    "note": ("Note privée", "file", [("text", "Contenu", "multiline", True)]),
}
_lock = threading.RLock()
_open = {}       # empreinte du jeton de session -> fin de la fenêtre d'affichage


def _file():
    return common.state("coffre.bin")


def _load():
    f = _file()
    if not f.exists():
        return []
    return json.loads(dpapi.unprotect(f.read_bytes()).decode("utf-8")).get("items") or []


def _save(items):
    f = _file()
    tmp = f.with_suffix(".tmp")
    tmp.write_bytes(dpapi.protect(json.dumps({"items": items}, ensure_ascii=False).encode("utf-8")))
    if f.exists():   # la version d'avant reste, chiffrée elle aussi : retour arrière d'un changement
        f.with_suffix(".avant").write_bytes(f.read_bytes())
    tmp.replace(f)


def _log(action, item):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "target": item.get("type"), "undo": "state/coffre.avant = version précédente (chiffrée)"})


def schema():
    return [{"type": t, "name": n, "icon": ic, "fields": [{"key": k, "label": lab, "kind": kind, "secret": s} for k, lab, kind, s in fields]}
            for t, (n, ic, fields) in TYPES.items()]


def _summary(x):
    """Ce que la liste montre : jamais un secret entier."""
    f = x.get("fields") or {}
    t = x["type"]
    if t == "card":
        digits = "".join(c for c in f.get("number", "") if c.isdigit())
        return " · ".join(p for p in (f"•••• {digits[-4:]}" if len(digits) >= 4 else "", f.get("expiry", "")) if p)
    if t == "login":
        return " · ".join(p for p in (f.get("username", ""), f.get("site", "").replace("https://", "").rstrip("/")) if p)
    if t == "identity":
        return " · ".join(p for p in (" ".join(p for p in (f.get("firstname"), f.get("lastname")) if p), f.get("city", "")) if p)
    if t == "bank":
        iban = f.get("iban", "").replace(" ", "")
        return " · ".join(p for p in (f.get("bank", ""), f"•••• {iban[-4:]}" if len(iban) >= 4 else "") if p)
    if t == "wifi":
        return f.get("network", "")
    return ""


def public(x):
    f = x.get("fields") or {}
    secret = {k for k, _, _, s in TYPES[x["type"]][2] if s}
    return {"id": x["id"], "type": x["type"], "name": x["name"], "hint": x.get("hint", ""), "summary": _summary(x), "updated": x.get("updated"),
            "filled": sorted(k for k, v in f.items() if v), "visible": {k: v for k, v in f.items() if v and k not in secret}}


def listing():
    with _lock:
        items = _load()
    return [public(x) for x in sorted(items, key=lambda x: x["name"].casefold())]


def save(body):
    """Crée ou modifie une entrée. Un champ secret absent ou laissé vide garde son ancienne valeur ; « clear » le vide."""
    with _lock:
        items = _load()
        iid = str(body.get("id") or "")
        old = next((x for x in items if x["id"] == iid), None)
        if iid and not old:
            raise KeyError("entrée introuvable")
        kind = old["type"] if old else str(body.get("type") or "")
        if kind not in TYPES:
            raise ValueError("modèle inconnu")
        name = str(body.get("name") or "").strip()
        if not name or len(name) > MAX_NAME:
            raise ValueError(f"donnez un nom ({MAX_NAME} caractères au plus)")
        given = body.get("fields") if isinstance(body.get("fields"), dict) else {}
        clear = set(body.get("clear") or [])
        fields = {}
        for key, label, fkind, secret in TYPES[kind][2]:
            v = given.get(key)
            if v is not None and not isinstance(v, str):
                raise ValueError(f"{label} : texte attendu")
            v = (v or "").strip() if fkind != "multiline" else (v or "")
            if len(v) > (MAX_NOTE if fkind == "multiline" else MAX_VALUE):
                raise ValueError(f"{label} : trop long")
            if not v and old and (secret or key not in given) and key not in clear:
                v = (old.get("fields") or {}).get(key, "")
            if v:
                fields[key] = v
        if not fields:
            raise ValueError("remplissez au moins un champ")
        if not old and len(items) >= MAX_ITEMS:
            raise ValueError("coffre plein")
        item = {"id": old["id"] if old else secrets.token_hex(8), "type": kind, "name": name, "hint": str(body.get("hint") or "").strip()[:300],
                "fields": fields, "updated": common.iso()}
        _save([x for x in items if x["id"] != item["id"]] + [item])
    _log("coffre-modifie" if old else "coffre-ajoute", item)
    return public(item)


def delete(iid):
    with _lock:
        items = _load()
        it = next((x for x in items if x["id"] == iid), None)
        if not it:
            raise KeyError("entrée introuvable")
        _save([x for x in items if x["id"] != iid])
    _log("coffre-supprime", it)


def _key(token):
    return hashlib.sha256((token or "").encode()).hexdigest()


def grant(token):
    with _lock:
        _open[_key(token)] = time.time() + GRACE


def granted(token):
    with _lock:
        return bool(token) and _open.get(_key(token), 0) > time.time()


def lock(token=None):
    with _lock:
        if token is None:
            _open.clear()
        else:
            _open.pop(_key(token), None)


def reveal(iid):
    with _lock:
        it = next((x for x in _load() if x["id"] == iid), None)
    if not it:
        raise KeyError("entrée introuvable")
    return {"id": iid, "fields": it.get("fields") or {}}
