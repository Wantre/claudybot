"""Agents qui travaillent ensemble (comme dans Grok Bot) : pendant un tour, un agent peut
- lister les agents de Monsieur (agents_list) ;
- lire où en est la conversation d'un autre agent (agent_history) ;
- parler à un autre agent (agent_ask) : un vrai tour Claude Code de cet agent, dans SON dossier, avec SA personnalité,
  ses skills et sa mémoire, dans une conversation visible dans l'app (fiche de l'agent) ; la réponse revient à l'appelant ;
- créer un nouvel agent (agent_create) : passe par le studio (versionné, réversible), notifié à Monsieur.
Garde-fous : outils servis seulement au tour en cours (jeton du tour, boucle locale) ; agent_ask et agent_create demandent
l'accord de Monsieur sur le téléphone comme tout outil sensible ; profondeur max 3 (un agent qui en appelle un autre qui en
appelle un autre…) ; 6 créations d'agent par tour au plus ; l'agent bloqué n'est jamais listé, appelé ni créé ;
journal state/agent-links.jsonl + audit."""
import unicodedata
import json, pathlib, re, secrets, threading, time
from core import common
from remote.server import runs, agenthome, sessions, auth, late, logs

MAX_DEPTH = 3
MAX_ASKS = 20   # comme Grok Bot : au plus 20 messages entre agents par tour, puis on s'arrête et on répond
MAX_CREATE = 6
ASK_TIMEOUT = 1500   # 25 min par tour d'agent appelé
# lecture seule, ou outils qui posent eux-mêmes la question à Monsieur : pas de double demande sur le téléphone
AUTO_ALLOW = {"mcp__cbremote__plan_update",   # la liste des tâches : de l'affichage, rien d'autre
              "mcp__cbremote__browser_look", "mcp__cbremote__browser_scroll", "mcp__cbremote__browser_back", "mcp__cbremote__browser_close",
              "mcp__cbremote__agents_list", "mcp__cbremote__agent_history", "mcp__cbremote__routine_list",
              "mcp__cbremote__ask_user", "mcp__cbremote__secret_request",
              "mcp__cbremote__routine_suggest",   # une carte à valider : ne crée rien
              # outils pc_* : ils demandent eux-mêmes l'accord de Monsieur (avec le détail de l'action), pas de double question
              *("mcp__cbremote__pc_" + x for x in ("list", "exec", "launch", "read", "write", "project", "claude", "switch")),
              # skills : la recherche est libre ; installer ou activer demande l'accord de Monsieur (dans skill_op)
              *("mcp__cbremote__skill_" + x for x in ("search", "install", "enable")),
              # cartes et trajets : lecture seule de services publics (OpenStreetMap) — rien à approuver
              "mcp__cbremote__geo_search", "mcp__cbremote__geo_route", "mcp__cbremote__trajet",
              # bureau : ces outils posent eux-mêmes la question (ou le prêt de Monsieur la couvre)
              *("mcp__cbremote__desktop_" + x for x in ("look", "click", "type", "key", "scroll")),
              *("mcp__cbremote__phone_" + x for x in ("look", "tap", "swipe", "type", "key")),
              # notes et réunions de Monsieur (2.33) : lire, ajouter une note ; page publique : l'outil pose lui-même la question
              "mcp__cbremote__notes", "mcp__cbremote__page_publish",
              # artefacts : une page gardée sur ce PC, visible par Monsieur seul — rien à approuver
              "mcp__cbremote__artifact_publish"}
ASK_WAIT = 1800       # une question à Monsieur attend 30 min au plus
SECRET_NAME = re.compile(r"^[A-Z][A-Z0-9_]{1,47}$")

from core import redact

def _log(**kw):
    common.append_jsonl(common.state("agent-links.jsonl"), {"ts": common.iso(), **kw})

def _run(body):
    r = runs.RUNS.get(str(body.get("run") or ""))
    if not r or not secrets.compare_digest(r.token, str(body.get("token") or "")):
        raise PermissionError("tour inconnu")
    return r

def _agent(slug):
    for a in agenthome._agents():
        if a["slug"] == slug and not agenthome._blocked(a):
            return a
    return None

def _find(name_or_slug):
    s = str(name_or_slug or "").strip()
    a = _agent(s.lower())
    if a:
        return a
    low = s.lower()
    for a in agenthome._agents():
        if not agenthome._blocked(a) and low in (a.get("name", "").lower(), a["slug"]):
            return a
    for a in agenthome._agents():   # nom approché (« jarvis » → J.A.R.V.I.S · AGENT)
        if not agenthome._blocked(a) and low and re.sub(r"[^a-z0-9]", "", low) in re.sub(r"[^a-z0-9]", "", a.get("name", "").lower() + a["slug"]):
            return a
    return None

def agents_list():
    out = []
    for a in agenthome._agents():
        if agenthome._blocked(a):
            continue
        out.append({"slug": a["slug"], "name": a.get("name") or a["slug"], "section": a.get("folder") or agenthome.guess_section(a),
                    "purpose": (a.get("purpose") or "")[:300], "model": a.get("model")})
    return {"agents": out}

def _convs(slug):
    ss = sessions.list_sessions(None, None, 400)
    smap = agenthome.session_map(ss)
    return [s for s in ss if smap.get(s["id"]) == slug]

def history(body):
    a = _find(body.get("agent"))
    if not a:
        return {"error": "agent inconnu"}
    convs = _convs(a["slug"])
    sid = body.get("conversation") or (convs[0]["id"] if convs else None)
    if not sid:
        return {"agent": a["name"], "conversations": [], "messages": []}
    h = sessions.history(sid, int(body.get("limit") or 30)) or {}
    msgs = [{"role": it.get("role"), "text": (it.get("text") or "")[:2000]} for it in h.get("items", []) if it.get("kind") == "text"]
    return {"agent": a["name"], "conversation": sid,
            "conversations": [{"id": c["id"], "title": c.get("title"), "updated": c.get("updated")} for c in convs[:10]], "messages": msgs[-30:]}

def create(body, parent):
    from remote.server import studio, push
    n = parent.meta.setdefault("agents_created", 0)
    if n >= MAX_CREATE:
        return {"error": f"{MAX_CREATE} agents créés dans ce tour : limite atteinte"}
    name = str(body.get("name") or "").strip()[:60]
    if not name or agenthome._blocked({"slug": name, "name": name}):
        return {"error": "nom refusé"}
    try:
        r = studio.create({"name": name, "purpose": str(body.get("purpose") or "")[:1500], "persona": str(body.get("persona") or "")[:20000],
                           "skills": body.get("skills") or [], "source": f"agent:{parent.meta.get('agent') or 'principal'}",
                           **({"model": body["model"]} if body.get("model") in ("opus", "sonnet", "haiku", "fable") else {})})
    except Exception as e:
        return {"error": str(e)[:300]}
    slug = (r or {}).get("slug") if isinstance(r, dict) else None
    if slug and body.get("section"):
        try:
            agenthome.set_section(slug, str(body["section"])[:40])
        except Exception:
            pass
    parent.meta["agents_created"] = n + 1
    _log(action="create", by=parent.meta.get("agent"), run=parent.id, agent=slug, name=name)
    auth.audit("agent-created-by-agent", by=parent.meta.get("agent"), agent=slug, name=name)
    try:
        push.notify("Nouvel agent", f"{parent.meta.get('agent') or 'Un agent'} a créé « {name} ».", f"/#/agent/{slug}", kind="agent")
    except Exception:
        pass
    return {"ok": True, "slug": slug, "name": name}

