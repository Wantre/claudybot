"""Tâches et routines (2.14.0) : éditeur de tâches (CB-n), éditeur de routines, aperçu des prochains passages,
historique des modifications (qui, quand) et retour arrière. Toute écriture garde l'ancienne version dans
state/backups/ (tâches : tasks-*.json ; routines : routines/<id>-*.json) et s'inscrit dans state/changes.jsonl.
Une action faite par Monsieur dans l'app vaut son accord (economie-tokens §11) ; les agents passent toujours par
routine_save (agentlink), soumis à son accord sur le téléphone."""
import re, time, json, pathlib, datetime, unicodedata
from core import common, routines as R, cron, tasks as T

STATUSES = ("todo", "doing", "blocked", "review", "done")
MODELS = ("auto", "haiku", "sonnet", "opus")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

def _log(action, target, **kw):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "target": target, "source": "remote", **kw})

def _clean(s, n):
    return re.sub(r"[\x00-\x08\x0b-\x1f]", "", str(s or "")).strip()[:n]

# ------------------------------------------------------------------ tâches
def _tasks_db():
    return common.load_json(T.F(), {"next": 1, "prefix": "CB", "tasks": []})

def _tasks_save(db, why):
    f = T.F()
    if f.exists():
        b = common.state("backups", f"tasks-{time.strftime('%Y%m%d-%H%M%S')}.json")
        b.parent.mkdir(parents=True, exist_ok=True); b.write_bytes(f.read_bytes())
        olds = sorted(b.parent.glob("tasks-*.json"))
        for o in olds[:-60]:   # on garde les 60 dernières versions
            o.unlink(missing_ok=True)
    common.save_json(f, db)

def _due_label(d):
    if not d or not _DATE.match(d):
        return d or None
    try:
        dd = datetime.date.fromisoformat(d)
    except ValueError:
        return d
    delta = (dd - datetime.date.today()).days
    if delta == 0: return "aujourd'hui"
    if delta == 1: return "demain"
    if delta == -1: return "hier"
    if 1 < delta < 7: return ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"][dd.weekday()]
    return dd.strftime("%d/%m")

PR_RE = re.compile(r"https://github\.com/[\w.-]+/[\w.-]+/pull/\d+")

def _live(t):
    """Tour en cours d'une tâche confiée à Claude : (en cours ?, conversation)."""
    from remote.server import runs
    run = runs.RUNS.get(t.get("run") or "")
    return (bool(run) and not run.done, (run.session_id if run else None) or t.get("session"))

def task_public(t):
    st = t.get("status") if t.get("status") in STATUSES else "todo"
    due = t.get("due")
    overdue = bool(due and _DATE.match(due) and st != "done" and due < datetime.date.today().isoformat())
    return {"id": t["id"], "title": t.get("title") or "", "project": t.get("tag") or "ClaudyBot", "tag": t.get("tag"), "status": st,
            "agent": t.get("agent"), "due": _due_label(due), "due_date": due if due and _DATE.match(due) else None, "overdue": overdue,
            "desc": t.get("desc") or "", "notes": (t.get("notes") or [])[-20:], "created": t.get("created"), "updated": t.get("updated"),
            "by": t.get("by"), "session": _live(t)[1], "running": _live(t)[0], "pr": t.get("pr")}

def tasks_list():
    return [task_public(t) for t in _tasks_db()["tasks"][-200:]]

def _find(db, tid):
    for t in db["tasks"]:
        if t["id"].lower() == str(tid or "").lower():
            return t
    raise LookupError("tâche introuvable")

def _apply_fields(t, b):
    if "title" in b:
        v = _clean(b["title"], 200)
        if not v:
            raise ValueError("titre vide")
        t["title"] = v
    if "status" in b:
        if b["status"] not in STATUSES:
            raise ValueError("statut inconnu")
        t["status"] = b["status"]
    if "agent" in b:
        t["agent"] = _clean(b["agent"], 60) or None
    if "tag" in b or "project" in b:
        t["tag"] = _clean(b.get("tag", b.get("project")), 60) or None
    if "desc" in b:
        t["desc"] = _clean(b["desc"], 4000) or None
    if "pr" in b:
        v = _clean(b["pr"], 300)
        if v and not PR_RE.fullmatch(v):
            raise ValueError("lien de PR attendu : https://github.com/…/pull/123")
        t["pr"] = v or None
    if "due" in b:
        d = _clean(b["due"], 10)
        if d and not _DATE.match(d):
            raise ValueError("échéance : AAAA-MM-JJ")
        t["due"] = d or None

