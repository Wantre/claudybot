"""Invité en lecture seule sur UNE conversation (2.22.0).
Monsieur crée un lien pour une conversation, avec une durée (72 h au plus) ; il peut le couper à tout moment.
Le lien ne montre que les messages écrits (les siens et les réponses), secrets masqués : ni réflexion, ni outils, ni
fichiers, ni images, ni le reste de ClaudyBot. Page sans script, réservée au tailnet : pour une personne d'un autre
compte, partagez d'abord ce PC avec elle dans Tailscale. Seule l'empreinte du lien est gardée."""
import hashlib, html, re, secrets, threading, time
from core import common, redact
from remote.server import auth, engine, sessions

MAX_HOURS, MAX_LINKS, SHOWN = 72, 20, 200
_lock = threading.Lock()


def _file():
    return common.state("guests.json")


def _load():
    now = time.time()
    return {k: v for k, v in (common.load_json(_file(), {}) or {}).items() if v.get("expires", 0) > now}


def _hash(token):
    return hashlib.sha256(str(token).encode()).hexdigest()


def _title(session_id):
    h = sessions.history(session_id, 1)
    if not h:
        return None
    engine.apply_meta([h["session"]])
    return str(h["session"].get("title") or "Conversation")[:80]


def create(session_id, hours, login):
    title = _title(str(session_id))
    if title is None:
        raise ValueError("conversation introuvable sur ce PC")
    hours = max(1, min(MAX_HOURS, int(hours or 24)))
    token = secrets.token_urlsafe(24)
    key = _hash(token)
    with _lock:
        d = _load()
        if len(d) >= MAX_LINKS:
            raise ValueError("trop de liens ouverts : coupez-en d'abord")
        d[key] = {"session": str(session_id), "title": title, "created": time.time(), "expires": time.time() + hours * 3600, "views": 0, "by": login}
        common.save_json(_file(), d)
    auth.audit("guest-create", login=login, session=session_id, hours=hours)
    return {"id": key[:12], "path": "/invite/" + token, "expires": d[key]["expires"], "title": title}


def listing(session_id=None):
    return [{"id": k[:12], "session": v["session"], "title": v["title"], "expires": v["expires"], "views": v["views"], "seen": v.get("seen")}
            for k, v in sorted(_load().items(), key=lambda x: -x[1]["created"]) if not session_id or v["session"] == session_id]


def revoke(gid, login):
    with _lock:
        d = _load()
        gone = [k for k in d if k[:12] == str(gid)]
        for k in gone:
            d.pop(k)
        common.save_json(_file(), d)
    if gone:
        auth.audit("guest-revoke", login=login, id=gid)
    return bool(gone)


def render(token, ip):
    """Page HTML, ou None si le lien n'est pas (ou plus) valable."""
    key = _hash(token)
    with _lock:
        d = _load()
        rec = d.get(key)
        if not rec:
            return None
        first = ip not in rec.setdefault("ips", [])
        if first:
            rec["ips"] = (rec["ips"] + [ip])[-10:]
            rec["views"] += 1
        rec["seen"] = time.time()
        common.save_json(_file(), d)
    if first:
        auth.audit("guest-view", ip=ip, session=rec["session"])
    h = sessions.history(rec["session"], 2000)
    items = [x for x in (h or {}).get("items", []) if x.get("kind") == "text" and x.get("role") in ("user", "assistant")][-SHOWN:]
    rows = "".join(f'<section class="{x["role"]}"><h2>{"Question" if x["role"] == "user" else "Claude"}</h2>'
                   f'<div>{html.escape(redact.redact(x["text"]))}</div></section>' for x in items)
    until = time.strftime("%d/%m à %H:%M", time.localtime(rec["expires"]))
    live = '<meta http-equiv="refresh" content="20">' if h and h.get("active") else ""
    return ("<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
            f"<meta name=\"robots\" content=\"noindex\">{live}<title>{html.escape(redact.redact(rec['title']))}</title><style>"
            ":root{color-scheme:light dark}body{margin:0 auto;max-width:44rem;padding:20px 16px 48px;font:16px/1.55 system-ui,sans-serif}"
            "h1{font:600 1.35rem/1.3 Georgia,serif;margin:0 0 4px}p.note{opacity:.65;font-size:.85rem;margin:0 0 24px}"
            "section{margin:0 0 20px}h2{font-size:.8rem;opacity:.6;margin:0 0 4px}div{white-space:pre-wrap;overflow-wrap:anywhere}"
            "section.user div{background:rgba(196,98,45,.12);border-radius:14px;padding:10px 14px}</style></head><body>"
            f"<h1>{html.escape(redact.redact(rec['title']))}</h1><p class=\"note\">Lecture seule, lien valable jusqu'au {until}."
            f"{' La page se rafraîchit tant que la conversation avance.' if live else ''}</p>{rows or '<p>Rien à montrer pour l’instant.</p>'}</body></html>")


def token_ok(token):
    return bool(re.fullmatch(r"[A-Za-z0-9_-]{32}", str(token)))