def paused():
    return bool((common.load_json(common.state("agent-pause.json"), {}) or {}).get("paused"))


def set_paused(on, login=None):
    common.save_json(common.state("agent-pause.json"), {"paused": bool(on), "ts": common.iso()})
    auth.audit("agent-exchanges-pause", on=bool(on), login=login)
    return exchanges()


def exchanges(limit=80):
    """Vue d'ensemble : qui a demandé quoi à qui, les réponses, et les échanges en cours."""
    from remote.server import runs
    names = {a["slug"]: a["name"] for a in agents_list()["agents"]}
    name = lambda s: names.get(s, s) if s else "Claude"
    items = []
    for r in reversed(common.read_jsonl(common.state("agent-links.jsonl"), 600)):
        k = r.get("action")
        if k not in ("reply", "instructions", "create"):
            continue
        items.append({"ts": r.get("ts"), "kind": k, "from": name(r.get("by")), "to": r.get("name") or name(r.get("agent")), "slug": r.get("agent"),
                      "asked": r.get("asked") or r.get("why") or "", "reply": r.get("text") or "", "error": bool(r.get("error")), "session": r.get("session")})
        if len(items) >= limit:
            break
    live = [{"run": r.id, "from": name(r.meta.get("parent_agent")), "to": r.meta.get("agent_name") or name(r.meta.get("agent")),
             "session": r.session_id, "secs": int(time.time() - r.started)} for r in runs.RUNS.values() if r.meta.get("parent_run") and not r.done]
    return {"items": items, "running": live, "paused": paused()}


def stop_exchange(run_id, login=None):
    from remote.server import runs
    r = runs.RUNS.get(run_id)
    if not r or not r.meta.get("parent_run"):
        raise KeyError("échange introuvable")
    runs.cancel(run_id)
    auth.audit("agent-exchange-stop", run=run_id, login=login)
    return exchanges()


def ask(body, parent, port):
    from remote.server import claudy_ext
    if paused():
        return {"error": "Monsieur a mis les échanges entre agents en pause : réponds sans appeler d'autre agent"}
    depth = int(parent.meta.get("depth") or 0)
    if depth >= MAX_DEPTH:
        return {"error": f"chaîne d'agents trop longue (profondeur {MAX_DEPTH}) : réponds toi-même"}
    n = int(parent.meta.get("asks") or 0)
    if n >= MAX_ASKS:
        return {"error": f"{MAX_ASKS} messages entre agents dans ce tour : limite atteinte, réponds avec ce que tu as"}
    a = _find(body.get("agent"))
    if not a:
        return {"error": "agent inconnu : utilise agents_list"}
    if a["slug"] == parent.meta.get("agent"):
        return {"error": "un agent ne s'appelle pas lui-même"}
    msg = str(body.get("message") or "").strip()
    if not msg:
        return {"error": "message vide"}
    caller = _agent(parent.meta.get("agent") or "")
    caller_name = (caller or {}).get("name") or "l'agent principal"
    cwd = agenthome.agent_cwd(a["slug"], create=True)
    gid = parent.meta.get("group")
    group = None
    if gid:
        from remote.server import groups
        group = groups.get(gid)
        if group and a["slug"] not in group["members"]:
            return {"error": "cet agent n'est pas membre de ce groupe : " + ", ".join(group["members"])}
    conv = str(body.get("conversation") or ("group" if group else "new"))
    sid = None
    if conv == "group":
        sid = (group or {}).get("convs", {}).get(a["slug"])
        if sid and not sessions.find_file(sid):
            sid = None
    elif conv == "last":
        c = _convs(a["slug"]); sid = c[0]["id"] if c else None
    elif conv != "new":
        sid = conv if sessions.find_file(conv) else None
    dirs = agenthome.prepare(a["slug"], str(cwd))
    text = f"[Message de {caller_name}, transmis par ClaudyBot pour Monsieur] " + msg
    done_ev = threading.Event()
    try:
        acct = claudy_ext.account_for("auto", text, sid, None)
    except Exception:
        acct = None
    name = a.get("name") or a["slug"]

    def finished(r):
        try:
            last_ = next((e for e in reversed(r.events) if e.get("t") == "done"), {})
            txt = (last_.get("result") or last_.get("error") or "").strip()
            if gid and r.session_id:
                from remote.server import groups
                groups.set_member_conv(gid, a["slug"], r.session_id)
            parent.emit({"t": "agent_reply", "agent": a["slug"], "name": name, "avatar": agenthome.avatar(a), "text": txt[:30000],
                         "conversation": r.session_id, "error": bool(last_.get("is_error"))})
            _log(action="reply", by=parent.meta.get("agent"), agent=a["slug"], name=name, session=r.session_id,
                 asked=redact.redact(msg)[:200], text=redact.redact(txt)[:400], error=bool(last_.get("is_error")))
        except Exception as e:
            logs.exc("réponse d'agent", e)
        finally:
            done_ev.set()

    child = runs.start(port, text, str(cwd), sid, "auto", None, a["slug"], finished, parent.meta.get("login"),
                       False, dirs, "default", account=acct, readonly=parent.meta.get("readonly"))   # un lecteur seul ne fait pas écrire un autre
    parent.meta["asks"] = n + 1
    child.meta.update(depth=depth + 1, parent_run=parent.id, parent_agent=parent.meta.get("agent"), agent_name=name)
    _log(action="ask", by=parent.meta.get("agent"), run=parent.id, agent=a["slug"], child=child.id, depth=depth + 1, chars=len(msg))
    auth.audit("agent-ask", by=parent.meta.get("agent"), agent=a["slug"], child=child.id)
    if not body.get("wait", True):
        return {"ok": True, "agent": a["name"], "run": child.id, "status": "lancé (réponse visible dans sa conversation)"}
    done_ev.wait(ASK_TIMEOUT)
    last = next((e for e in reversed(child.events) if e.get("t") == "done"), None)
    if not last:
        return {"agent": a["name"], "conversation": child.session_id, "status": "toujours en cours : relis plus tard avec agent_history"}
    reply = (last.get("result") or last.get("error") or "").strip()
    return {"agent": a["name"], "conversation": child.session_id, "reply": reply[:30000], "error": bool(last.get("is_error"))}

# ---- Questions à Monsieur (boutons dans l'app) et secrets (coffre DPAPI, jamais montrés à l'agent)
def _wait_user(parent, kind, payload, timeout=ASK_WAIT, late_as=None):
    """late_as = (outil, demande, texte) : accord pour une action ; sans réponse à temps, la demande reste ouverte (late.py) et Claude continue."""
    import threading as th
    if late_as:
        timeout = runs.wait_secs(parent)
    pid = secrets.token_hex(6)
    e = {"id": pid, "run": parent.id, "kind": kind, "tool": "mcp__cbremote__" + ("ask_user" if kind == "ask" else "secret_request"),
         "input": {k: v for k, v in payload.items() if k != "value"}, "decision": None, "answer": None, "event": th.Event(), "ts": common.iso()}
    runs.PERMS[pid] = e
    runs.emit_up(parent, {"t": kind, "id": pid, **e["input"]})
    try:
        from remote.server import push
        who = parent.meta.get("agent") or "Claude"
        push.notify(f"{who} vous demande", " : ".join(x for x in (payload.get("question") or payload.get("label") or "", payload.get("detail")) if x)[:160], "/#/notifications", kind="ask")
    except Exception:
        pass
    e["event"].wait(timeout)
    if e["decision"] is None:
        e["decision"] = "late"   # plus personne n'attend derrière cette carte
        if late_as:
            e["late"] = late.add(parent, late_as[0], late_as[1], red=payload.get("red"), text=late_as[2])
    runs.emit_up(parent, {"t": kind + "_done", "id": pid, "answered": e["decision"] == "answered", **({"late": e["late"]["id"]} if e.get("late") else {})})
    return e