def task_op(b, login=None):
    a = b.get("action")
    db = _tasks_db()
    if a == "add":
        if not _clean(b.get("title"), 200):
            raise ValueError("titre vide")
        tid = f"{db.get('prefix', 'CB')}-{db.get('next', 1)}"; db["next"] = db.get("next", 1) + 1
        t = {"id": tid, "title": "", "status": "todo", "agent": None, "tag": None, "created": common.iso(), "notes": [], "by": "remote"}
        _apply_fields(t, b); db["tasks"].append(t)
        _tasks_save(db, "add"); _log("task-add", tid, title=t["title"], undo=f"supprimer la tâche {tid}")
        return {"ok": True, "task": task_public(t)}
    if a == "restore":   # annuler une suppression (bouton « Annuler » de l'app)
        x = b.get("task") or {}
        if not isinstance(x, dict) or not x.get("id") or any(y["id"].lower() == str(x["id"]).lower() for y in db["tasks"]):
            raise ValueError("rien à restaurer")
        keep = {k: x.get(k) for k in ("id", "title", "status", "agent", "tag", "created", "notes", "due", "desc", "by", "updated", "session", "pr")}
        db["tasks"].append(keep); _tasks_save(db, "restore"); _log("task-restore", keep["id"])
        return {"ok": True, "task": task_public(keep)}
    t = _find(db, b.get("id"))
    if a == "update":
        before = {k: t.get(k) for k in ("title", "status", "agent", "tag", "desc", "due")}
        _apply_fields(t, b); t["updated"] = common.iso()
        if before.get("status") != t.get("status"):
            t.setdefault("notes", []).append(f"{common.iso()} [{t['status']}] depuis l'app")
        _tasks_save(db, "update"); _log("task-edit", t["id"], undo=json.dumps(before, ensure_ascii=False))
        return {"ok": True, "task": task_public(t)}
    if a == "note":
        n = _clean(b.get("text"), 1000)
        if not n:
            raise ValueError("note vide")
        t.setdefault("notes", []).append(f"{common.iso()} {n}"); t["updated"] = common.iso()
        _tasks_save(db, "note"); return {"ok": True, "task": task_public(t)}
    if a == "delete":
        db["tasks"] = [x for x in db["tasks"] if x is not t]
        _tasks_save(db, "delete"); _log("task-delete", t["id"], undo="restaurer : " + json.dumps(t, ensure_ascii=False)[:1500])
        return {"ok": True, "deleted": t["id"], "task": t}
    if a == "toggle":
        t["status"] = "todo" if t.get("status") == "done" else "done"; t["updated"] = common.iso()
        t.setdefault("notes", []).append(f"{common.iso()} [{t['status']}] depuis le téléphone")
        _tasks_save(db, "toggle"); return {"ok": True, "task": task_public(t)}
    raise ValueError("action inconnue")

