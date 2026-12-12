"""Messages en attente (2.19, élargi en 2.28) : mis en file derrière une réponse, programmés, ou retenus par le quota.

C'est le PC qui les envoie : l'application peut être fermée, sur une autre conversation, ou éteinte. Tant qu'un message
n'est pas parti, on peut le modifier ou le supprimer. Après un arrêt ou une erreur, rien ne part seul : c'est mis en pause."""
import datetime as dt, secrets, threading
from core import common, redact
from remote.server import logs, quota

UTC = dt.timezone.utc
DEFAULT = "La limite est réinitialisée : reprends ta tâche là où elle s'est arrêtée."
AFTER_UPDATE = "ClaudyBot vient de se mettre à jour et a redémarré : reprends exactement là où tu t'étais arrêté."
OPEN = ("waiting", "paused", "failed")       # pas encore parti : modifiable
WHEN = ("turn", "at", "quota")
MAX_OPEN, MAX_TRIES = 50, 8
KEEP = ("session_id", "cwd", "agent", "model", "effort", "boost", "attachments", "mentions", "everyone", "group", "style", "mode", "ephemeral", "account", "mission")
STARTER = None          # fourni par server.py : (élément) -> identifiant du tour lancé
BUSY = None             # fourni par server.py : (session) -> un tour est déjà en cours
STATE = None            # fourni par server.py : (tour) -> "running" | "done" | None (inconnu : le PC a redémarré)
BLOCKED = None          # fourni par server.py : (élément) -> date de retour du quota, ou None
NOTIFY = None           # fourni par server.py : (titre, texte, session)
IDLE = None             # fourni par server.py : (tour) -> Claude a répondu, seuls des agents en arrière-plan travaillent encore (2.31)
HOLD = None             # fourni par server.py : () -> vrai si ClaudyBot redémarre pour se mettre à jour : rien ne part avant (2.31)
INJECT = None           # fourni par server.py : (élément) -> identifiant du tour où le message est entré, ou None (2.30)
_lock = threading.RLock()


class Busy(Exception):
    """La conversation répond encore : le message reste en attente."""


def _file():
    return common.state("resume-queue.json")


def _load():
    return (common.load_json(_file(), {}) or {}).get("items") or []


def _save(items):
    done = [x for x in items if x["status"] not in OPEN][-20:]
    common.save_json(_file(), {"items": [x for x in items if x["status"] in OPEN] + done})


def _now():
    return dt.datetime.now(UTC)


def _iso(t):
    return t.isoformat(timespec="seconds")


def _log(action, target, undo="modifier ou supprimer dans la conversation"):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "target": target, "undo": undo})


def _when_at(at):
    when = quota.when(at)
    if not when or when <= _now() or when > _now() + dt.timedelta(days=31):
        raise ValueError("heure d'envoi invalide (dans le futur, un mois au plus)")
    return _iso(when)


def _quota_at(known=None):
    t = known or quota.next_reset()
    return _iso((t if t and t > _now() else _now() + dt.timedelta(minutes=30)) + dt.timedelta(seconds=90))


def public(x):
    keys = ("id", "kind", "session", "when", "at", "status", "note", "title", "message", "created", "run", "error", "sent")
    out = {k: x.get(k) for k in keys}
    out["mission"] = (x.get("body") or {}).get("mission")   # 2.32 : étape d'une mission autonome
    out["attachments"] = _attached(x)
    out["files"] = len(out["attachments"])
    return out


def _attached(x):
    """Pièces jointes du message en attente : nom et identifiant, pour les montrer et les modifier (2.31)."""
    from remote.server import engine
    got = []
    for a in (x.get("body") or {}).get("attachments") or []:
        f = engine.upload_path(a)
        got.append({"id": a, "name": f.name if f else "fichier effacé", "size": f.stat().st_size if f else None, "missing": not f})
    return got


def _files_of(ids):
    from remote.server import engine
    if not isinstance(ids, list) or len(ids) > 20:
        raise ValueError("pièces jointes invalides")
    for a in ids:
        if not isinstance(a, str) or not engine.upload_path(a):
            raise ValueError("pièce jointe introuvable : ajoutez-la de nouveau")
    return list(dict.fromkeys(ids))


def listing(session=None):
    with _lock:
        items = _load()
    if session:
        items = [x for x in items if x.get("session") == session]
    nr = quota.next_reset()
    items = sorted(items, key=lambda x: (x["status"] not in OPEN, x.get("at") or "", x.get("created") or ""))
    return {"items": [public(x) for x in items], "next_reset": nr.isoformat() if nr else None}


def waiting_files():
    """Pièces jointes à ne pas effacer : un message en attente les attend."""
    with _lock:
        return {a for x in _load() if x["status"] in OPEN for a in (x.get("body") or {}).get("attachments") or []}