FIELD_TYPES = ("text", "long", "number", "date", "choice", "multi", "bool")

def form_fields(raw):
    """Champs d'un formulaire ask_user, nettoyés : [{name, label, type, options, required, placeholder}] (12 au plus)."""
    out, seen = [], set()
    for f in (raw or [])[:12]:
        if not isinstance(f, dict):
            continue
        name = re.sub(r"[^a-zA-Z0-9_]", "_", str(f.get("name") or "").strip())[:40]
        if not name or name in seen:
            continue
        seen.add(name)
        t = f.get("type") if f.get("type") in FIELD_TYPES else "text"
        opts = [str(o)[:120] for o in (f.get("options") or []) if str(o).strip()][:12]
        if t in ("choice", "multi") and not opts:
            t = "text"
        out.append({"name": name, "label": str(f.get("label") or name)[:120], "type": t, "options": opts,
                    "required": bool(f.get("required")), "placeholder": str(f.get("placeholder") or "")[:120]})
    return out

def form_answer_ok(fields, value):
    if not isinstance(value, dict):
        return False
    by = {f["name"]: f for f in fields}
    if any(k not in by for k in value):
        return False
    for f in fields:
        v = value.get(f["name"])
        if v in (None, "", []):
            if f["required"]:
                return False
            continue
        t = f["type"]
        if t == "bool" and not isinstance(v, bool): return False
        if t == "number" and not (isinstance(v, (int, float)) and not isinstance(v, bool)): return False
        if t == "date" and not (isinstance(v, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", v)): return False
        if t == "choice" and v not in f["options"]: return False
        if t == "multi" and not (isinstance(v, list) and all(x in f["options"] for x in v)): return False
        if t in ("text", "long") and not (isinstance(v, str) and len(v) <= 4000): return False
    return True

def _mission_ask_wait(parent):
    """2.32 : dans une mission autonome Monsieur est absent : la question n'attend que quelques secondes."""
    if parent.meta.get("mission"):
        from remote.server import autopilot
        return autopilot.ASK_WAIT
    return ASK_WAIT

def _no_answer(parent):
    if parent.meta.get("mission"):
        return ("Monsieur est absent (mission autonome) : choisis toi-même la meilleure option, écris une ligne « DECISION : … » qui dit ce que tu as choisi et pourquoi, "
                "et continue sans attendre.")
    return "Pas de réponse de Monsieur (délai dépassé) : continue sans, ou repose la question plus tard."

def ask_user(body, parent):
    q = str(body.get("question") or "").strip()[:500]
    opts = [str(o)[:120] for o in (body.get("options") or []) if str(o).strip()][:8]
    if not q:
        return {"error": "question vide"}
    fields = form_fields(body.get("fields"))
    if fields:   # formulaire : plusieurs champs typés, une seule réponse (objet)
        e = _wait_user(parent, "ask", {"question": q, "fields": fields, "submit": str(body.get("submit") or "Envoyer")[:40]}, timeout=_mission_ask_wait(parent))
        if e["decision"] != "answered":
            return {"answered": False, "note": _no_answer(parent)}
        _log(action="ask_user", by=parent.meta.get("agent"), run=parent.id, question=q[:120], form=len(fields))
        return {"answered": True, "answer": e["answer"]}
    e = _wait_user(parent, "ask", {"question": q, "options": opts, "multi": bool(body.get("multi")), "custom": bool(body.get("allow_custom", True)) or not opts},
                   timeout=_mission_ask_wait(parent))
    if e["decision"] != "answered":
        return {"answered": False, "note": _no_answer(parent)}
    _log(action="ask_user", by=parent.meta.get("agent"), run=parent.id, question=q[:120])
    return {"answered": True, "answer": e["answer"]}

def secret_env():
    """Secrets fournis par Monsieur aux agents : variables CBR_SECRET_* données à claude au lancement (lues au coffre)."""
    from remote.server import accounts
    out = {}
    for name in (common.load_json(common.state("agent-secrets.json"), {}) or {}):
        v = accounts.secret_get("agent-secret", name)
        if v:
            out["CBR_SECRET_" + name] = v
    return out

def _vault_idx():
    return common.load_json(common.state("agent-secrets.json"), {}) or {}

def env_name(title):
    """Nom de variable d'environnement déduit d'un nom libre ; une entrée déjà connue sous ce titre garde la sienne."""
    idx = _vault_idx()
    if title in idx:   # le nom exact de la variable désigne cette entrée (demande d'un agent)
        return title
    for k, v in idx.items():
        if (v.get("title") or k).casefold() == title.casefold():
            return k
    if SECRET_NAME.match(title.upper()) and title.upper() not in idx:
        return title.upper()
    plain = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^A-Z0-9]+", "_", plain.upper()).strip("_")[:40]
    if not slug or not slug[0].isalpha():
        slug = ("CLE_" + slug).strip("_")
    if len(slug) < 2:
        slug += "_CLE"
    base, n = slug, 2
    while slug in _vault_idx():
        slug, n = f"{base}_{n}", n + 1
    return slug


def vault_store(name, value, label=None, by=None):
    """Range une valeur au coffre de Windows (jamais sur disque en clair, jamais renvoyée)."""
    from remote.server import accounts
    title = str(name or "").strip()[:120]
    if not title:
        raise ValueError("donnez un nom")
    name = env_name(title)
    if not isinstance(value, str) or not value or len(value) > 8000:
        raise ValueError("valeur vide ou trop longue")
    accounts.secret_set("agent-secret", name, value)
    idx = _vault_idx(); old = idx.get(name) or {}
    idx[name] = {"by": by or old.get("by"), "ts": common.iso(), "label": (label or old.get("label") or title)[:120], "title": old.get("title") or title}
    common.save_json(common.state("agent-secrets.json"), idx)
    auth.audit("vault-set", by=by, name=name)
    return name

def vault_list():
    from remote.server import accounts
    return [{"name": k, "env": "CBR_SECRET_" + k, "title": v.get("title") or k, "label": v.get("label"), "by": v.get("by"), "ts": v.get("ts"),
             "present": bool(accounts.secret_get("agent-secret", k))} for k, v in sorted(_vault_idx().items())]

def vault_delete(name):
    from remote.server import accounts
    idx = _vault_idx()
    if name not in idx:
        raise KeyError("inconnu")
    accounts.secret_del("agent-secret", name)
    idx.pop(name); common.save_json(common.state("agent-secrets.json"), idx)
    auth.audit("vault-delete", name=name)
    return True

def secret_request(body, parent):
    """Un secret (name) ou un formulaire (fields : [{name, label, secret}]) : Monsieur remplit sur son téléphone,
    les valeurs vont au coffre ; l'agent ne reçoit que les noms des variables."""
    who = parent.meta.get("agent")
    fields = body.get("fields")
    if fields:
        if not isinstance(fields, list) or not 1 <= len(fields) <= 8:
            return {"error": "fields : 1 à 8 champs"}
        fl = []
        for f in fields:
            n = str((f or {}).get("name") or "").strip().upper()
            if not SECRET_NAME.match(n):
                return {"error": f"nom de champ invalide : {n or '?'} (majuscules, chiffres et _)"}
            fl.append({"name": n, "label": str(f.get("label") or n)[:80], "secret": f.get("secret", True) is not False})
        e = _wait_user(parent, "secret", {"name": fl[0]["name"], "label": str(body.get("label") or "Formulaire")[:120],
                                          "description": str(body.get("description") or "")[:500], "fields": fl})
        vals = e.pop("value", None) if e["decision"] == "answered" else None
        if not isinstance(vals, dict):
            return {"provided": False, "note": "Monsieur n'a pas rempli le formulaire."}
        done = []
        for f in fl:
            v = vals.get(f["name"])
            if isinstance(v, str) and v:
                vault_store(f["name"], v, f["label"], who); done.append(f["name"])
        _log(action="secret_form", by=who, run=parent.id, names=done)   # jamais les valeurs
        return {"provided": bool(done), "env": ["CBR_SECRET_" + n for n in done],
                "note": "Rangé au coffre de Windows. Variables disponibles dans tes PROCHAINS tours (pas celui-ci). Ne les affiche jamais."}
    name = str(body.get("name") or "").strip().upper()
    if not SECRET_NAME.match(name):
        return {"error": "nom invalide : majuscules, chiffres et _ (ex. ALPACA_KEY)"}
    from remote.server import accounts
    if name in _vault_idx() and accounts.secret_get("agent-secret", name) and not body.get("replace"):
        return {"ok": True, "env": "CBR_SECRET_" + name, "note": "déjà fourni : variable disponible dans tes tours"}
    e = _wait_user(parent, "secret", {"name": name, "label": str(body.get("label") or name)[:120], "description": str(body.get("description") or "")[:500]})
    if e["decision"] != "answered" or not isinstance(e.get("value"), str) or not e.get("value"):
        return {"provided": False, "note": "Monsieur n'a pas fourni ce secret."}
    vault_store(name, e.pop("value"), e["input"].get("label"), who)
    _log(action="secret", by=who, run=parent.id, name=name)   # jamais la valeur
    return {"provided": True, "env": "CBR_SECRET_" + name,
            "note": "Rangé au coffre de Windows. Disponible comme variable d'environnement dans tes PROCHAINS tours (pas celui-ci). Ne l'affiche jamais."}

def answer(pid, value, login=None):
    e = runs.PERMS.get(pid)
    if not e or e.get("kind") not in ("ask", "secret") or e["decision"] is not None:
        return False
    if e["kind"] == "secret":
        if e["input"].get("fields"):
            names = {f["name"] for f in e["input"]["fields"]}
            if not isinstance(value, dict) or not value or any(k not in names or not isinstance(v, str) or len(v) > 8000 for k, v in value.items()):
                return False
        elif not isinstance(value, str) or not value or len(value) > 8000:
            return False
        e["value"] = value
    elif e["input"].get("fields"):
        if not form_answer_ok(e["input"]["fields"], value):
            return False
        e["answer"] = value
    else:
        e["answer"] = value if isinstance(value, (str, list)) else str(value)
    e["decision"] = "answered"; e["event"].set()
    auth.audit("agent-" + e["kind"] + "-answered", id=pid, login=login)
    return True

# ---- Routines (automations) : un agent peut lister, créer, modifier, activer ou couper ses routines ; chaque écriture
# passe par l'accord de Monsieur sur le téléphone (outil non auto-autorisé).
def routines_op(body, parent):
    from core import routines as R, cron
    op = body.get("op") or ("list" if body.get("action") == "routine_list" else "save")
    if op == "list":
        ag = body.get("agent")
        return {"routines": [{k: r.get(k) for k in ("id", "name", "agent", "schedule", "enabled", "model", "machine")} | {"prompt": (r.get("prompt") or "")[:300]}
                             for r in R.load_all() if not ag or r.get("agent") == ag]}
    rid = str(body.get("id") or "").strip()
    if op in ("enable", "disable"):
        try:
            return {"ok": True, "result": R.set_enabled(rid, op == "enable")}
        except SystemExit as e:
            return {"error": str(e)}
    if op != "save":
        return {"error": "op inconnue"}
    slug = body.get("agent") or parent.meta.get("agent")
    if slug and not _agent(slug):
        return {"error": "agent inconnu"}
    sched = str(body.get("schedule") or "").strip()
    if not sched and rid:
        try:
            sched = R.get(rid).get("schedule") or ""
        except SystemExit:
            pass
    try:
        ok = sched.startswith("@") or cron.next_run(sched, common.now()) is not None
    except Exception:
        ok = False
    if not ok:
        return {"error": "horaire invalide (cron 5 champs, @every 30m, @daily, @hourly)"}
    from core.common import load_json, save_json
    cur, f = None, None
    if rid:
        try:
            cur = R.get(rid); f = pathlib.Path(cur.pop("_file"))
        except SystemExit:
            if body.get("op") == "save" and body.get("id") and not body.get("name"):
                return {"error": f"routine inconnue : {rid} (utilise routine_list)"}
    if not cur:
        import unicodedata
        raw = unicodedata.normalize("NFKD", rid or body.get("name") or "routine").encode("ascii", "ignore").decode()
        base = re.sub(r"[^a-z0-9-]+", "-", raw.lower()).strip("-")[:40] or "routine"
        rid = base; i = 2
        while any(r["id"] == rid for r in R.load_all()):
            rid = f"{base}-{i}"; i += 1
        d = common.p("agents", slug, "routines") if slug else common.p("routines")
        d.mkdir(parents=True, exist_ok=True); f = d / f"{rid}.json"
        cur = {"id": rid, "created": common.iso(), "machine": "any", "model": "haiku", "enabled": True}
    else:
        bak = common.state("backups", "routines", f"{rid}-{time.strftime('%Y%m%d-%H%M%S')}.json")
        bak.parent.mkdir(parents=True, exist_ok=True); bak.write_bytes(f.read_bytes())
    for k in ("name", "prompt", "model", "effort", "machine", "max_turns", "max_budget_usd", "enabled"):
        if k in body:
            cur[k] = body[k]
    cur.update(schedule=sched, updated=common.iso(), by=f"agent:{parent.meta.get('agent') or 'principal'}")
    if "agent" in body or not cur.get("agent"):
        cur["agent"] = cur.get("agent") if not body.get("agent") and cur.get("agent") else slug
    if not cur.get("prompt"):
        return {"error": "consigne (prompt) vide"}
    save_json(f, cur)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "routine-save", "target": rid, "by": cur["by"],
                                                         "undo": "restaurer state/backups/routines/ ou supprimer " + str(f)})
    _log(action="routine", by=parent.meta.get("agent"), run=parent.id, routine=rid)
    return {"ok": True, "id": rid, "next": str(cron.next_run(sched, common.now()) or sched)}