def task_start(b, port, login=None, cwd_ok=None):
    """« Confier à Claude » : un vrai tour (autorisations sur le téléphone), la tâche garde sa conversation et sa PR."""
    from core import redact
    from remote.server import runs, agenthome, modes, engine, claudy_ext, push, logs
    db = _tasks_db()
    t = _find(db, b.get("id"))
    if _live(t)[0]:
        raise ValueError("cette tâche est déjà en cours")
    agent = _clean(b.get("agent", t.get("agent")), 60) or None
    cwd = _clean(b.get("cwd"), 400) or None
    if agent and not any(a["slug"] == agent and not agenthome._blocked(a) for a in agenthome._agents()):
        raise ValueError("agent inconnu")
    if cwd and not (cwd_ok and cwd_ok(cwd)):
        raise ValueError("dossier non autorisé")
    dirs, args = [], []
    if agent:
        home = str(agenthome.agent_cwd(agent, create=True))
        cwd = cwd or home
        dirs, args = agenthome.prepare(agent, cwd), list(agenthome.inline_args(agent))
    cwd = cwd or str(common.root())
    args += modes.append_args()
    notes = "\n".join("- " + n[:300] for n in (t.get("notes") or [])[-6:])
    prompt = (f"Tâche {t['id']} confiée par Monsieur : {t.get('title')}\n" + (f"\n{t['desc']}\n" if t.get("desc") else "")
              + (f"\nNotes précédentes :\n{notes}\n" if notes else "")
              + "\nFais la tâche. Termine par un compte rendu court : ce qui est fait, ce qui reste, et le lien de la PR si tu en as ouvert une.")
    try:
        acct = claudy_ext.account_for("auto", prompt, None, None)
    except Exception:
        acct = None
    tid = t["id"]

    def done(run):
        last = next((e for e in reversed(run.events) if e.get("t") == "done"), {})
        ok = bool(last) and not last.get("is_error")
        text = redact.redact(str(last.get("result") or last.get("error") or "tour interrompu")).strip()
        seen = " ".join(str(e.get("text") or "") for e in run.events if e.get("t") in ("tool_result", "text")) + " " + text
        found = PR_RE.findall(seen)
        d2 = _tasks_db()
        try:
            x = _find(d2, tid)
        except LookupError:
            return
        x.update(status="review" if ok else "blocked", session=run.session_id, updated=common.iso())
        x.pop("run", None)
        if found:
            x["pr"] = found[-1]
        x.setdefault("notes", []).append(f"{common.iso()} [{x['status']}] {text[:600]}")
        _tasks_save(d2, "claude")
        if run.session_id:
            try:
                engine.meta_set(run.session_id, title=f"{tid} · {x.get('title')}"[:80], tags=["tâche"])
            except Exception as e:
                logs.exc("tâche", e)
        try:
            push.notify(f"{tid} {'à relire' if ok else 'bloquée'}", x.get("title") or "", "/#/taches", kind="routine" if ok else "fail")
        except Exception:
            pass

    run = runs.start(port, prompt, cwd, None, "auto", None, agent, done, login, False, dirs, "default", account=acct, agent_args=args)
    run.meta["task"] = tid
    db = _tasks_db()
    t = _find(db, tid)
    t.update(status="doing", agent=agent, run=run.id, updated=common.iso())
    t.pop("session", None)
    t.setdefault("notes", []).append(f"{common.iso()} [doing] confiée à {agent or 'Claude'}")
    _tasks_save(db, "start")
    _log("task-start", tid, by="remote")
    return {"ok": True, "run": run.id, "task": task_public(t)}

_pr_cache = {}

