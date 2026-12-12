"""Autorisations ratées (2.31) : Monsieur n'a pas répondu à temps, Claude a continué sans cette action.
La demande reste ouverte 48 h dans « À décider ». S'il accepte plus tard, l'accord vaut une seule fois, pour cette action exacte,
pendant 24 h, et Claude reçoit un message pour la faire (dans le tour en cours, ou dans un tour qui part tout seul).
État : state/late-perms.json — les actions y sont masquées (redact) ; l'action exacte n'est gardée que par son empreinte."""
import datetime as dt, hashlib, json, threading, time
from core import common, redact
from remote.server import logs

OPEN_H, GRANT_H, MAX = 48, 24, 60
_lock = threading.Lock()
TELL = None   # branché par server.py : transmettre l'accord à la conversation
NOISE = ("description", "timeout", "run_in_background")   # ce que Claude peut formuler autrement sans changer l'action

WAIT_TEXT = ("Monsieur n'a pas répondu à temps : cette action n'est pas faite. Ne la retente pas et ne la contourne pas par un autre moyen. "
             "Continue tout de suite le reste du travail, tout ce qui ne dépend pas d'elle, et dis à la fin ce qui attend son accord. "
             "La demande reste ouverte chez lui : s'il accepte plus tard, tu recevras un message pour la faire.")


def _file():
    return common.state("late-perms.json")


def _load():
    now = time.time()
    d = common.load_json(_file(), []) or []
    return [x for x in d if isinstance(x, dict) and (x["status"] != "open" or now - x["at"] < OPEN_H * 3600) and now - x["at"] < (OPEN_H + GRANT_H) * 3600]


def digest(tool, inp):
    i = {k: (v.strip() if isinstance(v, str) else v) for k, v in (inp or {}).items() if k not in NOISE and v not in (None, "")}
    return hashlib.sha256(json.dumps([tool, i], sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def add(run, tool, inp, shown=None, red=None, text=None):
    """Garde la demande ouverte. None si personne ne pourrait la reprendre (pas de conversation, question de côté)."""
    if not run.session_id or run.meta.get("side") or run.meta.get("ephemeral"):
        return None
    if text is None:
        from remote.server import runs
        text = runs.plain_action(tool, shown or inp)[0]
    x = {"id": "late" + hashlib.sha256(f"{run.id}{tool}{time.time()}".encode()).hexdigest()[:12], "at": time.time(), "ts": common.iso(), "run": run.id, "session": run.session_id,
         "cwd": run.meta.get("cwd"), "agent": run.meta.get("agent"), "model": run.meta.get("model"), "effort": run.meta.get("effort"), "login": run.meta.get("login"),
         "external": bool(run.meta.get("external")), "tool": tool, "text": redact.redact(str(text))[:600], "red": red, "key": digest(tool, inp), "status": "open"}
    with _lock:
        rows = [r for r in _load() if not (r["status"] == "open" and r["session"] == x["session"] and r["key"] == x["key"])]   # la même demande reposée : une seule ligne
        common.save_json(_file(), (rows + [x])[-MAX:])
    return x


def pending():
    return [{"id": x["id"], "run": x["run"], "tool": x["tool"], "kind": "perm", "late": True, "agent": x.get("agent"), "session_id": x["session"], "input": x["text"],
             "red": x.get("red"), "always": None, "ts": x["ts"]} for x in _load() if x["status"] == "open"]


def is_late(pid):
    return str(pid or "").startswith("late")


def decide(pid, decision, login=None):
    if decision not in ("allow", "deny", "always"):
        return False
    with _lock:
        rows = _load()
        x = next((r for r in rows if r["id"] == pid and r["status"] == "open"), None)
        if not x:
            return False
        x["status"] = "refused" if decision == "deny" else "granted"; x["decided"] = time.time()
        common.save_json(_file(), rows)
    from . import auth
    auth.audit("permission-tardive", id=pid, tool=x["tool"], decision=decision, login=login, session=x["session"])
    if x["status"] == "granted" and TELL:
        msg = (f"[Accord donné après coup] Monsieur autorise maintenant l'action restée en attente : {x['tool']} · {x['text']}\n"
               "Fais exactement cette action (l'accord vaut une seule fois, pendant 24 h), puis termine ce qui en dépendait. Si elle n'a plus lieu d'être, dis-le simplement.")
        try:
            TELL(x, msg)
        except Exception as e:
            logs.exc("accord tardif", e)
    return True


def granted(run, tool, inp):
    """Un accord tardif couvre-t-il exactement cette action ? Il est alors consommé."""
    if not run or not run.session_id:
        return False
    k = digest(tool, inp)
    with _lock:
        rows = _load()
        x = next((r for r in rows if r["status"] == "granted" and r["session"] == run.session_id and r["key"] == k and time.time() - r.get("decided", 0) < GRANT_H * 3600), None)
        if not x:
            return False
        x["status"] = "used"
        common.save_json(_file(), rows)
    return True