PC_ACT = {"pc_list": "info", "pc_exec": "exec", "pc_launch": "launch", "pc_read": "read", "pc_write": "write",
          "pc_project": "mkproject", "pc_claude": "claude", "pc_switch": "handoff"}

def _pc_desc(tool, b, pc):
    """(phrase courte, détail exact) : la carte affiche la phrase en titre et la commande ou le chemin dans un bloc à part."""
    where = pc or "ce PC"
    if tool == "pc_exec":
        return f"exécuter une commande sur {where}", str(b.get("cmd"))[:600] + (f"\n(dossier {b.get('cwd')})" if b.get("cwd") else "")
    if tool == "pc_launch":
        return f"ouvrir quelque chose sur {where}", f"{b.get('target')} {b.get('args') or ''}".strip()[:600]
    if tool == "pc_read":
        return f"lire un fichier sur {where}", str(b.get("path"))[:600]
    if tool == "pc_write":
        verb = "compléter" if b.get("append") else "écrire"
        return f"{verb} un fichier sur {where}", f"{b.get('path')}\n{len(str(b.get('text') or ''))} caractères, ancien fichier sauvegardé"
    if tool == "pc_project":
        return f"créer un projet sur {where}", str(b.get("name"))[:200]
    if tool == "pc_switch":
        return f"continuer cette conversation sur {where}", f"{b.get('reason') or ''}\n{('(dossier ' + str(b.get('cwd')) + ')') if b.get('cwd') else ''}".strip()[:600]
    return f"lancer Claude sur {where}", str(b.get("message"))[:600]