def pr_state(url):
    """État réel d'une PR par le `gh` du PC (lecture seule, gardé 2 minutes)."""
    import shutil, subprocess
    if not PR_RE.fullmatch(url or ""):
        raise ValueError("pas de PR")
    hit = _pr_cache.get(url)
    if hit and time.time() - hit[0] < 120:
        return hit[1]
    gh = shutil.which("gh")
    if not gh:
        return {"url": url, "error": "gh n'est pas installé sur ce PC"}
    try:
        cp = subprocess.run([gh, "pr", "view", url, "--json", "state,title,isDraft,reviewDecision,statusCheckRollup"], capture_output=True,
                            text=True, encoding="utf-8", errors="replace", timeout=25, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        d = json.loads(cp.stdout or "{}")
        if not d:
            return {"url": url, "error": "état indisponible (gh non connecté ou PR inaccessible)"}
        checks = [str(c.get("conclusion") or c.get("state") or c.get("status") or "") for c in d.get("statusCheckRollup") or []]
        bad = sum(c in ("FAILURE", "ERROR", "TIMED_OUT", "CANCELLED") for c in checks)
        out = {"url": url, "state": "DRAFT" if d.get("isDraft") and d.get("state") == "OPEN" else d.get("state"), "title": str(d.get("title") or "")[:160],
               "review": d.get("reviewDecision") or None, "checks": len(checks), "failed": bad}
    except Exception as e:
        out = {"url": url, "error": f"état indisponible ({type(e).__name__})"}
    _pr_cache[url] = (time.time(), out)
    return out

# ------------------------------------------------------------------ routines
def human(s):
    from remote.server import engine
    return engine.human_schedule(s)

def next_runs(sched, n=5):
    sched = (sched or "").strip()
    m = re.fullmatch(r"@every\s+(\d+)\s*([mh])", sched)
    now = common.now()
    if m:
        step = datetime.timedelta(minutes=int(m.group(1)) * (1 if m.group(2) == "m" else 60))
        return [(now + step * (i + 1)).isoformat(timespec="minutes") for i in range(n)]
    out, t = [], now
    for _ in range(n):
        t = cron.next_run(sched, t, horizon_min=60 * 24 * 32)
        if not t:
            break
        out.append(t.isoformat(timespec="minutes"))
    return out

def valid_schedule(sched):
    sched = (sched or "").strip()
    if re.fullmatch(r"@every\s+([1-9]\d*)\s*[mh]", sched):
        return int(re.match(r"@every\s+(\d+)", sched).group(1)) >= 5 or sched.endswith("h")   # pas plus souvent que toutes les 5 min
    if sched in cron.ALIASES:
        return True
    parts = sched.split()
    if len(parts) != 5:
        return False
    try:
        return bool(next_runs(sched, 1))
    except Exception:
        return False

def preview(b):
    sched = _clean(b.get("schedule"), 80)
    if not valid_schedule(sched):
        if re.fullmatch(r"@every\s+\d+\s*m", sched or ""):
            return {"ok": False, "error": "trop fréquent : une routine tourne au plus toutes les 5 min"}
        return {"ok": False, "error": "horaire invalide (ex. 0 8 * * *, 30 9 * * 1-5, @every 30m, @daily)"}
    return {"ok": True, "schedule": sched, "when": human(sched), "next": next_runs(sched, 5)}

def _backups(rid):
    d = common.state("backups", "routines")
    return sorted(d.glob(f"{rid}-*.json")) if d.exists() else []

def _by_label(by):
    by = by or ""
    if by.startswith("agent:"):
        return "agent " + by[6:]
    return {"remote": "vous, depuis l'app", "": "vous"}.get(by, by)

def routine_detail(rid):
    from remote.server import triggers
    r = R.get(rid) if any(x["id"] == rid for x in R.load_all()) else None
    if not r:
        raise LookupError("routine inconnue")
    f = r.pop("_file", None)
    hist = [x for x in common.read_jsonl(common.state("changes.jsonl"))[-4000:] if x.get("target") == rid and str(x.get("action", "")).startswith("routine")][-25:]
    runs_ = [x for x in common.read_jsonl(common.state("runs.jsonl"))[-2000:] if (x.get("routine") or x.get("label")) == rid][-10:]
    return {"routine": {k: r.get(k) for k in ("id", "name", "agent", "schedule", "prompt", "enabled", "machine", "model", "effort",
                                              "max_turns", "max_budget_usd", "kind", "created", "updated", "by")},
            "trigger": triggers.public(r.get("trigger")),
            "file": f, "when": human(r.get("schedule")), "next": next_runs(r.get("schedule")) if r.get("enabled") and r.get("schedule") != "@trigger" else [],
            "by_label": _by_label(r.get("by")), "by_agent": str(r.get("by") or "").startswith("agent:"),
            "history": [{"ts": x.get("ts"), "action": x.get("action"), "by": _by_label(x.get("by") or ("remote" if x.get("source") == "remote" else ""))} for x in reversed(hist)],
            "runs": [{"ts": x.get("ts"), "ok": bool(x.get("ok", True)) and not x.get("error"), "note": (x.get("error") or "")[:120] or None,
                      "why": x.get("why"), "cost": x.get("cost_usd")} for x in reversed(runs_)],
            "can_revert": bool(_backups(rid))}

def _slug(name):
    raw = unicodedata.normalize("NFKD", name or "routine").encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9-]+", "-", raw.lower()).strip("-")[:40] or "routine"

