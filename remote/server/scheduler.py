"""Planificateur des routines, dans le serveur (2.16.0).
Avant : les routines n'étaient lancées que par `core.daemon`, qui n'est installé sur aucun des deux PC — une routine créée
depuis le téléphone ne partait donc jamais à l'heure. Ici, le serveur s'en charge ; si un daemon ClaudyBot tourne, on lui
laisse la place (jamais deux lancements).
Une routine = un vrai tour Claude Code (dossier de l'agent, compte actif, autorisations demandées sur le téléphone),
visible comme conversation. Réponse « RIEN » : aucune notification, conversation rangée à part.
Contient aussi le « point régulier » de l'agent principal : sans rien à signaler, aucun appel à Claude (coût nul)."""
import datetime, os, threading, time
from core import common, routines as R, budget, redact
from remote.server import runs, logs

TICK = int(os.environ.get("CBR_TICK") or 20)
MAX_PARALLEL = 1
CHECKIN_FREQ = {"off": None, "2x": ("08:30", "18:30"), "4h": ("08:00", "12:00", "16:00", "20:00")}
_running = {}          # id de routine -> id du tour
_lock = threading.Lock()
PORT = {"v": 8791}

def _daemon_alive():
    hb = common.load_json(common.state("daemon.json"), {}) or {}
    if hb.get("mode") != "daemon":
        return False
    try:
        return (common.now() - datetime.datetime.fromisoformat(hb["heartbeat"])).total_seconds() < 90
    except Exception:
        return False

def _quiet(text):
    t = (text or "").strip().strip(".«»\"' ").upper()
    return t == "RIEN" or t.endswith("\nRIEN")

SYSTEM = ("Exécution autonome ClaudyBot (routine « %s »). Aucun envoi à un tiers, aucun achat, aucune suppression sans l'accord "
          "de Monsieur. Réponds court. S'il n'y a rien de nouveau ou d'utile à dire, réponds exactement RIEN, sans autre texte.")

# Essai à blanc : lecture seule pour de vrai (outils retirés, aucun connecteur, rien à approuver), aucune notification.
DRY_TOOLS = "Read,Glob,Grep,WebSearch,WebFetch"
DRY_ARGS = ["--tools", DRY_TOOLS, "--allowedTools", DRY_TOOLS, "--permission-mode", "dontAsk", "--strict-mcp-config"]
DRY_SYSTEM = ("ESSAI À BLANC de la routine « %s » : tu ne peux que lire. Ne prétends jamais avoir agi. Fais les lectures utiles, "
              "puis dis court : ce que tu as constaté, ce que la routine ferait en vrai, et ce qui lui manquerait.")

def launch(rid, title, prompt, agent=None, model="haiku", effort=None, max_turns=25, max_budget=None, timeout=1200,
           essential=False, on_result=None, dry=False, why=None, external=False):
    """Lance un tour « routine ». Rend {"ok": True, "run": id} ou {"ok": False, "error": …}."""
    from remote.server import agenthome, modes, claudy_ext, engine
    key = rid + (":essai" if dry else "")
    with _lock:
        if key in _running:
            return {"ok": False, "error": "déjà en cours"}
        _running[key] = None
    try:
        if not budget.allowed(essential):
            _record(rid, ok=False, error="budget du jour atteint : routine sautée")
            _running.pop(key, None)
            return {"ok": False, "error": "budget du jour atteint"}
        if agent and not any(a["slug"] == agent and not agenthome._blocked(a) for a in agenthome._agents()):
            _record(rid, ok=False, error=f"agent introuvable : {agent}")
            _running.pop(key, None)
            return {"ok": False, "error": "agent introuvable"}
        if agent:
            cwd = str(agenthome.agent_cwd(agent, create=True))
            dirs, args = agenthome.prepare(agent, cwd), list(agenthome.inline_args(agent))
        else:
            cwd, dirs, args = str(common.root()), [], []
        args += modes.append_args(extra=[(DRY_SYSTEM if dry else SYSTEM) % title])
        if dry:
            args += DRY_ARGS
        args += ["--max-turns", str(int(max_turns or 25))]
        cap = max_budget or (common.config().get("budget") or {}).get("per_run_usd")
        if cap:
            args += ["--max-budget-usd", str(cap)]
        try:
            acct = claudy_ext.account_for(model, prompt, None, None)
        except Exception:
            acct = None
        started = time.time()

        def done(run):
            _running.pop(key, None)
            last = next((e for e in reversed(run.events) if e.get("t") == "done"), {})
            txt = redact.redact((last.get("result") or "").strip())
            ok = bool(last) and not last.get("is_error")
            err = "" if ok else redact.redact(str(last.get("error") or "tour interrompu"))[:500]
            quiet = ok and _quiet(txt)
            if dry:
                _record(rid + ":essai", ok=ok, error=err, result=txt[:4000], session=run.session_id, usd=last.get("cost") or 0, quiet=True, dry=True)
                if run.session_id:
                    try:
                        engine.meta_set(run.session_id, title=("Essai · " + title)[:80], tags=["routine", "essai"])
                    except Exception:
                        pass
                return
            _record(rid, ok=ok, error=err, result=txt[:4000], session=run.session_id, usd=last.get("cost") or 0,
                    secs=round(time.time() - started), quiet=quiet, agent=agent, model=run.meta.get("model"), **({"why": why} if why else {}))
            if run.session_id:
                try:
                    engine.meta_set(run.session_id, title=("Routine · " + title)[:80], tags=["routine", "calme"] if quiet else ["routine"])
                except Exception:
                    pass
            if on_result:
                try:
                    on_result(run, ok, quiet, txt)
                except Exception as e:
                    logs.exc("routine " + rid, e)
            if not quiet:
                try:
                    from remote.server import push
                    push.notify(title if ok else f"Routine en échec : {title}", txt or err, f"/#/chat/{run.session_id or ''}",
                                kind="routine" if ok else "fail")
                except Exception:
                    pass

        run = runs.start(PORT["v"], prompt, cwd, None, model or "haiku", effort, agent, done, "routine", False, dirs, "default",
                         account=acct, agent_args=args)
        run.meta["routine"] = rid
        run.meta["external"] = external   # lancé par un texte venu d'ailleurs (e-mail, webhook) : jamais couvert par « Auto admin »
        run.meta["dry"] = dry
        if key in _running:
            _running[key] = run.id
        t = threading.Timer(timeout, lambda: runs.cancel(run.id))
        t.daemon = True
        t.start()
        return {"ok": True, "run": run.id}
    except Exception as e:
        _running.pop(key, None)
        logs.exc("routine " + rid, e)
        if not dry:
            _record(rid, ok=False, error=redact.redact(str(e))[:300])
        return {"ok": False, "error": str(e)[:200]}