def pc_op(body, parent, port):
    from remote.server import devicelink
    tool = body.get("tool"); act = PC_ACT.get(tool)
    if not act:
        return {"error": "outil inconnu"}
    pc = str(body.get("pc") or "").strip() or None
    if tool == "pc_switch":
        return pc_switch(body, parent, port)
    if tool == "pc_list":
        return {**devicelink.pcs(), "detail": devicelink.on(pc, {"act": "info"}, port, parent.meta.get("login"))}
    known = [devicelink.H["me_name"](), *devicelink.PEERS().keys()]
    if pc and pc != "ici" and pc not in known:
        return {"error": f"PC inconnu : {pc} (connus : {', '.join(known)})"}
    who = parent.meta.get("agent") or "Claude"
    auto, why = _auto_pc(tool, body, parent)
    if auto:
        runs.emit_up(parent, {"t": "perm_auto", "tool": "mcp__cbremote__" + tool, "input": " : ".join(_pc_desc(tool, body, pc))[:300], "why": why})
    else:
        title, detail = _pc_desc(tool, body, pc)
        e = _wait_user(parent, "ask", {"question": f"{who} veut {title}", "detail": detail, "red": why, "options": ["Autoriser", "Refuser"], "multi": False, "custom": False},
                       late_as=("mcp__cbremote__" + tool, {k: body.get(k) for k in PC_KEYS}, f"{title} : {detail}"))
        ans = e["answer"] if e["decision"] == "answered" else None
        if (ans if isinstance(ans, str) else (ans or [""])[0]) != "Autoriser":
            _log(action=tool, by=who, run=parent.id, pc=pc, allowed=False)
            return {"error": "Monsieur a refusé." if ans else late.WAIT_TEXT if e.get("late") else "Pas de réponse de Monsieur : action non faite."}
    b = {k: v for k, v in body.items() if k in ("cmd", "cwd", "timeout", "target", "args", "path", "text", "append", "name", "message")}
    b["act"] = act
    res = devicelink.on(pc, b, port, parent.meta.get("login"))
    _log(action=tool, by=who, run=parent.id, pc=pc, allowed=True, auto=auto, ok=not res.get("error"))
    return res

def _clean_tail(jsonl):
    """La conversation qui part s'arrête sur une réponse complète : on retire toute fin sans suite (un appel d'outil sans résultat)."""
    lines = (jsonl or "").splitlines()
    while lines:
        try:
            o = json.loads(lines[-1])
        except ValueError:
            lines.pop(); continue
        c = (o.get("message") or {}).get("content")
        if o.get("type") == "assistant" and isinstance(c, list) and any(isinstance(x, dict) and x.get("type") == "tool_use" for x in c):
            lines.pop(); continue
        break
    return "\n".join(lines) + "\n"

def pc_switch(body, parent, port):
    """2.30 : Claude décide de continuer CETTE conversation sur un autre PC (le projet, les fichiers ou le logiciel n'existent que là-bas).
    Vérifié tout de suite (PC en ligne, dossier présent) ; le passage se fait à la fin du tour, quand la conversation est complète :
    elle est copiée là-bas et le tour repart avec le même contexte. L'application de Monsieur suit toute seule."""
    from remote.server import devicelink, permrules
    me = devicelink.H["me_name"]()
    peers = devicelink.PEERS()
    pc = str(body.get("pc") or "").strip()
    if not pc or pc in ("ici", me):
        return {"error": "Tu es déjà sur ce PC : indique l'autre PC (voir pc_list)."}
    if pc not in peers:
        return {"error": f"PC inconnu : {pc} (connus : {', '.join(peers) or 'aucun autre PC'})"}
    if parent.meta.get("side") or parent.meta.get("parent_run"):
        return {"error": "Seule la conversation de Monsieur peut changer de PC (pas un agent appelé par un autre)."}
    sid = parent.session_id
    if not sid:
        return {"error": "La conversation n'est pas encore enregistrée : réessaie après ta prochaine réponse."}
    reason = str(body.get("reason") or "").strip()[:300]
    if not reason:
        return {"error": "Dis pourquoi (reason) : Monsieur le verra."}
    who = parent.meta.get("agent") or "Claude"
    red = permrules.pc_red("pc_switch", body)
    if red and permrules.pc_soft(red) and permrules.auto_admin() and not parent.meta.get("external"):
        red = None
    ask = bool(red) or parent.meta.get("policy") == "ask" or bool(auth.cfg().get("pc_switch_ask"))
    if ask:
        title, detail = _pc_desc("pc_switch", body, pc)
        e = _wait_user(parent, "ask", {"question": f"{who} veut {title}", "detail": detail, "red": red, "options": ["Autoriser", "Refuser"], "multi": False, "custom": False})
        ans = e["answer"] if e["decision"] == "answered" else None
        if (ans if isinstance(ans, str) else (ans or [""])[0]) != "Autoriser":
            _log(action="pc_switch", by=who, run=parent.id, pc=pc, allowed=False)
            return {"error": "Monsieur a refusé (ou n'a pas répondu) : tu restes sur ce PC."}
    else:
        runs.emit_up(parent, {"t": "perm_auto", "tool": "mcp__cbremote__pc_switch", "input": f"continuer sur {pc} : {reason}"[:300], "why": "entre vos PC"})
    agent = parent.meta.get("agent") or None
    want = str(body.get("cwd") or "").strip() or None
    chk = devicelink.on(pc, {"act": "handoff", "check": True, "from": me, "agent": agent, "cwd": want or parent.meta.get("cwd"),
                             "export": {"id": sid, "cwd": parent.meta.get("cwd")}}, port, parent.meta.get("login"))
    if chk.get("error"):
        _log(action="pc_switch", by=who, run=parent.id, pc=pc, allowed=True, ok=False, error=str(chk["error"])[:200])
        return {"error": f"Impossible de passer sur {pc} : {chk['error']}"}
    parent.meta["handoff"] = {"pc": pc, "cwd": chk.get("cwd"), "reason": reason, "agent": agent, "message": str(body.get("message") or "").strip()[:4000], "from": me}
    runs.emit_up(parent, {"t": "moving", "pc": pc, "reason": reason, "cwd": chk.get("cwd")})
    _log(action="pc_switch", by=who, run=parent.id, pc=pc, allowed=True, ok=True, cwd=chk.get("cwd"), session=sid)
    return {"ok": True, "pc": pc, "cwd": chk.get("cwd"),
            "note": f"Le passage sur {pc} se fait dès que ce tour est terminé : écris maintenant une phrase courte (ce que tu as fait, ce que tu feras sur {pc}), "
                    "puis arrête-toi sans lancer d'autre outil. Tu auras toute la conversation là-bas."}