def _agent_ok(slug):
    return bool(slug) and common.p("agents", slug).is_dir()

def routine_save(b, login=None):
    rid = _clean(b.get("id"), 60)
    cur, f = None, None
    if rid:
        try:
            cur = R.get(rid); f = pathlib.Path(cur.pop("_file"))
        except SystemExit:
            raise LookupError("routine inconnue")
    from remote.server import triggers
    trig, token = ((cur or {}).get("trigger"), None)
    if "trigger" in b:
        trig, token = triggers.validate(b.get("trigger"), (cur or {}).get("trigger"))
    sched = _clean(b.get("schedule", (cur or {}).get("schedule")), 80)
    if sched == "@trigger" and not trig:
        raise ValueError("choisissez un déclencheur, ou un horaire")
    if sched != "@trigger" and not valid_schedule(sched):
        raise ValueError("horaire invalide (ex. 0 8 * * *, 30 9 * * 1-5, @every 30m, @daily) ; 5 min au minimum")
    name = _clean(b.get("name", (cur or {}).get("name")), 80)
    prompt = str(b.get("prompt", (cur or {}).get("prompt")) or "").strip()[:8000]
    if not name:
        raise ValueError("nom vide")
    if not prompt and (b.get("kind") or (cur or {}).get("kind")) != "internal":
        raise ValueError("consigne vide")
    agent = _clean(b.get("agent", (cur or {}).get("agent")), 60) or None
    if agent and not _agent_ok(agent):
        raise ValueError("agent inconnu")
    model = b.get("model", (cur or {}).get("model") or "haiku")
    if model not in MODELS:
        raise ValueError("modèle inconnu")
    machine = _clean(b.get("machine", (cur or {}).get("machine") or "any"), 40) or "any"
    if not cur:
        base = _slug(name); rid = base; i = 2
        while any(x["id"] == rid for x in R.load_all()):
            rid = f"{base}-{i}"; i += 1
        d = common.p("agents", agent, "routines") if agent else common.p("routines")
        d.mkdir(parents=True, exist_ok=True); f = d / f"{rid}.json"
        cur = {"id": rid, "created": common.iso(), "kind": "claude"}
        undo = f"supprimer {f}"
    else:
        bak = common.state("backups", "routines", f"{rid}-{time.strftime('%Y%m%d-%H%M%S')}.json")
        bak.parent.mkdir(parents=True, exist_ok=True); bak.write_bytes(f.read_bytes())
        undo = f"restaurer {bak}"
    cur["trigger"] = trig
    cur.update(name=name, prompt=prompt, schedule=sched, agent=agent, model=model, machine=machine,
               enabled=bool(b.get("enabled", cur.get("enabled", True))), updated=common.iso(), by="remote")
    for k, lim in (("max_turns", 200), ("max_budget_usd", 50)):
        if b.get(k) not in (None, ""):
            v = float(b[k])
            if not 0 < v <= lim:
                raise ValueError(f"{k} hors limites")
            cur[k] = int(v) if k == "max_turns" else round(v, 2)
    common.save_json(f, cur)
    _log("routine-save", rid, by="remote", undo=undo)
    return {"ok": True, "id": rid, **routine_detail(rid), **({"hook": f"/hook/{token}"} if token else {})}

def routine_delete(rid, login=None):
    try:
        r = R.get(rid); f = pathlib.Path(r.pop("_file"))
    except SystemExit:
        raise LookupError("routine inconnue")
    bak = common.state("backups", "routines", f"{rid}-{time.strftime('%Y%m%d-%H%M%S')}-supprimee.json")
    bak.parent.mkdir(parents=True, exist_ok=True); bak.write_bytes(f.read_bytes())
    f.unlink()
    _log("routine-delete", rid, by="remote", undo=f"recopier {bak} vers {f}", file=str(f))
    return {"ok": True, "deleted": rid, "backup": bak.name}