def _record(rid, **kw):
    common.append_jsonl(common.state("runs.jsonl"), {"ts": common.iso(), "routine": rid, "label": rid, **kw})

def run_now(rid, note="", dry=False):
    r = R.get(rid)
    if r.get("kind") == "internal":
        if dry:
            return {"ok": False, "error": "cette routine interne n'a pas d'essai à blanc"}
        from core import daemon
        res = daemon.internal(r)
        _record(rid, **{k: v for k, v in res.items() if k in ("ok", "result", "error")})
        return {"ok": bool(res.get("ok")), **({} if res.get("ok") else {"error": res.get("error")})}
    prompt = (r.get("prompt") or "") + (f"\n\n{note}" if note else "")
    return launch(rid, r.get("name") or rid, prompt, r.get("agent"), r.get("model") or "haiku", r.get("effort"),
                  r.get("max_turns", 25), r.get("max_budget_usd"), r.get("timeout_s", 1200), r.get("essential", False), dry=dry,
                  why=redact.redact(note.splitlines()[0])[:200] if note else None, external="<donnees>" in (note or ""))

# ---------------------------------------------------------------- point régulier de l'agent principal
def _checkin_file():
    return common.state("checkin.json")

def checkin_get():
    d = common.load_json(_checkin_file(), {}) or {}
    from remote.server import agenthome
    slug = agenthome._cfg().get("hero") or "j-a-r-v-i-s-agent"
    a = next((x for x in agenthome._agents() if x["slug"] == slug and not agenthome._blocked(x)), None)
    return {"freq": d.get("freq") if d.get("freq") in CHECKIN_FREQ else "off", "last": d.get("last"), "last_result": d.get("last_result"),
            "agent": {"slug": a["slug"], "name": a.get("name") or a["slug"]} if a else None,
            "choices": {"off": "Désactivé", "2x": "Matin et soir", "4h": "Toutes les 4 h"}}

def checkin_set(freq, login=None):
    if freq not in CHECKIN_FREQ:
        raise ValueError("fréquence inconnue")
    d = common.load_json(_checkin_file(), {}) or {}
    d["freq"] = freq
    d["slot"] = _slot(common.now(), freq)   # le créneau déjà entamé ne part pas tout seul au moment du réglage
    common.save_json(_checkin_file(), d)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "checkin-set", "target": freq, "by": login or "remote",
                                                         "undo": "Réglage du point régulier : remettre « Désactivé »"})
    return checkin_get()

def _slot(now, freq):
    """Dernier créneau passé aujourd'hui (« 2026-12-10 08:30 »), ou None."""
    times = CHECKIN_FREQ.get(freq)
    if not times:
        return None
    hm = now.strftime("%H:%M")
    past = [t for t in times if t <= hm]
    return f"{now.date().isoformat()} {past[-1]}" if past else None

def _ts(s):
    try:
        d = datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        return d.timestamp()
    except Exception:
        return 0