def run_handoff(run):
    """Appelé par runs.py à la fin du tour (juste avant `done`) quand Claude a demandé pc_switch : copie la conversation sur l'autre PC et y relance le tour."""
    from remote.server import convsync, devicelink
    h = run.meta.pop("handoff", None)
    if not h:
        return
    sid, pc = run.session_id, h["pc"]
    try:
        time.sleep(0.4)   # le CLI finit d'écrire la fin de la conversation
        d = convsync.export(sid)
        if not d:
            raise ValueError("conversation introuvable sur ce PC")
        d["jsonl"] = _clean_tail(d["jsonl"])
        d["cwd"] = run.meta.get("cwd")
        msg = f"[Changement d'appareil] Cette conversation continue maintenant sur {pc} (elle tournait sur {h['from']}). Raison : {h['reason']}\n" \
              + (h["message"] or "Reprends là où tu en étais.")
        body = {"act": "handoff", "from": h["from"], "export": d, "cwd": h["cwd"], "agent": h.get("agent"), "message": msg,
                "model": run.meta.get("model"), "effort": run.meta.get("effort"), "mode": run.meta.get("mode"),
                "agent_files": convsync.agent_export(h["agent"]) if h.get("agent") else None}
        res = devicelink.on(pc, body, devicelink.H.get("port"), run.meta.get("login"))
        if res.get("error"):
            raise ValueError(res["error"])
        run.emit({"t": "moved", "pc": pc, "run": res.get("run"), "session": sid, "cwd": res.get("cwd")})
        _log(action="pc_switch-done", run=run.id, pc=pc, session=sid, target_run=res.get("run"))
    except Exception as e:
        logs.exc("changement d'appareil", e)
        run.emit({"t": "error", "text": f"Passage sur {pc} impossible : {redact.redact(str(e))[:300]}. La conversation reste sur ce PC."})
        _log(action="pc_switch-done", run=run.id, pc=pc, session=sid, ok=False, error=redact.redact(str(e))[:200])

runs.HANDOFF = run_handoff

PC_KEYS = ("pc", "cmd", "cwd", "target", "args", "path", "text", "append", "name", "message")

def _auto_pc(tool, body, parent=None):
    """(sans question ?, raison). « Tout autoriser » couvre aussi les PC ; la liste rouge reste toujours demandée.
    Réglage pc_read_auto : lecture sans question même sans « Tout autoriser »."""
    from remote.server import auth, permrules
    red = permrules.pc_red(tool, body)
    if red:
        if permrules.pc_soft(red) and permrules.auto_admin() and not (parent and (parent.meta.get("external") or parent.meta.get("policy") == "ask")):
            return True, permrules.ADMIN + " : " + red
        if late.granted(parent, "mcp__cbremote__" + tool, {k: body.get(k) for k in PC_KEYS}):
            return True, "accord donné après coup"
        return False, red
    if late.granted(parent, "mcp__cbremote__" + tool, {k: body.get(k) for k in PC_KEYS}):
        return True, "accord donné après coup"
    if permrules.auto_all():
        return True, "tout autoriser"
    try:
        if tool == "pc_read" and auth.cfg().get("pc_read_auto"):
            return True, "lecture sans question"
    except Exception:
        pass
    return False, None

def desktop_op(body, parent):
    """Outils desktop_* : fenêtres prêtées par Monsieur. « Tout autoriser » ne s'applique jamais ici."""
    from remote.server import desktop
    tool = str(body.get("tool") or "")
    if not desktop.public()["active"]:
        return desktop.missing()
    args = {k: body.get(k) for k in ("window", "x", "y", "button", "double", "direction", "text", "key")}
    try:
        ask, title, detail, red = desktop.needs_question(tool, args)
    except (KeyError, TypeError):
        return {"error": "outil inconnu ou demande incomplète"}
    who = parent.meta.get("agent") or "Claude"
    if title and parent.meta.get("policy") == "ask":
        ask = True
    if ask:
        e = _wait_user(parent, "ask", {"question": f"{who} veut {title}", "detail": detail, "red": red, "options": ["Autoriser", "Refuser"], "multi": False, "custom": False})
        ans = e["answer"] if e["decision"] == "answered" else None
        if (ans if isinstance(ans, str) else (ans or [""])[0]) != "Autoriser":
            _log(action=tool, by=who, run=parent.id, allowed=False)
            return {"error": "Monsieur a refusé (ou n'a pas répondu)." if ans else "Pas de réponse de Monsieur : rien n'a été fait."}
        desktop.rearm()
    elif title:
        runs.emit_up(parent, {"t": "perm_auto", "tool": "mcp__cbremote__" + tool, "input": f"{title} : {detail}"[:300], "why": "fenêtre prêtée, mode libre"})
    res = desktop.run_tool(tool, args)
    _log(action=tool, by=who, run=parent.id, allowed=True, ok=not res.get("error"))
    return res

def phone_op(body, parent):
    """Outils phone_* : le téléphone prêté pendant un appel. « Tout autoriser » ne s'applique jamais ici."""
    from remote.server import phone
    tool = str(body.get("tool") or "")
    if not phone.public()["active"]:
        return phone.missing()
    args = {k: body.get(k) for k in ("x", "y", "x2", "y2", "long", "text", "key")}
    try:
        ask, title, detail = phone.question(tool, args)
    except (KeyError, TypeError, ValueError):
        return {"error": "outil inconnu ou demande incomplète"}
    who = parent.meta.get("agent") or "Claude"
    if title and parent.meta.get("policy") == "ask":
        ask = True
    if ask:
        e = _wait_user(parent, "ask", {"question": f"{who} veut {title}", "detail": detail, "red": None, "options": ["Autoriser", "Refuser"], "multi": False, "custom": False}, timeout=180)
        ans = e["answer"] if e["decision"] == "answered" else None
        if (ans if isinstance(ans, str) else (ans or [""])[0]) != "Autoriser":
            _log(action=tool, by=who, run=parent.id, allowed=False)
            return {"error": "Monsieur a refusé (ou n'a pas répondu)." if ans else "Pas de réponse de Monsieur : rien n'a été fait."}
    elif title:
        runs.emit_up(parent, {"t": "perm_auto", "tool": "mcp__cbremote__" + tool, "input": f"{title} : {detail}"[:300], "why": "téléphone prêté, mode libre"})
    res = phone.run(tool, args)
    _log(action=tool, by=who, run=parent.id, allowed=True, ok=not res.get("error"))
    return res

def browser_op(body, parent):
    """Outils browser_* : le navigateur de l'agent du tour (profil séparé), jamais celui d'un autre."""
    from remote.server import browser
    action = str(body.get("tool") or "").replace("browser_", "")
    if action not in ("open", "look", "click", "type", "scroll", "back", "close"):
        return {"error": "action inconnue"}
    key = parent.meta.get("agent") or "claude"
    out = browser.act(key, action, {k: body.get(k) for k in ("url", "ref", "x", "y", "text", "submit", "direction", "image")})
    if out.get("url") and out.get("url") != parent.meta.get("browser_url"):
        parent.meta["browser_url"] = out["url"]
        runs.emit_up(parent, {"t": "browser", "key": key, "url": out["url"][:300], "title": str(out.get("title") or "")[:120]})
    _log(action="browser", by=key, run=parent.id, op=action, ok=not out.get("error"), url=str(out.get("url") or "")[:200])
    if out.get("elements") is not None:   # compact pour le modèle
        out["elements"] = [f"{e['ref']} {e['kind']} « {e['name']} »" + (f" = {e['value']}" if e.get("value") else "") + (" [à remplir par Monsieur]" if e.get("secret") else "")
                           + ("" if e.get("visible") else " (plus bas)") for e in out["elements"]]
    return out

