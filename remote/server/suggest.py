"""Routines suggérées (2.16.0) : un agent propose, Monsieur touche « Ajouter » ou « Ignorer ».
Une suggestion ne crée rien et ne lance rien tant que Monsieur n'a pas ajouté. Une suggestion ignorée n'est pas reproposée."""
import secrets, threading
from core import common

MAX_PENDING_PER_RUN = 3
_lock = threading.Lock()

def _file():
    return common.state("suggestions.json")

def _load():
    return (common.load_json(_file(), {}) or {}).get("items") or []

def _save(items):
    common.save_json(_file(), {"items": items[-200:]})

def _key(name, schedule):
    return f"{' '.join(str(name).lower().split())}|{' '.join(str(schedule).split())}"

def public(s):
    from remote.server import taskboard
    return {k: s.get(k) for k in ("id", "name", "schedule", "prompt", "agent", "why", "session", "status", "routine", "ts")} | {"when": taskboard.human(s["schedule"])}

def propose(body, parent):
    from remote.server import taskboard
    name = " ".join(str(body.get("name") or "").split())[:80]
    sched = " ".join(str(body.get("schedule") or "").split())[:80]
    prompt = str(body.get("prompt") or "").strip()[:4000]
    if not name or not prompt:
        return {"error": "nom et consigne (prompt) requis"}
    if not taskboard.valid_schedule(sched):
        return {"error": "horaire invalide (cron 5 champs, @every 30m, @daily) ; 5 min au minimum"}
    with _lock:
        items = _load()
        same = next((s for s in items if _key(s["name"], s["schedule"]) == _key(name, sched)), None)
        if same:
            return {"ok": False, "status": same["status"], "note": {"ignored": "Monsieur a déjà ignoré cette suggestion : n'insiste pas.",
                    "added": "Cette routine existe déjà.", "pending": "Déjà proposée, en attente."}.get(same["status"], "")}
        if parent.meta.get("suggested", 0) >= MAX_PENDING_PER_RUN:
            return {"error": f"{MAX_PENDING_PER_RUN} suggestions au plus par tour"}
        agent = str(body.get("agent") or parent.meta.get("agent") or "") or None
        if agent and not common.p("agents", agent).is_dir():
            agent = None
        s = {"id": secrets.token_hex(6), "name": name, "schedule": sched, "prompt": prompt, "agent": agent,
             "why": str(body.get("why") or "").strip()[:300], "session": parent.session_id, "run": parent.id, "status": "pending", "ts": common.iso()}
        items.append(s)
        _save(items)
        parent.meta["suggested"] = parent.meta.get("suggested", 0) + 1
    parent.emit({"t": "suggest", "suggestion": public(s)})
    return {"ok": True, "status": "proposée à Monsieur (carte Ajouter / Ignorer) ; ne la crée pas toi-même"}

def listing(session=None):
    items = _load()
    if session:
        return [public(s) for s in items if s.get("session") == session]
    return [public(s) for s in items if s["status"] == "pending"]

def decide(sid, action, login=None):
    from remote.server import taskboard, auth
    if action not in ("add", "ignore"):
        raise ValueError("action inconnue")
    with _lock:
        items = _load()
        s = next((x for x in items if x["id"] == sid), None)
        if not s:
            raise LookupError("suggestion introuvable")
        if s["status"] != "pending":
            return public(s)
        if action == "add":
            r = taskboard.routine_save({"name": s["name"], "schedule": s["schedule"], "prompt": s["prompt"], "agent": s["agent"],
                                        "model": "haiku", "enabled": True}, login)
            s.update(status="added", routine=r["id"])
        else:
            s["status"] = "ignored"
        _save(items)
    auth.audit("routine-suggestion", id=sid, action=action, login=login)
    return public(s)
