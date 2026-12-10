"""File d'attente qui repart seule (2.19) : un tour arrêté par la limite reprend à la réinitialisation.

Une seule attente par conversation. Rien n'est lancé sans que Monsieur l'ait demandé."""
import datetime as dt, secrets, threading
from core import common, redact
from remote.server import logs, quota

UTC = dt.timezone.utc
DEFAULT = "La limite est réinitialisée : reprends ta tâche là où elle s'est arrêtée."
STARTER = None          # fourni par server.py : (élément) -> identifiant du tour lancé
BUSY = None             # fourni par server.py : (session) -> un tour est déjà en cours
_lock = threading.RLock()


def _file():
    return common.state("resume-queue.json")


def _load():
    return (common.load_json(_file(), {}) or {}).get("items") or []


def _save(items):
    done = [x for x in items if x["status"] != "waiting"][-20:]
    common.save_json(_file(), {"items": [x for x in items if x["status"] == "waiting"] + done})


def listing():
    with _lock:
        items = _load()
    nr = quota.next_reset()
    return {"items": sorted(items, key=lambda x: (x["status"] != "waiting", x["at"])), "next_reset": nr.isoformat() if nr else None}


def add(session, cwd, message=None, model="auto", agent=None, mode="default", at=None, title="", login=None):
    now = dt.datetime.now(UTC)
    if at:
        when = quota.when(at)
        if not when or when <= now or when > now + dt.timedelta(days=8):
            raise ValueError("heure de reprise invalide (dans le futur, huit jours au plus)")
    else:
        nr = quota.next_reset()
        if not nr:
            raise ValueError("heure de réinitialisation inconnue : choisissez-la")
        when = nr + dt.timedelta(seconds=90)
    item = {"id": secrets.token_hex(6), "session": session, "cwd": cwd, "message": (message or DEFAULT).strip()[:8000], "model": model, "agent": agent,
            "mode": mode, "at": when.isoformat(timespec="seconds"), "created": common.iso(), "status": "waiting", "title": redact.redact(title)[:80], "login": login}
    with _lock:
        items = [x for x in _load() if not (x["session"] == session and x["status"] == "waiting")]
        _save(items + [item])
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "resume-queue", "target": session, "undo": "annuler dans Limites"})
    return item


def action(iid, what):
    with _lock:
        items = _load()
        it = next((x for x in items if x["id"] == iid), None)
        if not it:
            raise KeyError("reprise introuvable")
        if it["status"] != "waiting":
            raise ValueError("cette reprise n'est plus en attente")
        if what == "cancel":
            it["status"] = "cancelled"
        elif what == "now":
            it["at"] = dt.datetime.now(UTC).isoformat(timespec="seconds")
        else:
            raise ValueError("action inconnue")
        _save(items)
    if what == "now":
        tick()
    return listing()


def tick(now=None):
    """Lance les reprises arrivées à l'heure (appelé par le planificateur)."""
    now = now or dt.datetime.now(UTC)
    with _lock:
        items = _load()
        started = []
        for it in items:
            if it["status"] != "waiting" or (quota.when(it["at"]) or now) > now or not STARTER or (BUSY and BUSY(it["session"])):
                continue
            try:
                it["run"] = STARTER(it)
                it["status"] = "started"
                started.append(it["id"])
                logs.log("info", "reprise automatique lancée")
            except Exception as e:
                it["status"], it["error"] = "failed", redact.redact(str(e))[:200]
                logs.exc("reprise automatique", e)
        if any(x["status"] != "waiting" for x in items):
            _save(items)
    return started