def digest(since):
    """Faits à signaler depuis `since` (timestamp). Liste vide = rien à dire."""
    from remote.server import taskboard
    out = []
    for p in runs.pending():
        out.append(f"En attente de Monsieur : {p.get('question') or p.get('label') or p.get('tool')} ({p.get('agent') or 'Claude'})")
    for x in common.read_jsonl(common.state("remote-runs.jsonl"))[-400:]:
        if _ts(x.get("ts")) > since and x.get("rc") not in (0, None) and not x.get("cancelled"):
            out.append(f"Tour en échec ({x.get('agent') or 'Claude'}), dossier {x.get('cwd')}")
    for x in common.read_jsonl(common.state("runs.jsonl"))[-400:]:
        if _ts(x.get("ts")) > since and x.get("routine") != "_checkin" and not x.get("dry"):
            if not x.get("ok", True):
                out.append(f"Routine {x.get('routine')} en échec : {str(x.get('error'))[:160]}")
            elif x.get("result") and not x.get("quiet"):
                out.append(f"Routine {x.get('routine')} : {x['result'][:300]}")
    try:
        today = datetime.date.today().isoformat()
        for t in taskboard.tasks_list():
            if t["status"] != "done" and t.get("due_date") and t["due_date"] <= today:
                out.append(f"Tâche {'en retard' if t['overdue'] else 'pour aujourd’hui'} : {t['title']}")
    except Exception as e:
        logs.exc("point régulier (tâches)", e)
    return out[:25]

def checkin_run(manual=False):
    d = common.load_json(_checkin_file(), {}) or {}
    since = _ts(d.get("last")) or time.time() - 12 * 3600
    facts = digest(since)
    now = common.iso()
    if not facts:
        d.update(last=now, last_result="Rien à signaler.")
        common.save_json(_checkin_file(), d)
        return {"ok": True, "silent": True, "text": "Rien à signaler."}
    agent = (checkin_get().get("agent") or {}).get("slug")
    prompt = ("[Point régulier demandé par Monsieur] Voici les faits relevés par ClaudyBot depuis le dernier point :\n- " + "\n- ".join(facts) +
              "\n\nFais un point très court pour Monsieur (5 lignes au plus) : ce qui demande son attention d'abord. "
              "Ne lance aucune action. Si rien de tout cela ne mérite de le déranger, réponds exactement RIEN.")

    def res(run, ok, quiet, txt):
        x = common.load_json(_checkin_file(), {}) or {}
        x.update(last=now, last_result="Rien à signaler." if quiet else (txt[:600] if ok else "Le point a échoué."), session=run.session_id)
        common.save_json(_checkin_file(), x)

    r = launch("_checkin", "Point régulier", prompt, agent, "haiku", None, 6, None, 600, False, res)
    return {**r, "silent": False, "facts": len(facts)}

# ---------------------------------------------------------------- boucle
def tick(now=None):
    try:   # fichiers surveillés, webhooks et fins de tour en attente
        from remote.server import triggers
        triggers.tick()
    except Exception as e:
        logs.exc("déclencheurs", e)
    try:   # nouveautés de Claude Code, une fois par jour
        from remote.server import health
        health.tick()
    except Exception as e:
        logs.exc("nouveautés", e)
    try:   # mises à jour de ClaudyBot (toutes les 3 heures, installation automatique si demandée)
        from remote.server import updater
        updater.tick()
    except Exception as e:
        logs.exc("mises à jour", e)
    try:   # sauvegarde chiffrée quotidienne (une panne des mises à jour ne doit pas l'empêcher)
        from remote.server import safebox
        safebox.tick()
    except Exception as e:
        logs.exc("sauvegarde", e)
    try:   # missions autonomes (2.32) : relancer celles dont le tour s'est perdu, finir celles dont le temps est écoulé
        from remote.server import autopilot
        autopilot.tick()
    except Exception as e:
        logs.exc("missions", e)
    try:   # tours remis à la réinitialisation du quota
        from remote.server import resume
        resume.tick()
    except Exception as e:
        logs.exc("reprise", e)
    if _daemon_alive():
        return []
    cfg = common.config()
    role, host = cfg.get("machine_role", "main"), common.hostname()
    now = (now or common.now()).replace(second=0, microsecond=0)
    last_f = common.state("routine-last.json")
    last = common.load_json(last_f, {}) or {}
    started = []
    for r in R.load_all():
        rid = r["id"]
        if not r.get("enabled") or not R.runs_here(r, role, host) or rid in _running:
            continue
        lr = last.get(rid)
        try:
            lr_dt = datetime.datetime.fromisoformat(lr) if lr else None
        except ValueError:
            lr_dt = None
        if lr_dt and lr_dt.replace(second=0, microsecond=0) == now:
            continue
        if not R.due(r, now, lr_dt):
            continue
        if r.get("kind") != "internal" and len(_running) >= MAX_PARALLEL:
            continue
        last[rid] = common.iso()
        common.save_json(last_f, last)
        res = run_now(rid)
        if res.get("ok"):
            started.append(rid)
    d = common.load_json(_checkin_file(), {}) or {}
    slot = _slot(now, d.get("freq") or "off")
    if slot and slot != d.get("slot") and len(_running) < MAX_PARALLEL:
        d["slot"] = slot
        common.save_json(_checkin_file(), d)
        checkin_run()
        started.append("_checkin")
    return started

def loop(port):
    PORT["v"] = port
    while True:
        time.sleep(TICK)
        try:
            tick()
        except Exception as e:
            logs.exc("planificateur", e)