def handle(body, port):
    parent = _run(body)
    act = body.get("action")
    if act == "list":
        return agents_list()
    if act == "history":
        return history(body)
    if act == "create":
        return create(body, parent)
    if act == "ask":
        return ask(body, parent, port)
    if act == "ask_user":
        return ask_user(body, parent)
    if act == "secret":
        return secret_request(body, parent)
    if act == "suggest":
        from remote.server import suggest
        return suggest.propose(body, parent)
    if act in ("routine", "routine_list"):
        return routines_op(body, parent)
    if act == "pc":
        return pc_op(body, parent, port)
    if act == "skill":
        return skill_op(body, parent)
    if act == "instructions":
        return instructions_op(body, parent)
    if act == "browser":
        return browser_op(body, parent)
    if act == "desktop":
        return desktop_op(body, parent)
    if act == "phone":
        return phone_op(body, parent)
    if act == "plan":   # 2.33 : l'appel lui-même fait foi (il est dans la conversation, runs.py l'a déjà montré) ; ici, on répond l'état
        from remote.server import plans
        if not any(body.get(k) for k in ("items", "advance", "plan", "title")):
            return {"error": "donne « items » (toutes les tâches), ou advance: true"}
        for _ in range(20):   # l'événement et cet appel arrivent par deux chemins : on laisse le premier passer
            if parent.meta.get("plan"):
                break
            time.sleep(0.05)
        p = parent.meta.get("plan")
        if not p:
            return {"error": "aucune liste à faire avancer : donne d'abord « items »"}
        cur = next((x["text"] for x in p["items"] if x["st"] == "doing"), None)
        return {"ok": True, **plans.counts(p), **({"current": cur} if cur else {})}
    if act == "artifact":
        from remote.server import artifacts
        try:
            a = artifacts.publish(body.get("title"), body.get("content"), body.get("path"), body.get("kind"), body.get("files"), body.get("description"),
                                  cwd=parent.meta.get("cwd"), session=parent.session_id, aid=body.get("id"))
        except (ValueError, OSError) as e:
            return {"error": str(e)}
        runs.emit_up(parent, {"t": "artifact", "id": a["id"], "title": a["title"], "url": a["url"], "versions": a["versions"]})
        return {"ok": True, "id": a["id"], "url": a["url"], "note": "Monsieur le voit dans la conversation et dans l'écran Artefacts."}
    if act == "notes":
        from remote.server import carnet
        if parent.meta.get("readonly") and body.get("op") == "add":
            return {"error": "Cet agent est en lecture seule : il peut lire les notes, pas en ajouter."}
        try:
            return carnet.for_claude({**body, "session": parent.session_id})
        except KeyError as e:
            return {"error": str(e).strip("'\"")}
        except ValueError as e:
            return {"error": str(e)}
    if act == "public":
        from remote.server import publics
        return publics.for_claude(body, parent, _wait_user)
    if act == "geo":
        from remote.server import richui
        try:
            if body.get("tool") == "trajet":
                return richui.trajet(body.get("from"), body.get("to"), body.get("modes"))
            return richui.geo_search(body.get("q"), body.get("limit") or 5) if body.get("tool") == "geo_search" else richui.geo_route(body.get("points"), body.get("mode") or "voiture")
        except Exception as e:
            return {"error": str(e)[:200] or type(e).__name__}
    if act == "web":
        from remote.server import webread
        try:
            d = webread.page(body.get("url"))
            _log(kind="web_page", url=str(body.get("url"))[:300], via=d.get("via"), products=len(d.get("products") or []))
            return d
        except Exception as e:
            return {"error": str(e)[:200] or type(e).__name__}
    return {"error": "action inconnue"}

MAX_SKILL_CREATE = 5
def _me(parent):
    """Slug de l'agent de ce tour (None pour Claude sans agent)."""
    a = parent.meta.get("agent")
    return a if a and _agent(a) else None

def auto_admin_for(parent):
    from remote.server import permrules
    return permrules.auto_admin() and not parent.meta.get("external") and parent.meta.get("policy") != "ask"

def _approve(parent, q):
    from remote.server import permrules
    if permrules.auto_all():
        runs.emit_up(parent, {"t": "perm_auto", "tool": "mcp__cbremote__skills", "input": q[:300], "why": "tout autoriser"})
        _log(action="accord-auto", by=parent.meta.get("agent"), run=parent.id, what=q[:200])
        return True
    e = _wait_user(parent, "ask", {"question": q, "options": ["Autoriser", "Refuser"], "multi": False, "custom": False})
    ans = e["answer"] if e["decision"] == "answered" else None
    return (ans if isinstance(ans, str) else (ans or [""])[0]) == "Autoriser"

def _tell(title, text, url):
    try:
        from remote.server import push
        push.notify(title, text[:160], url, kind="agent")
    except Exception:
        pass

def skill_self_op(body, parent):
    """Gestion autonome des skills par l'agent lui-même (lire, s'activer / se retirer un skill, créer, modifier)."""
    from remote.server import extensions, agenthome
    tool = body.get("tool"); me = _me(parent); who = parent.meta.get("agent") or "Claude"
    n = str(body.get("name") or "").strip().lower()
    if tool == "skill_read":
        try:
            g = extensions.skill_get(n)
            return {"name": n, "where": g["where"], "skill_md": g["skill_md"][:30000], "files": g["files"][:50], "risk": g["audit"]["level"]}
        except Exception as e:
            return {"error": str(e)[:200]}
    if tool == "skill_self":
        if not me:
            return {"error": "réservé aux agents ; pour toutes les conversations, utilise skill_enable (accord de Monsieur)"}
        try:
            if body.get("on"):
                extensions._skill_dir(n)   # doit exister
            agenthome.set_skills(me, [n] if body.get("on") else [], [] if body.get("on") else [n])
        except Exception as e:
            return {"error": str(e)[:200]}
        _log(action="skill_self", by=me, run=parent.id, skill=n, on=bool(body.get("on")))
        auth.audit("agent-skill-self", agent=me, skill=n, on=bool(body.get("on")))
        _tell("Skills d'un agent", f"{who} a {'activé' if body.get('on') else 'retiré'} le skill « {n} » pour lui-même.", f"/#/agent/{me}")
        return {"ok": True, "agent": me, "skill": n, "on": bool(body.get("on"))}
    if tool == "skill_create":
        c = parent.meta.setdefault("skills_created", 0)
        if c >= MAX_SKILL_CREATE:
            return {"error": f"{MAX_SKILL_CREATE} skills créés dans ce tour : limite atteinte"}
        desc = " ".join(str(body.get("description") or "").split())[:1000]
        text = f"---\nname: {n}\ndescription: {desc}\ncreated_by: {who}\n---\n\n{str(body.get('instructions') or '').strip()}\n"
        dr = extensions.dry_run(text)
        if dr["problems"] or dr["audit"]["level"] == "high":
            return {"error": "skill refusé : " + "; ".join(dr["problems"] or ["audit : risque élevé"])}
        try:
            extensions._skill_dir(n)
            return {"error": "un skill porte déjà ce nom : choisis-en un autre ou utilise skill_update"}
        except KeyError:
            pass
        except ValueError as e:
            return {"error": str(e)}
        d = extensions._lib() / n; d.mkdir(parents=True, exist_ok=True); (d / "SKILL.md").write_text(text, encoding="utf-8")
        try:
            from core import skills as core_skills
            core_skills.build_index()
        except Exception:
            pass
        extensions._log("skill-create", n, by=who, undo=f"POST /api/ext/skills/{n}/quarantine")
        parent.meta["skills_created"] = c + 1
        attached = False
        if me and body.get("attach", True):
            try:
                agenthome.set_skills(me, [n], []); attached = True
            except Exception:
                pass
        _log(action="skill_create", by=who, run=parent.id, skill=n, attached=attached)
        auth.audit("agent-skill-create", by=who, skill=n)
        _tell("Nouveau skill", f"{who} a créé le skill « {n} »" + (" et l'utilise." if attached else "."), "/#/skills")
        return {"ok": True, "name": n, "where": "library", "attached_to": me if attached else None, "risk": dr["audit"]["level"]}
    if tool == "skill_update":
        try:
            g = extensions.skill_get(n)
        except Exception as e:
            return {"error": str(e)[:200]}
        mine = f"created_by: {who}" in g["skill_md"]
        if not mine and not _approve(parent, f"{who} veut modifier le skill « {n} »"):
            return {"error": "Monsieur a refusé (ou n'a pas répondu)."}
        try:
            r = extensions.skill_save(n, str(body.get("skill_md") or ""))
        except Exception as e:
            return {"error": str(e)[:300]}
        _log(action="skill_update", by=who, run=parent.id, skill=n, own=mine)
        _tell("Skill modifié", f"{who} a modifié le skill « {n} ».", "/#/skills")
        return r
    return {"error": "outil inconnu"}