def _insert(item):
    with _lock:
        items = _load()
        if sum(1 for x in items if x["status"] in OPEN) >= MAX_OPEN:
            raise ValueError(f"{MAX_OPEN} messages en attente au plus : supprimez-en")
        _save(items + [item])


def add_message(body, when, at=None, after=None, title="", login=None, note=None, tries=0):
    """body : les champs d'un envoi ordinaire (POST /api/chat), message compris."""
    if when not in WHEN:
        raise ValueError("moment d'envoi inconnu")
    msg = str(body.get("message") or "").strip()
    if not msg and not body.get("attachments"):
        raise ValueError("message vide")
    stamp = _when_at(at) if when == "at" else _quota_at(quota.when(at) if at else None) if when == "quota" else None
    kept = {k: body[k] for k in KEEP if body.get(k) not in (None, "", [])}
    item = {"id": secrets.token_hex(6), "kind": "message", "session": body.get("session_id"), "cwd": body.get("cwd"), "message": msg, "body": kept,
            "when": when, "at": stamp, "after": after if when == "turn" else None, "created": common.iso(), "status": "waiting", "note": note,
            "title": redact.redact(title or "")[:80], "login": login, "tries": tries}
    _insert(item)
    _log("message-attente", item["session"] or item["cwd"])
    return public(item)


def add(session, cwd, message=None, model="auto", agent=None, mode="default", at=None, title="", login=None):
    """Reprise d'un tour arrêté par la limite (une seule par conversation)."""
    if at:
        stamp = _when_at(at)
    else:
        nr = quota.next_reset()
        if not nr:
            raise ValueError("heure de réinitialisation inconnue : choisissez-la")
        stamp = _iso(nr + dt.timedelta(seconds=90))
    item = {"id": secrets.token_hex(6), "kind": "resume", "session": session, "cwd": cwd, "message": (message or DEFAULT).strip()[:8000], "model": model,
            "agent": agent, "mode": mode, "when": "at" if at else "quota", "at": stamp, "created": common.iso(), "status": "waiting",
            "title": redact.redact(title)[:80], "login": login}
    with _lock:
        items = [x for x in _load() if not (x["session"] == session and x["status"] == "waiting" and x.get("kind", "resume") == "resume")]
        _save(items + [item])
    _log("resume-queue", session, "annuler dans Limites")
    return item


def _find(items, iid):
    it = next((x for x in items if x["id"] == iid), None)
    if not it:
        raise KeyError("message en attente introuvable")
    if it["status"] not in OPEN:
        raise ValueError("ce message n'est plus en attente")
    return it


def action(iid, what, message=None, when=None, at=None, files=None):
    files = None if files is None or what != "edit" else _files_of(files)
    with _lock:
        items = _load()
        it = _find(items, iid)
        if what == "cancel":
            it["status"] = "cancelled"
        elif what == "now":
            it.update(status="waiting", when="at", at=_iso(_now()), after=None, note=None, error=None, force=True)
        elif what == "edit":
            if files is not None:
                if it.get("kind", "message") != "message":
                    raise ValueError("cette reprise ne prend pas de pièce jointe")
                it.setdefault("body", {})["attachments"] = files
            if message is not None:
                message = str(message).strip()[:180_000]
                if not message and not (it.get("body") or {}).get("attachments"):
                    raise ValueError("message vide : supprimez-le plutôt")
                it["message"] = message
            if when is not None:
                if when not in WHEN:
                    raise ValueError("moment d'envoi inconnu")
                it["when"], it["at"] = when, _when_at(at) if when == "at" else _quota_at() if when == "quota" else None
                it["after"] = None
            it.update(status="waiting", note=None, error=None, force=False)
        else:
            raise ValueError("action inconnue")
        _save(items)
    injected = False
    if what == "now" and INJECT and it.get("kind", "message") == "message" and it.get("session"):
        # 2.30 : un tour tourne dans cette conversation : le message y entre tout de suite, sans l'arrêter
        try:
            run = INJECT(dict(it))
        except Exception as e:
            run = None
            logs.exc("message en attente (envoi dans le tour)", e)
        if run:
            with _lock:
                items = _load()
                cur = next((x for x in items if x["id"] == iid), None)
                if cur:
                    cur.update(status="started", sent=common.iso(), run=run, note=None, error=None, force=False, injected=True)
                    _save(items)
            logs.log("info", "message en attente envoyé dans le tour en cours")
            injected = True
    if what == "now" or (what == "edit" and when == "turn"):
        tick()
    out = listing()
    out["injected"] = injected
    return out


def pause_all(reason):
    with _lock:
        items = _load()
        hit = [x for x in items if x["status"] == "waiting"]
        for x in hit:
            x.update(status="paused", note=reason)
        if hit:
            _save(items)
    return len(hit)