def routine_restore(rid, login=None):
    """Annule une suppression : recopie la dernière sauvegarde « -supprimee » à sa place d'origine."""
    if any(x["id"] == rid for x in R.load_all()):
        raise ValueError("la routine existe déjà")
    baks = [b for b in _backups(rid) if b.stem.endswith("-supprimee")]
    if not baks:
        raise LookupError("aucune sauvegarde")
    last = next((x for x in reversed(common.read_jsonl(common.state("changes.jsonl"))[-4000:]) if x.get("action") == "routine-delete" and x.get("target") == rid), None)
    data = common.load_json(baks[-1], None)
    if not data:
        raise LookupError("sauvegarde illisible")
    f = pathlib.Path(last["file"]) if last and last.get("file") else (common.p("agents", data["agent"], "routines") if data.get("agent") else common.p("routines")) / f"{rid}.json"
    f.parent.mkdir(parents=True, exist_ok=True); common.save_json(f, data)
    _log("routine-restore", rid, by="remote")
    return {"ok": True, "id": rid}

def routine_revert(rid, login=None):
    """Revient à la version précédente (dernière sauvegarde) ; la version actuelle est elle-même sauvegardée."""
    try:
        r = R.get(rid); f = pathlib.Path(r.pop("_file"))
    except SystemExit:
        raise LookupError("routine inconnue")
    baks = [b for b in _backups(rid) if not b.stem.endswith("-supprimee")]
    if not baks:
        raise LookupError("aucune version précédente")
    prev = baks[-1]
    data = common.load_json(prev, None)
    if not data:
        raise LookupError("sauvegarde illisible")
    keep = common.state("backups", "routines", f"{rid}-{time.strftime('%Y%m%d-%H%M%S')}-annulee.json")
    keep.write_bytes(f.read_bytes())
    common.save_json(f, data); prev.unlink()
    _log("routine-revert", rid, by="remote", undo=f"recopier {keep} vers {f}")
    return {"ok": True, **routine_detail(rid)}

# ------------------------------------------------------------------ routage HTTP
def get(p, q, J):
    if p == "/api/tasks/board":
        return J({"tasks": tasks_list(), "agents": _agents()}) or True
    m = re.fullmatch(r"/api/routines/([\w.-]+)", p)
    if m and m.group(1) not in ("preview",):
        return J(routine_detail(m.group(1))) or True
    return False

def _agents():
    d = common.p("agents")
    out = []
    for a in sorted(d.iterdir()) if d.is_dir() else []:
        meta = common.load_json(a / "agent.json", None) or {}
        if a.is_dir() and not a.name.startswith((".", "_")):
            out.append({"slug": a.name, "name": meta.get("name") or a.name})
    return out

def post(p, b, login, J):
    from remote.server import auth
    if p == "/api/tasks" and b.get("action") in ("add", "update", "delete", "note", "toggle", "restore"):
        r = task_op(b, login); auth.audit("task-" + b["action"], login=login, id=b.get("id") or r.get("task", {}).get("id"))
        return J(r) or True
    if p == "/api/routines/preview":
        return J(preview(b)) or True
    if p == "/api/routines/save":
        r = routine_save(b, login); auth.audit("routine-save", login=login, id=r["id"]); return J(r) or True
    m = re.fullmatch(r"/api/routines/([\w.-]+)/(delete|revert|restore)", p)
    if m:
        fn = {"delete": routine_delete, "revert": routine_revert, "restore": routine_restore}[m.group(2)]
        r = fn(m.group(1), login); auth.audit("routine-" + m.group(2), login=login, id=m.group(1)); return J(r) or True
    return False

def _safe(fn, *a):
    J = a[-1]
    try:
        return fn(*a)
    except LookupError as e:
        return J({"error": str(e).strip("'\"")}, 404) or True
    except (ValueError, TypeError) as e:
        return J({"error": str(e).strip("'\"")}, 400) or True

def handle_get(p, q, J):
    return _safe(get, p, q, J)

def handle_post(p, b, login, J):
    return _safe(post, p, b, login, J)