def instructions_op(body, parent):
    """Instructions d'un agent : lire (libre), modifier les siennes (versionné, Monsieur prévenu), celles d'un autre (accord de Monsieur)."""
    from remote.server import studio
    who = parent.meta.get("agent") or "Claude"; me = _me(parent)
    target = _find(body.get("agent")) if body.get("agent") else (_agent(me) if me else None)
    if not target:
        return {"error": "agent introuvable" if body.get("agent") else "précise l'agent (cette conversation n'a pas d'agent)"}
    slug = target["slug"]
    if body.get("op") != "update":
        a = studio.get(slug) or {}
        return {"agent": slug, "name": a.get("name"), "purpose": a.get("purpose"), "persona": (a.get("persona") or "")[:60000],
                "model": a.get("model"), "skills": a.get("skills") or [], "versions": len(a.get("versions") or [])}
    patch = {}
    if isinstance(body.get("persona"), str) and body["persona"].strip():
        patch["persona"] = body["persona"]
    if isinstance(body.get("purpose"), str) and body["purpose"].strip():
        patch["purpose"] = body["purpose"].strip()[:1500]
    if not patch:
        return {"error": "rien à modifier : donne persona (instructions complètes) et/ou purpose"}
    why = str(body.get("why") or "").strip()[:200] or "sans raison donnée"
    if slug != me and not _approve(parent, f"{who} veut modifier les instructions de {target.get('name') or slug} : {why}"):
        return {"error": "Monsieur a refusé (ou n'a pas répondu)."}
    try:
        a = studio.update(slug, {**patch, "why": f"modifié par {who} : {why}"})
    except Exception as e:
        return {"error": str(e)[:300]}
    _log(action="instructions", by=who, run=parent.id, agent=slug, why=why)
    auth.audit("agent-instructions", by=who, agent=slug, why=why)
    _tell("Instructions modifiées", f"{who} a modifié les instructions de {a.get('name') or slug} : {why}", f"/#/agent/{slug}")
    return {"ok": True, "agent": slug, "version_saved": (a.get("versions") or [{}])[0].get("id"), "undo": "Fiche de l'agent › … › Versions"}

def skill_op(body, parent):
    """Skills pour Claude et les agents : chercher (libre), installer depuis GitHub ou activer (avec l'accord de Monsieur)."""
    from remote.server import extensions, agenthome
    tool = body.get("tool"); who = parent.meta.get("agent") or "Claude"
    if tool in ("skill_read", "skill_self", "skill_create", "skill_update"):
        return skill_self_op(body, parent)
    if tool == "skill_search":
        r = extensions.skills_list(str(body.get("q") or "")[:80], None, 25)
        return {"skills": r["skills"], "total": r["total"]}
    if tool == "skill_install":
        url = str(body.get("url") or "")
        if not extensions.GH.match(url.strip()):
            return {"error": "lien GitHub attendu : https://github.com/<auteur>/<dépôt>"}
        q = f"{who} veut installer des skills depuis {url}" + (" et les activer pour toutes les conversations" if body.get("activate") else "")
    elif tool == "skill_enable":
        n = str(body.get("name") or ""); ag = str(body.get("agent") or "").strip()
        q = f"{who} veut {'activer' if body.get('on') else 'désactiver'} le skill « {n} » " + (f"pour l'agent {ag}" if ag else "pour toutes les conversations")
    else:
        return {"error": "outil inconnu"}
    # Installer du code pris sur internet reste toujours une décision de Monsieur ; activer ou couper un skill suit le réglage.
    if tool == "skill_install" and not (auto_admin_for(parent)):
        e = _wait_user(parent, "ask", {"question": q, "red": "code téléchargé depuis internet", "options": ["Autoriser", "Refuser"], "multi": False, "custom": False})
        ans = e["answer"] if e["decision"] == "answered" else None
        allowed = (ans if isinstance(ans, str) else (ans or [""])[0]) == "Autoriser"
    elif tool == "skill_install":
        runs.emit_up(parent, {"t": "perm_auto", "tool": "mcp__cbremote__skills", "input": q[:300], "why": "auto admin : code téléchargé depuis internet"})
        allowed = True   # l'audit de sécurité du skill s'applique quand même
    else:
        allowed = _approve(parent, q)
    if not allowed:
        _log(action=tool, by=who, run=parent.id, allowed=False)
        return {"error": "Monsieur a refusé (ou n'a pas répondu)."}
    try:
        if tool == "skill_install":
            r = extensions.skill_install_url(body["url"], bool(body.get("activate")))
        elif ag:
            agenthome.set_skills(ag, [n] if body.get("on") else [], [] if body.get("on") else [n]); r = {"ok": True, "agent": ag}
        else:
            r = extensions.skill_toggle(n, bool(body.get("on")))
    except Exception as ex:
        r = {"error": str(ex)[:300]}
    _log(action=tool, by=who, run=parent.id, allowed=True, ok=not r.get("error"))
    return r

# ---- État des agents (avatar : réfléchit, travaille, attend, bloqué)
def status(hours=24):
    """{slug: {state, session, what}} pour les agents qui font quelque chose, attendent Monsieur ou ont échoué récemment."""
    out = {}
    waiting = {}
    for p_ in list(runs.PERMS.values()):
        if p_["decision"] is None:   # « late » : Claude a continué sans attendre
            waiting.setdefault(p_["run"], p_)
    last_end = {}
    for r in sorted(list(runs.RUNS.values()), key=lambda r: r.started):
        slug = r.meta.get("agent")
        if not slug or r.meta.get("side"):
            continue
        evs = r.events
        done = next((e for e in reversed(evs[-4:]) if e.get("t") == "done"), None)
        if r.done or done:
            last_end[slug] = (r, done or next((e for e in reversed(evs) if e.get("t") == "done"), {}))
            continue
        if r.id in waiting:
            p_ = waiting[r.id]
            out[slug] = {"state": "waiting", "session": r.session_id, "what": "Attend votre réponse"}
            continue
        if out.get(slug, {}).get("state") == "waiting":
            continue
        tool = next((e for e in reversed(evs) if e.get("t") in ("tool", "delta", "thinking", "thinking_delta", "tool_result", "text")), None)
        working = bool(tool) and tool["t"] == "tool"
        out[slug] = {"state": "working" if working else "thinking", "session": r.session_id,
                     "what": "Travaille" if working else "Réfléchit"}
    for slug, (r, done) in last_end.items():
        if slug not in out and done.get("is_error") and not r.meta.get("cancelled") and time.time() - r.started < hours * 3600:
            out[slug] = {"state": "blocked", "session": r.session_id, "what": "Bloqué : dernier tour en échec"}
    return out