def on_turn_end(run_id, session, ok, limit, cancelled, body=None, worked=False, seen=None):
    """Fin d'un tour : la file avance, s'arrête (arrêt, erreur) ou attend le quota."""
    with _lock:
        if seen:
            seen()   # sous le verrou : l'envoi ne voit « tour fini » qu'avec la file déjà à jour
        items = _load()
        for x in items:
            if x.get("after") == run_id and not x.get("session") and session:
                x["session"] = session
                x.setdefault("body", {})["session_id"] = session
        mine = [x for x in items if x["status"] == "waiting" and x.get("when") == "turn" and session and x.get("session") == session]
        if limit and not cancelled:
            for x in mine:
                x.update(when="quota", at=_quota_at(), after=None, note="quota atteint")
        elif cancelled or not ok:
            for x in mine:
                x.update(status="paused", note="le tour a été arrêté" if cancelled else "le tour a échoué", after=None)
        else:
            for x in mine:   # plus rien à attendre : seule la conversation occupée les retient
                x["after"] = None
        _save(items)
    if limit and not cancelled and body is not None and session:   # le message arrêté par la limite est remis en attente
        tries = int(body.get("_tries") or 0) + 1
        if tries <= MAX_TRIES:
            again = dict(body, session_id=session, message=DEFAULT if worked else body.get("message"))
            if worked:
                again.pop("attachments", None)
            try:
                item = add_message(again, "quota", title=str(body.get("message") or "")[:60], login=body.get("_login"), note="quota atteint", tries=tries)
                with _lock:   # il passe devant ce qui attendait derrière lui
                    items = _load()
                    first = min((x["created"] for x in items if x["status"] in OPEN and x.get("session") == session), default=None)
                    for x in items:
                        if x["id"] == item["id"] and first:
                            x["created"] = min(first, x["created"])
                    items.sort(key=lambda x: (x.get("created") or "", x["id"] != item["id"]))
                    _save(items)
                if NOTIFY:
                    NOTIFY("Message en attente", "Quota atteint : il partira tout seul à la réinitialisation.", session)
            except ValueError as e:
                logs.log("warn", f"remise en attente impossible : {e}")
    tick()


def _due(x, items, now):
    """Vrai si ce message peut partir maintenant ; peut le mettre en pause."""
    if x["when"] in ("at", "quota", None):
        return (quota.when(x.get("at")) or now) <= now
    state = STATE(x["after"]) if x.get("after") and STATE else "done"
    if state == "idle":
        state = "done"
    if x.get("after") and state is None:
        x.update(status="paused", note="le PC a redémarré pendant la réponse", after=None)
        return False
    return state == "done" and bool(x.get("session"))


def tick(now=None):
    """Envoie ce qui est dû (planificateur, et à chaque fin de tour)."""
    now = now or _now()
    started = []
    with _lock:
        items = _load()
        if HOLD and any(x["status"] == "waiting" for x in items) and HOLD():
            freed = [x for x in items if x["status"] == "waiting" and x.get("after") and (not STATE or STATE(x["after"]) == "done")]
            for x in freed:   # le tour attendu est fini : après le redémarrage, plus rien ne retient ce message
                x["after"] = None
            if freed:
                _save(items)
            return started
        dirty, ahead = False, set()     # conversations où un message plus ancien attend encore son tour
        for it in sorted(items, key=lambda x: x.get("created") or ""):
            if it["status"] != "waiting":
                continue
            sid = it.get("session")
            before = it["status"]
            due = _due(it, items, now)
            dirty |= it["status"] != before
            if it["status"] != "waiting":
                continue
            if it.get("when") == "turn" and sid in ahead:
                continue
            if it.get("when") in ("turn", "quota"):
                ahead.add(sid)
            if not due or not STARTER:
                continue
            live = BUSY(sid) if sid and BUSY else None
            if live and IDLE and IDLE(live) and INJECT and it.get("kind") == "message":
                # 2.31 : Claude a fini de répondre, seuls ses agents travaillent encore : le message entre dans ce tour
                try:
                    rid = INJECT(dict(it))
                except Exception as e:
                    rid = None
                    logs.exc("message en attente (pendant le travail des agents)", e)
                if rid:
                    it.update(status="started", sent=common.iso(), run=rid, note=None, injected=True)
                    started.append(it["id"])
                    dirty = True
                continue
            if live:
                continue
            until = BLOCKED(it) if BLOCKED and not it.get("force") else None
            if until:
                it.update(when="quota", at=_quota_at(until), after=None, note="quota atteint")
                ahead.add(sid)
                dirty = True
                continue
            try:
                it["run"] = STARTER(it)
                it["status"], it["sent"], it["note"] = "started", common.iso(), None
                started.append(it["id"])
                logs.log("info", "message en attente envoyé")
                ahead.add(sid)
            except Busy:
                continue
            except Exception as e:
                it["status"], it["error"] = "failed", redact.redact(str(e))[:200]
                logs.exc("message en attente", e)
                if NOTIFY:
                    NOTIFY("Message non envoyé", it["error"], sid)
            dirty = True
        if dirty:
            _save(items)
    return started
