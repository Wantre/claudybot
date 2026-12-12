"""Mode autonome (2.32) : un objectif, une durée, et Claude enchaîne les tours seul jusqu'au bout, puis vérifie point par point.

Option « Workaholic » : l'objectif atteint et vérifié, Claude continue à améliorer jusqu'à la fin du temps choisi.
Aucun nouveau moteur : chaque étape est un message de la file d'attente du PC (resume.py), donc le quota, les mises à jour,
les redémarrages et « Arrêter » se comportent exactement comme pour un message ordinaire.
État : state/missions.json. Rien n'y garde de secret (l'objectif et le journal passent par redact)."""
import os, re, secrets, threading, time
from core import common, redact
from remote.server import logs

MISSION_WAIT = int(os.environ.get("CBR_MISSION_WAIT") or 60)   # autorisation sans réponse : Claude continue le reste (late.py)
ASK_WAIT = int(os.environ.get("CBR_MISSION_ASK_WAIT") or 45)                  # question sans réponse : Claude tranche lui-même
STATUS = ("running", "paused", "done", "stopped", "limit", "failed")
LIVE = ("running", "paused")
MAX_RUNNING, MAX_JOURNAL, MAX_KEEP = 3, 200, 30
MAX_HOURS, DEFAULT_HOURS = 24.0, 2.0
MIN_HOURS = float(os.environ.get("CBR_MISSION_MIN_HOURS") or 0.1)   # 6 minutes ; plus court seulement pour les essais
STALL_MAX, FAIL_MAX, RECOVER_MAX = 3, 3, 6
IDLE_RECOVER = int(os.environ.get("CBR_MISSION_IDLE") or 90)      # secondes sans tour ni message en attente avant qu'une mission « running » soit relancée
_lock = threading.RLock()
_awake_set = False
ENQUEUE = None         # branché par server.py (essais) : (mission, message, phase) -> None ; par défaut resume.add_message

DONE_MARK, CHECKED_MARK, NOTHING_MARK = "MISSION_TERMINEE", "MISSION_VERIFIEE", "RIEN_A_AMELIORER"
AXES = ("les tests : ce qui n'est pas couvert, les cas limites, les erreurs", "la solidité : entrées inattendues, pannes, reprise après arrêt",
        "la vitesse et la sobriété : ce qui est lent ou gaspille", "la clarté du code et des messages affichés",
        "la documentation et les notes pour la prochaine personne qui reprend ce travail", "la sécurité : secrets, droits, entrées non fiables",
        "l'expérience d'utilisation : ce qui surprend, ce qui manque, ce qui est long")

RULES = ("Tu travailles en autonomie : Monsieur n'est pas là pour répondre. Ne pose pas de question qui bloque ; quand un choix s'impose, "
         "prends le meilleur et écris une ligne « DECISION : … » qui dit ce que tu as choisi et pourquoi. Une action refusée ou restée sans réponse "
         "n'est pas faite : passe à la suite, ne la contourne pas, et dis-la à la fin. Ne publie rien, n'achète rien, n'envoie rien à l'extérieur sans accord déjà donné. "
         "Vérifie ton travail en le faisant (lance les tests, ouvre le résultat) au lieu de supposer qu'il marche. "
         f"Quand l'objectif est entièrement atteint, termine ta réponse par une ligne « {DONE_MARK} » suivie d'un court bilan ; tant que ce n'est pas le cas, n'écris jamais cette ligne. "
         "À chaque fin de tour, dis en une ligne où tu en es et ce que tu fais ensuite.")


def _file():
    return common.state("missions.json")


def _load():
    return (common.load_json(_file(), {}) or {}).get("items") or []


def _save(items):
    live = [x for x in items if x["status"] in LIVE]
    old = sorted((x for x in items if x["status"] not in LIVE), key=lambda x: x.get("ended") or x.get("created") or "")[-MAX_KEEP:]
    common.save_json(_file(), {"items": live + old})


def _now():
    return time.time()


def _find(items, mid):
    for x in items:
        if x["id"] == mid:
            return x
    raise KeyError("mission inconnue")


def _note(m, kind, text, **extra):
    m.setdefault("journal", []).append({"ts": common.iso(), "kind": kind, "text": redact.redact(str(text))[:600], **extra})
    del m["journal"][:-MAX_JOURNAL]


def _mins(secs):
    return max(0, int(secs // 60))


def public(m, full=False):
    left = max(0, (m.get("until") or 0) - _now()) if m.get("until") else None
    out = {k: m.get(k) for k in ("id", "title", "goal", "session", "cwd", "status", "phase", "workaholic", "budget", "spent", "turns", "max_turns",
                                 "created", "started", "ended", "note", "agent", "model", "hours", "stall", "recovered")}
    out.update(left=int(left) if left is not None else None, until=m.get("until"), final=m.get("final"),
               checked=bool(m.get("checked")), improved=m.get("improved") or 0)
    out["journal"] = (m.get("journal") or [])[-(MAX_JOURNAL if full else 6):]
    return out


def listing(session=None):
    items = [public(m) for m in _load() if not session or m.get("session") == session]
    return {"missions": sorted(items, key=lambda x: (x["status"] not in LIVE, x.get("created") or ""), reverse=False)}


def get(mid):
    return public(_find(_load(), mid), full=True)


def for_session(session):
    """La mission en cours (ou la dernière) d'une conversation."""
    mine = [m for m in _load() if session and m.get("session") == session]
    live = [m for m in mine if m["status"] in LIVE]
    return (live or mine[-1:] or [None])[0]


# ---- consignes envoyées à Claude : le message reste court (il s'affiche dans la conversation), l'objectif et les règles sont dans la consigne système

def system_prompt(mid):
    """Ajoutée à chaque tour d'une mission (server.py). None si la mission n'existe plus ou ne tourne plus."""
    try:
        m = _find(_load(), mid)
    except KeyError:
        return None
    if m["status"] != "running":
        return None
    spent = f" Budget : {m['budget']:.2f} $ au plus." if m.get("budget") else ""
    more = (" Mode Workaholic : une fois l'objectif atteint et vérifié, on continue à améliorer jusqu'à la fin du temps ; ne t'arrête pas de toi-même avant."
            if m.get("workaholic") else "")
    # texte stable d'un tour à l'autre (le cache de la consigne système reste valable) : le temps restant est dans le message, pas ici
    return f"MISSION AUTONOME en cours. Objectif : {m['goal']}\n{spent}{more}\n{RULES}".strip()


def _left_text(m):
    if not m.get("until"):
        return "pas de limite de temps"
    mins = _mins(m["until"] - _now())
    return f"il reste {mins // 60} h {mins % 60:02d} min" if mins >= 60 else f"il reste {mins} min"


def first_prompt(m):
    return f"Mission autonome ({_left_text(m)}) : {m['goal']}"


def next_prompt(m):
    if m["phase"] == "verify":
        return (f"Vérification de la mission : contrôle l'objectif point par point, en vrai (lance les tests, ouvre ce que tu as produit). "
                f"Pour chaque exigence, dis « fait » ou « pas fait » avec la preuve. Si tout est fait, termine par une ligne « {CHECKED_MARK} » puis le bilan "
                f"(ce qui a été fait, ce qui a été décidé, ce qui reste ouvert). S'il manque quelque chose, corrige-le maintenant puis termine par « {DONE_MARK} » pour qu'on revérifie.")
    if m["phase"] == "improve":
        axis = AXES[(m.get("improved") or 0) % len(AXES)]
        return (f"Amélioration ({_left_text(m)}) : l'objectif est atteint et vérifié. Cherche ce qui peut être meilleur, ici : {axis}. "
                f"Fais une amélioration réelle et utile (pas de retouche de façade), puis revérifie que rien n'est cassé. "
                f"S'il n'y a vraiment rien d'utile à faire dans ce domaine, écris « {NOTHING_MARK} » sur une ligne.")
    return f"Continue la mission ({_left_text(m)}) : reprends là où tu t'étais arrêté."


def recover_prompt(m, why):
    return f"Reprise ({why}). " + next_prompt(m)


# ---- envoi

def _body(m, message):
    b = {"session_id": m.get("session"), "cwd": m.get("cwd"), "message": message, "mission": m["id"]}
    for k in ("model", "effort", "agent", "mode", "account"):
        if m.get(k):
            b[k] = m[k]
    return b


def _enqueue(m, message, why, after=None):
    """Met l'étape suivante dans la file du PC : elle part dès que la conversation est libre (ou à la réinitialisation du quota)."""
    from remote.server import resume
    body = _body(m, message)
    title = ("Mission : " + (m.get("title") or m["goal"]))[:80]
    if ENQUEUE:
        return ENQUEUE(m, body, title, why)
    if m.get("session") and after:   # la suite d'un tour qui vient de finir : part aussitôt
        resume.add_message(body, "turn", None, after, title=title, login=m.get("login"), note="mission")
    else:
        resume.add_message(body, "at", (resume._now() + resume.dt.timedelta(seconds=2)).isoformat(), None, title=title, login=m.get("login"), note="mission")
    m["queued_at"] = _now()
    threading.Thread(target=resume.tick, daemon=True).start()


def _awake_on(on):
    global _awake_set
    try:
        from remote.server import conv
        if on:
            conv.awake(15)
            _awake_set = True
        elif _awake_set:
            conv.awake(0)
            _awake_set = False
    except Exception as e:
        logs.exc("mission : PC gardé éveillé", e)


def _notify(title, text, session):
    try:
        from remote.server import push
        push.notify(title, text[:200], f"/#/chat/{session or ''}", kind="done")
    except Exception:
        pass


# ---- création et commandes

def start(goal, cwd, hours=None, workaholic=False, budget=None, session=None, model=None, effort=None, agent=None, mode=None, account=None, login=None, title=None):
    goal = redact.redact(str(goal or "").strip())[:6000]
    if len(goal) < 8:
        raise ValueError("décrivez l'objectif en une phrase au moins")
    if not cwd:
        raise ValueError("choisissez le dossier de travail")
    try:
        hours = float(hours if hours not in (None, "") else (MAX_HOURS if workaholic else DEFAULT_HOURS))
    except (TypeError, ValueError):
        raise ValueError("durée invalide")
    if not MIN_HOURS <= hours <= MAX_HOURS:
        raise ValueError(f"durée entre {int(MIN_HOURS * 60)} minutes et {int(MAX_HOURS)} heures")
    if budget not in (None, ""):
        try:
            budget = round(float(budget), 2)
        except (TypeError, ValueError):
            raise ValueError("budget invalide")
        if budget <= 0:
            budget = None
    else:
        budget = None
    with _lock:
        items = _load()
        running = [x for x in items if x["status"] in LIVE]
        if len(running) >= MAX_RUNNING:
            raise ValueError(f"{MAX_RUNNING} missions en même temps au plus : arrêtez-en une")
        if session and any(x.get("session") == session for x in running):
            raise ValueError("cette conversation a déjà une mission en cours")
        now = _now()
        m = {"id": "ms" + secrets.token_hex(5),
             "title": redact.redact(str(title or goal.splitlines()[0]))[:70], "goal": goal, "session": session, "cwd": cwd, "model": model, "effort": effort,
             "agent": agent, "mode": mode, "account": account, "login": login, "created": common.iso(), "started": common.iso(),
             "until": now + hours * 3600, "hours": hours, "workaholic": bool(workaholic), "budget": budget, "spent": 0.0, "status": "running",
             "phase": "work", "turns": 0, "max_turns": 200 if workaholic else 60, "stall": 0, "fails": 0, "recovered": 0, "improved": 0, "nothing": 0,
             "journal": []}
        _note(m, "start", f"Mission lancée : {hours:g} h" + (", Workaholic" if workaholic else "") + (f", budget {budget:.2f} $" if budget else ""))
        items.append(m)
        _enqueue(m, first_prompt(m), "start")
        _save(items)
    _awake_on(True)
    from remote.server import auth
    auth.audit("mission-start", login=login, mission=m["id"], hours=hours, workaholic=bool(workaholic))
    return public(m, True)


def _cancel_queued(m):
    from remote.server import resume
    try:
        for x in resume._load():
            if x["status"] in resume.OPEN and (x.get("body") or {}).get("mission") == m["id"]:
                resume.action(x["id"], "cancel")
    except Exception as e:
        logs.exc("mission : file d'attente", e)


def _cancel_live(m, stop):
    if not stop:
        return
    from remote.server import runs
    live = runs.running_for(m.get("session"))
    if live and live.meta.get("mission") == m["id"]:
        runs.cancel(live.id)


def command(mid, op, login=None, **kw):
    from remote.server import auth
    with _lock:
        items = _load()
        m = _find(items, mid)
        if op == "pause":
            if m["status"] != "running":
                raise ValueError("la mission ne tourne pas")
            m["status"] = "paused"
            _note(m, "pause", "Mise en pause : le tour en cours se termine, rien ne repart")
            _cancel_queued(m)
        elif op == "resume":
            if m["status"] != "paused":
                raise ValueError("la mission n'est pas en pause")
            if m.get("until") and m["until"] < _now():
                m["until"] = _now() + 3600
                _note(m, "time", "Le temps était écoulé : une heure de plus")
            m.update(status="running", stall=0, fails=0)
            _note(m, "resume", "Reprise")
            _enqueue(m, recover_prompt(m, "reprise demandée"), "resume")
            _awake_on(True)
        elif op == "stop":
            if m["status"] not in LIVE:
                raise ValueError("la mission est déjà terminée")
            m.update(status="stopped", ended=common.iso(), note="arrêtée par Monsieur")
            _note(m, "stop", "Arrêtée")
            _cancel_queued(m)
            _cancel_live(m, True)
        elif op == "more":
            m["until"] = max(m.get("until") or 0, _now()) + max(0.25, min(float(kw.get("hours") or 1), 12)) * 3600
            if m["status"] in ("done", "limit"):
                m.update(status="running", ended=None, note=None, phase="improve" if m.get("workaholic") else "work")
                _enqueue(m, recover_prompt(m, "temps ajouté"), "more")
                _awake_on(True)
            _note(m, "time", "Temps ajouté")
        elif op == "forget":
            if m["status"] in LIVE:
                raise ValueError("arrêtez d'abord la mission")
            items = [x for x in items if x["id"] != mid]
        else:
            raise ValueError("commande inconnue")
        _save(items)
    auth.audit("mission", login=login, mission=mid, op=op)
    return public(m, True)


def stop_all(why="arrêt global"):
    """« Tout arrêter » : plus aucune mission ne repart seule."""
    n = 0
    with _lock:
        items = _load()
        for m in items:
            if m["status"] in LIVE:
                m.update(status="stopped", ended=common.iso(), note=why)
                _note(m, "stop", why)
                n += 1
        if n:
            _save(items)
    _awake_on(False)
    return n


# ---- suite d'un tour

def _text_of(run):
    last = next((e for e in reversed(run.events) if e.get("t") == "done"), {})
    return str(last.get("result") or last.get("error") or ""), last


def _clean(text):
    """Le texte montré à Monsieur : sans les marqueurs (MISSION_TERMINEE…), qui ne servent qu'au PC ; une ligne qui n'en était que le marqueur disparaît."""
    mark = re.compile(rf"\b({DONE_MARK}|{CHECKED_MARK}|{NOTHING_MARK})\b[ \t.:;,\-–—]*")
    out = []
    for line in str(text or "").splitlines():
        if mark.search(line):
            line = mark.sub("", line).rstrip()
            if not line.strip(" \t.:;,-–—*#`>"):
                continue
        out.append(line)
    return "\n".join(out).strip()


def _decisions(text):
    return [redact.redact(x.strip())[:300] for x in re.findall(r"(?m)^\W*DECISION\s*:\s*(.+)$", text or "")][:6]


def _finish(m, status, note, final=None):
    m.update(status=status, ended=common.iso(), note=note)
    if final:
        m["final"] = redact.redact(_clean(final))[:4000]
    _note(m, "end", note)
    _notify("Mission " + {"done": "terminée", "limit": "arrêtée", "failed": "bloquée"}.get(status, "finie") + " · " + (m.get("title") or "")[:40], note, m.get("session"))


def on_turn_end(run, ok, limit, cancelled):
    """Appelé à la fin de chaque tour (runs.py). Décide de la suite d'une mission."""
    mid = run.meta.get("mission")
    if not mid or run.meta.get("side") or run.meta.get("suspended"):
        return
    with _lock:
        items = _load()
        try:
            m = _find(items, mid)
        except KeyError:
            return
        if m["status"] != "running":
            return
        if run.session_id:
            m["session"] = run.session_id
        m["last_run"], m["last_end"] = run.id, _now()
        text, last = _text_of(run)
        m["turns"] = int(m.get("turns") or 0) + 1
        m["spent"] = round(float(m.get("spent") or 0) + float(last.get("cost") or 0), 4)
        tools = sum(1 for e in run.events if e.get("t") == "tool")
        _note(m, "turn", (_clean(text).splitlines() or ["(tour sans texte)"])[-1][:300] if ok else "Le tour a échoué : " + text[:200], tools=tools, cost=last.get("cost") or 0)
        for d in _decisions(text):
            _note(m, "decision", d)
        if cancelled:
            m["status"] = "paused"
            _note(m, "pause", "Le tour a été arrêté : mission en pause")
            _save(items)
            return
        if limit:   # le message est remis en attente par resume.py : il repart à la réinitialisation du quota
            _note(m, "quota", "Quota atteint : la mission reprend toute seule à la réinitialisation")
            _save(items)
            return
        if not ok:
            m["fails"] = int(m.get("fails") or 0) + 1
            if m["fails"] >= FAIL_MAX:
                _finish(m, "failed", f"{FAIL_MAX} tours de suite en erreur", text)
                _save(items)
                _awake_off_if_idle(items)
                return
            _enqueue(m, recover_prompt(m, "le tour précédent a échoué"), "fail", run.id)
            _save(items)
            return
        m["fails"] = 0
        has = lambda mark: re.search(rf"(?m)^\W*{mark}\b", text) is not None
        # progression
        if m["phase"] == "work" and has(DONE_MARK):
            m["phase"] = "verify"
            _note(m, "phase", "Objectif annoncé atteint : vérification point par point")
        elif m["phase"] == "verify" and has(CHECKED_MARK):
            m["checked"] = True
            m["final"] = redact.redact(_clean(text))[:4000]
            if m.get("workaholic") and m.get("until", 0) > _now():
                m["phase"] = "improve"
                _note(m, "phase", "Objectif atteint et vérifié : Workaholic, on améliore jusqu'à la fin du temps")
            else:
                _finish(m, "done", "Objectif atteint et vérifié", text)
                _save(items)
                _awake_off_if_idle(items)
                return
        elif m["phase"] == "verify" and has(DONE_MARK):
            m["phase"] = "verify"   # il a corrigé : on revérifie
        elif m["phase"] == "improve":
            m["nothing"] = int(m.get("nothing") or 0) + 1 if has(NOTHING_MARK) else 0
            m["improved"] = int(m.get("improved") or 0) + 1   # domaine suivant au prochain tour
            if m["nothing"] >= len(AXES):
                _finish(m, "done", "Plus rien d'utile à améliorer dans aucun domaine", m.get("final") or text)
                _save(items)
                _awake_off_if_idle(items)
                return
        # n'avance plus ?
        worked = tools > 0 or has(DONE_MARK) or has(CHECKED_MARK) or has(NOTHING_MARK)
        m["stall"] = 0 if worked else int(m.get("stall") or 0) + 1
        if m["stall"] >= STALL_MAX:
            _finish(m, "failed", "Claude n'avance plus (3 tours sans rien faire)", text)
            _save(items)
            _awake_off_if_idle(items)
            return
        # limites
        if m.get("budget") and m["spent"] >= m["budget"]:
            _finish(m, "limit", f"Budget atteint ({m['spent']:.2f} $)", m.get("final") or text)
        elif m.get("until") and m["until"] <= _now():
            _finish(m, "done" if m.get("checked") else "limit", "Temps écoulé" + ("" if m.get("checked") else " avant la vérification finale"), m.get("final") or text)
        elif m["turns"] >= int(m.get("max_turns") or 60):
            _finish(m, "limit", "Nombre de tours maximal atteint", m.get("final") or text)
        else:
            _enqueue(m, next_prompt(m), "next", run.id)
        _save(items)
    _awake_off_if_idle(None)


def _awake_off_if_idle(items):
    items = items if items is not None else _load()
    if not any(x["status"] == "running" for x in items):
        _awake_on(False)


# ---- veille : redémarrage, tour perdu, temps écoulé

def tick():
    """Toutes les 20 s : une mission qui tourne doit avoir un tour en cours ou un message en attente ; sinon on la relance."""
    from remote.server import runs, resume
    with _lock:
        items = _load()
        running = [m for m in items if m["status"] == "running"]
        if not running:
            _awake_off_if_idle(items)
            return
        _awake_on(True)
        open_ = [x for x in resume._load() if x["status"] == "waiting"]
        dirty = False
        for m in running:
            live = next((r for r in list(runs.RUNS.values()) if not r.done and r.meta.get("mission") == m["id"]), None)
            if live:
                if live.session_id and m.get("session") != live.session_id:
                    m["session"] = live.session_id
                    dirty = True
                m["last_end"] = _now()
                continue
            if m.get("until") and m["until"] <= _now() and not live:
                _finish(m, "done" if m.get("checked") else "limit", "Temps écoulé", m.get("final"))
                dirty = True
                continue
            mine = [x for x in open_ if (x.get("body") or {}).get("mission") == m["id"] or (m.get("session") and x.get("session") == m["session"])]
            if live or mine:
                continue
            idle = _now() - max(m.get("last_end") or 0, m.get("queued_at") or 0, 0)
            if idle < IDLE_RECOVER:
                continue
            if int(m.get("recovered") or 0) >= RECOVER_MAX:
                _finish(m, "failed", "La mission n'a pas pu repartir (plusieurs reprises sans effet)")
                dirty = True
                continue
            m["recovered"] = int(m.get("recovered") or 0) + 1
            _note(m, "recover", "Aucun tour ni message en attente : la mission est relancée")
            _cancel_queued(m)
            _enqueue(m, recover_prompt(m, "le PC a redémarré ou le tour s'est perdu"), "recover")
            dirty = True
        if dirty:
            _save(items)
