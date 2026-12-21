"""ClaudyBot Remote — HTTP server (stdlib). Private access to Claude Code sessions from Monsieur's phone, tailnet only.
Start: python -m remote.server.server  (cwd = ClaudyBot root; the daemon/watchdog keeps it alive)
Binds 127.0.0.1 (+ Tailscale IP if configured). HTTPS inside the tailnet = `tailscale serve --bg --https=443 http://127.0.0.1:8791`.
"""
import html
import hashlib, http.server, socketserver, json, os, sys, pathlib, re, urllib.parse, urllib.request, urllib.error, mimetypes, threading, time, ipaddress, socket
ROOT = pathlib.Path(__file__).resolve().parents[2]
os.environ.setdefault("CLAUDYBOT_ROOT", str(ROOT))
sys.path.insert(0, str(ROOT))
from core import common, router, vault, redact, routines as routines_mod  # noqa: E402
from remote.server import sessions, auth, runs, push, engine, logs, tsnet, models, limits, find, costs, resume, quota, pages, forge  # noqa: E402
from remote.server.voice import hub as voicehub  # noqa: E402  (2.19.0)
from remote.server import updater, biometric, pcsync, safebox, claudy_ext3  # noqa: E402  (2.21.0)
from remote.server import guest, newproject  # noqa: E402  (2.22.0, 2.24.0)
from remote.server import safe  # noqa: E402  (2.28.0 : coffre personnel)
from remote.server import share  # noqa: E402  (2.28.0 : partage GitHub)
from remote.server import turncost  # noqa: E402  (2.28.1 : coût par tour)
from remote.server import late  # noqa: E402  (2.31.0 : autorisations ratées)
from remote.server import phones  # noqa: E402  (2.31.0 : version de l'application Android de chaque téléphone)
from remote.server import autopilot  # noqa: E402  (2.32.0 : mode autonome)
from remote.server import desktop  # noqa: E402  (2.23.0)
from remote.server import claudy_ext, agenthome, pinsync, convsync, agentlink, modes, devicelink, ephemeral, autostart, richui, taskboard, ghcli, pcapp, scheduler, groups, suggest, connectors, browser, triggers  # noqa: E402  (ClaudyBot: comptes, contexte, stockage, import, assistant, accueil agents)

APP = ROOT / "remote" / "app"          # real UI (designer)
TESTC = ROOT / "remote" / "testclient"  # minimal test client
VERSION = "2.33.3"
EFFORTS = ["low", "medium", "high", "xhigh", "max"]
SENT = {}   # envois récents identifiés par l'app (file hors ligne) -> réponse déjà donnée
MODELS = [{"id": "auto", "label": "Auto (routeur)"}, {"id": "haiku", "label": "Haiku — rapide"},
          {"id": "sonnet", "label": "Sonnet — standard"}, {"id": "opus", "label": "Opus — difficile"}]

def rcfg():
    return common.config().get("remote", {})

def me_name():
    return os.environ.get("CBR_NAME") or rcfg().get("name") or common.hostname()

def peers():
    return {p["name"]: p for p in rcfg().get("peers", [])}

_peer_good = {}   # peer name -> index of the url that answered last

def peer_urls(peer):
    """All known addresses of a peer (config: url, or urls[]), the last one that answered first. IPs before names."""
    us = [u.rstrip("/") for u in (peer.get("urls") or [peer.get("url")]) if u]
    i = _peer_good.get(peer["name"], 0)
    return us[i:i + 1] + us[:i] + us[i + 1:] if i < len(us) else us

def peer_open(peer, path, headers, data=None, method=None, timeout=60):
    """urlopen against the peer, trying every known address; remembers the one that worked. HTTP errors are answers (returned as-is)."""
    last = None
    allu = [u.rstrip("/") for u in (peer.get("urls") or [peer.get("url")]) if u]
    for u in peer_urls(peer):
        try:
            r = urllib.request.urlopen(urllib.request.Request(u + path, data=data, method=method, headers=headers), timeout=timeout)
        except urllib.error.HTTPError as e:
            r = e
        except Exception as e:
            last = e; logs.log("warn", f"pair {peer['name']} : {u} injoignable ({type(e).__name__})"); continue
        if u in allu:
            _peer_good[peer["name"]] = allu.index(u)
        return r, u
    raise last or OSError("aucune adresse")

def read_only(cwd):
    return bool(cwd) and any(n.lower() in cwd.lower() for n in common.never_modify())

def _ts(iso):
    try:
        import datetime as _dt
        return _dt.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except Exception:
        return None

def allowed_cwd(cwd):
    if not cwd or not os.path.isdir(cwd) or read_only(cwd):
        return False
    known = {p["cwd"] for p in sessions.list_projects() if p["cwd"]}
    roots = [str(common.root())] + rcfg().get("project_roots", [])
    n = os.path.normcase(os.path.abspath(cwd))
    roots = roots + [w["path"] for w in (common.load_json(common.state("code-worktrees.json"), []) or [])]   # worktrees créés par ClaudyBot
    try:   # dossiers de projets gérés par ClaudyBot (stockage), dont les dossiers des agents
        from remote.server.storage import path_for
        roots.append(str(path_for("projects", ensure=False)))
    except Exception:
        pass
    return cwd in known or any(n.startswith(os.path.normcase(os.path.abspath(r))) for r in roots)

def agents_list():
    """Tous les agents de Monsieur (dossiers agents/<slug>), plus ceux de l'ancien registre absents des dossiers."""
    out = agenthome.picker(); have = {a["slug"] for a in out}
    reg = common.load_json(common.state("agents-registry.json"), []) or []
    out += [{"slug": a["slug"], "name": a["name"], "model": a.get("model"), "role": a.get("role"), "purpose": a.get("purpose", "")[:140]}
            for a in reg if a.get("slug") not in have]
    return out

_peer_down = {}   # nom du PC -> instant où il n'a pas répondu (voir `quick`)

def peer_gather(path, login, timeout=7, quick=False):
    """La même question à tous les autres PC, en parallèle : {nom: réponse}. Un PC éteint ne bloque pas les autres.
    quick : un PC qui n'a pas répondu il y a moins de 30 s est sauté (ouvrir une conversation ne doit pas attendre un PC éteint à chaque fois)."""
    res = {}
    hd = {"X-CBR-Login": login, "X-CBR": "1"}
    tok = vault.get("REMOTE_PROXY_TOKEN")
    if tok:
        hd["X-CBR-Proxy-Token"] = tok

    def get(name, peer):
        if quick and time.time() - _peer_down.get(name, 0) < 30:
            return
        try:
            r, _ = peer_open(peer, path, hd, timeout=timeout - 1)
            if getattr(r, "code", 200) < 400:
                res[name] = json.loads(r.read() or b"{}")
            _peer_down.pop(name, None)
        except Exception:
            if quick:
                _peer_down[name] = time.time()
    th = [threading.Thread(target=get, args=(n, pr), daemon=True) for n, pr in peers().items()]
    [t.start() for t in th]; [t.join(timeout) for t in th]
    return res

def merge_peer_sessions(local, q, login):
    """Toutes les conversations Claude de tous les PC, en une liste. Une conversation présente sur plusieurs PC (synchronisée)
    n'apparaît qu'une fois : la version la plus récente, avec la liste des PC qui l'ont."""
    res = {}
    qs = urllib.parse.urlencode({k: v for k, v in {"q": q.get("q"), "limit": q.get("limit", 100)}.items() if v})
    def get(name, peer):
        try:
            hd = {"X-CBR-Login": login, "X-CBR": "1"}
            tok = vault.get("REMOTE_PROXY_TOKEN")
            if tok:
                hd["X-CBR-Proxy-Token"] = tok
            r, _ = peer_open(peer, "/api/sessions?" + qs, hd, timeout=6)
            if getattr(r, "code", 200) < 400:
                res[name] = json.loads(r.read() or b"{}").get("sessions") or []
        except Exception:
            pass
    th = [threading.Thread(target=get, args=(n, pr), daemon=True) for n, pr in peers().items()]
    [t.start() for t in th]; [t.join(7) for t in th]
    by = {}
    for s in local + [x | {"pc": n} for n, xs in res.items() for x in xs]:
        cur = by.get(s["id"])
        if not cur:
            by[s["id"]] = s | {"pcs": [s["pc"]]}
        else:
            pcs = cur["pcs"] + [s["pc"]]
            if (s.get("updated") or "") > (cur.get("updated") or ""):
                by[s["id"]] = s | {"pcs": pcs}
            else:
                cur["pcs"] = pcs
            by[s["id"]]["running"] = cur.get("running") or s.get("running")
    out = sorted(by.values(), key=lambda s: s.get("updated") or "", reverse=True)
    return out[:int(q.get("limit", 100))]

def where_local(sid):
    """Où en est cette conversation sur CE PC : présente, en cours, dernière modification."""
    import datetime as _dt
    f = sessions.find_file(sid)
    run = runs.running_for(sid)
    upd = None
    if f:
        try:
            upd = _dt.datetime.fromtimestamp(f.stat().st_mtime, _dt.timezone.utc).isoformat()
        except OSError:
            pass
    return {"pc": me_name(), "has": bool(f), "running": run.id if run else None, "updated": upd}

def where(sid, login, local=False):
    """Sur quel PC se trouve une conversation (ou ce qui s'y fait) : celui où elle tourne, sinon celui qui l'a le plus récemment.
    L'application s'en sert pour basculer toute seule sur le bon appareil, quel que soit le lien qui l'ouvre (agent, tour en cours, notification)."""
    here = where_local(sid)
    pcs = [here]
    if not local and peers():
        res = peer_gather("/api/where?local=1&session=" + urllib.parse.quote(sid or ""), login, timeout=3, quick=True)
        for n, r in res.items():
            x = (r.get("pcs") or [{}])[0] if isinstance(r, dict) else {}
            if x:
                pcs.append({**x, "pc": n})
    def rank(x):
        return (1 if x.get("running") else 0, 1 if x.get("has") else 0, x.get("updated") or "")
    top = max(pcs, key=rank)   # à égalité, ce PC (premier de la liste)
    return {"session": sid, "best": top["pc"] if (top.get("running") or top.get("has")) else None, "pcs": pcs}

def merge_peer_runs(local, login):
    """Les tours en cours de tous les PC, chacun avec le PC qui le fait tourner."""
    out = [{**r, "pc": me_name()} for r in local]
    for n, d in peer_gather("/api/runs", login, timeout=4, quick=True).items():
        out += [{**r, "pc": n} for r in (d.get("runs") or []) if isinstance(r, dict)]
    return out

_AG_RANK = {"waiting": 3, "working": 2, "thinking": 1, "blocked": 0}

def merge_peer_status(local, login):
    """Ce que font les agents, sur tous les PC. Un agent actif sur deux PC : celui qui attend Monsieur d'abord, puis celui qui travaille."""
    out = {k: {**v, "pc": me_name()} for k, v in local.items()}
    for n, d in peer_gather("/api/agents/status", login, timeout=4, quick=True).items():
        for slug, v in (d.get("status") or {}).items():
            cur = out.get(slug)
            if isinstance(v, dict) and (not cur or _AG_RANK.get(v.get("state"), 0) > _AG_RANK.get(cur.get("state"), 0)):
                out[slug] = {**v, "pc": n}
    return out

def _skill_dirs():
    """Skills actifs de ClaudyBot chargés à chaque tour (dossier --add-dir dont .claude/skills pointe vers les skills actifs)."""
    try:
        from remote.server import extensions
        d = extensions.skills_home()
        return [str(d)] if d else []
    except Exception:
        return []

def merge_peer_feed(items, since, login):
    """Notifications des autres PC (en parallèle, 5 s max), triées par date."""
    out, th = list(items), []
    def get(name, peer):
        try:
            hd = {"X-CBR-Login": login or (rcfg().get("allowed_logins") or [""])[0], "X-CBR": "1"}
            tok = vault.get("REMOTE_PROXY_TOKEN")
            if tok:
                hd["X-CBR-Proxy-Token"] = tok
            r, _ = peer_open(peer, f"/api/notify/feed?since={since}", hd, timeout=5)
            out.extend(x | {"pc": x.get("pc") or name} for x in json.loads(r.read() or b"{}").get("items", []))
        except Exception:
            pass
    for n, pr in peers().items():
        x = threading.Thread(target=get, args=(n, pr), daemon=True); x.start(); th.append(x)
    for x in th:
        x.join(6)
    return sorted(out, key=lambda x: x["ts"])[-50:]

def pcs_status():
    """PC list with online / latency (ms) / active runs; peers probed in parallel (2.5 s timeout)."""
    me = {"name": me_name(), "self": True, "online": True, "latency": 0,
          "runs": sum(1 for r in runs.RUNS.values() if not r.done)}
    out = [me]
    def probe(name, peer, res):
        t = time.time()
        try:
            hd = {"X-CBR-Login": (rcfg().get("allowed_logins") or [""])[0], "X-CBR": "1"}
            tok = vault.get("REMOTE_PROXY_TOKEN")
            if tok:
                hd["X-CBR-Proxy-Token"] = tok
            r, used = peer_open(peer, "/api/health", hd, timeout=2.5)
            ms = round((time.time() - t) * 1000)
            if getattr(r, "status", 200) >= 400 or getattr(r, "code", 0) >= 400:
                res[name] = {"online": True, "latency": ms, "auth": getattr(r, "code", None), "url": used}
            else:
                d = json.loads(r.read() or b"{}")
                res[name] = {"online": bool(d.get("ok")), "latency": ms, "runs": d.get("active_runs", 0), "url": used}
        except Exception:
            res[name] = {"online": False}
    res, th = {}, []
    for n, pr in peers().items():
        x = threading.Thread(target=probe, args=(n, pr, res), daemon=True); x.start(); th.append(x)
    for x in th:
        x.join(3)
    for n in peers():
        out.append({"name": n, "self": False, **res.get(n, {"online": False})})
    return out

pinsync.PEERS, pinsync.OPEN = peers, peer_open
convsync.PEERS, convsync.OPEN = peers, peer_open
pcsync.PEERS, pcsync.OPEN = peers, peer_open       # mêmes agents, mémoire et skills entre PC (2.21.0)
safebox.PEERS, safebox.OPEN = peers, peer_open     # sauvegardes chiffrées croisées
updater.VERSION = VERSION
updater.RUNNING = lambda: sum(1 for r in runs.RUNS.values() if not r.done)
updater.NOTIFY = lambda title, body, url: push.notify(title, body, url, kind="update")
_pty_seen = [0]
def _occupied():
    """Ce qui interdit un redémarrage automatique, en plus d'un tour de Claude."""
    if desktop.public().get("active"):
        return "une fenêtre est prêtée à Claude"
    from remote.server import phone
    if phone.public()["active"]:
        return "un téléphone est prêté à Claude"
    from remote.server import conpty
    written = sum(t.base + len(t.buf) for t in list(conpty.SESSIONS.values()) if not t.done)
    busy, _pty_seen[0] = written != _pty_seen[0] and written > 0, written
    return "un terminal est en cours d'utilisation" if busy else None
updater.OCCUPIED = _occupied
updater.SUSPEND = runs.suspend_all
def _on_idle(run, text):
    n = sum(1 for x in run.bg if x.get("task_type") in runs.BG_AGENT)
    more = f"{n} agent{'s' if n > 1 else ''} travaille{'nt' if n > 1 else ''} encore" if n else "une console tourne encore"
    push.notify("ClaudyBot · " + me_name(), (text.strip()[:240] + "\n" if text.strip() else "") + f"({more})", f"/#/chat/{run.session_id or ''}", kind="done")
runs.ON_IDLE = _on_idle
def _hint_peers(version):   # 2.31 : une version vient de sortir : les autres PC vérifient tout de suite
    for name in peers():
        devicelink.on(name, {"act": "update-hint", "version": version})
updater.HINT = _hint_peers
desktop.NOTIFY = lambda title, body, url: push.notify(title, body, url, kind="agent")   # contrôle du bureau (2.23.0)
desktop.PANIC = lambda why: claudy_ext3.stop_all(why)                                    # Ctrl+Alt+F12 sur le PC (2.23.1)
devicelink.PEERS, devicelink.OPEN = peers, peer_open
push.ME = me_name
devicelink.H.update(me_name=me_name, pcs_status=pcs_status, read_only=read_only, rcfg=rcfg, version=VERSION)
def _handoff_chat(b, login, port):   # 2.30 : une conversation arrive d'un autre PC : le tour repart avec la même préparation qu'un envoi de l'application
    got = {}
    send_chat(b, login, port, lambda o, c=200: got.update(code=c, data=o))
    return got
devicelink.H["chat"] = _handoff_chat
triggers.PCS = pcs_status

CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; "
       "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")

def shell_list():
    """Fichiers de l'application (aucune donnée) : l'app Android les copie pour s'ouvrir tout de suite, même hors ligne."""
    files = sorted("/" + f.relative_to(APP).as_posix() for f in APP.rglob("*")
                   if f.is_file() and f.relative_to(APP).parts[0] != "screenshots" and f.suffix not in (".md", ".bak") and f.name != "sw.js" and ".bak" not in f.name)
    return {"v": VERSION, "csp": CSP, "files": files}


def send_chat(b, login, port, J):
    """Un message à Claude : depuis l'application, ou depuis la file d'attente du PC (2.28)."""
    cid = str(b.get("cid") or "")[:40]   # envoi remis après une coupure : jamais lancé deux fois
    if cid and cid in SENT:
        return J(SENT[cid])
    msg = str(b.get("message", "")).strip()
    asked = msg
    atts = [engine.upload_path(x) for x in (b.get("attachments") or [])]
    if None in atts:
        return J({"error": "pièce jointe inconnue"}, 400)
    if not msg and not atts:
        return J({"error": "message vide"}, 400)
    sid, cwd = b.get("session_id"), b.get("cwd")
    group = None
    if b.get("group"):
        group = groups.get(str(b.get("group")))
        if not group:
            return J({"error": "groupe introuvable"}, 404)
        sid, cwd = group.get("session"), groups.cwd(group["id"])
        if sid and not sessions.find_file(sid):
            sid = None
        if runs.running_for(sid):
            return J({"error": "ce groupe répond déjà : attendez la fin ou arrêtez le tour"}, 409)
    if b.get("ephemeral") and not sid:   # conversation éphémère : son propre dossier temporaire
        cwd = ephemeral.new_cwd()
    if sid:
        h = sessions.history(sid, 1)
        if not h:
            return J({"error": "session introuvable"}, 404)
        cwd = h["session"]["cwd"] or cwd
        group = group or groups.by_session(sid)
    if read_only(cwd):
        return J({"error": f"projet en lecture seule (règle : ne jamais modifier {common.protected_label()})"}, 403)
    if not sid and not group and not allowed_cwd(cwd):
        return J({"error": "dossier de projet non autorisé"}, 400)
    if not cwd or not os.path.isdir(cwd):
        return J({"error": "dossier du projet absent sur ce PC"}, 400)
    ephemeral.touch(cwd)
    agent = None if group else (b.get("agent") or None)
    if agent and agent not in {a["slug"] for a in agents_list()} and not (common.p("agents", agent, "agent.json").exists()
                                                                            and agenthome.SLUG.match(agent)):
        return J({"error": "agent inconnu"}, 400)
    agent_dirs = agenthome.prepare(agent, cwd) if agent else []   # --agent résolvable depuis le dossier de l'agent
    agent_args = agenthome.inline_args(agent) if agent else []    # et défini en entier : il reprend n'importe quelle conversation
    model = b.get("model") or "auto"
    if not models.valid(model):
        return J({"error": "modèle inconnu"}, 400)
    effort = b.get("effort") or None
    if effort and effort not in EFFORTS:
        return J({"error": "effort inconnu"}, 400)
    mode = b.get("mode") or "default"
    if mode not in runs.MODES:
        return J({"error": "mode inconnu"}, 400)
    if b.get("_check"):   # la file d'attente vérifie la demande avant de la garder
        return J({"ok": True, "session": sid, "cwd": cwd, "title": (engine.apply_meta([dict(h["session"])]) or [{}])[0].get("title") if sid else None})
    if atts:
        msg = (msg + "\n\n" if msg else "") + "Pièces jointes envoyées depuis le téléphone (lis-les avec l'outil Read) :\n" + \
              "\n".join(f"- {a}" for a in atts)
    if updater.restarting() and not b.get("_queued"):   # 2.31 : ClaudyBot redémarre pour se mettre à jour : le message part juste après
        item = resume.add_message(dict(b, session_id=sid, cwd=cwd), "at", (resume._now() + resume.dt.timedelta(seconds=3)).isoformat(),
                                  title=asked[:60], login=login, note="mise à jour de ClaudyBot")
        out = {"queued": item}
        if cid:
            SENT[cid] = out
        return J(out)
    if sid and not b.get("inject") and not b.get("fork") and not b.get("ephemeral") and runs.idle(runs.running_for(sid)):
        b = dict(b, inject=True)   # 2.31 : Claude a répondu et attend ses agents : il lit ce message tout de suite, dans le même tour
    if b.get("inject"):   # 2.30 : « Envoyer maintenant » : le message entre dans le tour en cours, sans l'arrêter
        run = runs.running_for(sid) if sid else None
        if not run or not runs.inject(run, msg, [{"id": a.parent.name, "name": a.name, "size": a.stat().st_size} for a in atts]):
            return J({"error": "aucun tour en cours ne peut recevoir ce message", "inject": False}, 409)
        auth.audit("chat-inject", login=login, session=sid, chars=len(msg), attachments=len(atts))
        out = {"run": run.id, "injected": True}
        if cid:
            SENT[cid] = out
        return J(out)
    def done(run):
        last = next((e for e in reversed(run.events) if e["t"] == "done"), {})
        txt = (last.get("result") or last.get("error") or "Tour terminé").strip()
        push.notify("ClaudyBot · " + me_name(), txt, f"/#/chat/{run.session_id or ''}", kind="done")
        if rcfg().get("auto_title") and run.session_id and not engine.meta_all().get(run.session_id, {}).get("title") and not run.meta.get("cancelled"):
            threading.Thread(target=engine.summarize, args=(run.session_id,), daemon=True).start()
    boost = b.get("boost") or None
    if boost and boost not in modes.BOOSTS:
        return J({"error": "mode inconnu"}, 400)
    try:
        if boost == "ultracode":   # le compte qui a UltraCode (l'actif s'il l'a), quota vérifié
            from remote.server.accounts import runtime as _rt
            acct = _rt.TurnAccount(modes.pick_ultracode(b.get("account")), model)
        else:
            acct = claudy_ext.account_for(model, msg, sid, b.get("account"))
    except ValueError as e:
        return J({"error": str(e)}, 400)
    if not (b.get("voice") or b.get("_queued") or b.get("force") or b.get("fork")):   # quota plein : retenu, il partira tout seul
        until = quota.blocked(model, acct.id if acct else None)
        if until:
            keep = dict(b, session_id=sid, cwd=cwd)
            item = resume.add_message(keep, "quota", until.isoformat(), title=asked[:60], login=login, note="quota atteint")
            auth.audit("message-attente", login=login, session=sid, at=item["at"])
            out = {"queued": item}
            if cid:
                SENT[cid] = out
            return J(out)
    bargs = modes.ultracode_args() if boost == "ultracode" else modes.profond_args(False) if boost == "profond" else ()
    # une seule consigne ajoutée : affichage riche (cartes, trajets, produits) + protocole Profond + Mode Appel
    loc = b.get("location") if isinstance(b.get("location"), dict) else None
    if loc:   # position GPS du téléphone, pour ce message seulement : adresse approximative ajoutée à la consigne
        try:
            loc = {"lat": float(loc["lat"]), "lon": float(loc["lon"]), "acc": float(loc.get("acc") or 0)}
            try:
                loc["place"] = richui.geo_reverse(loc["lat"], loc["lon"]).get("name")
            except Exception:
                pass
        except (KeyError, TypeError, ValueError):
            loc = None
    known = {a["slug"]: a for a in agents_list()}   # @agent (2.15) : seulement des agents existants, jamais l'agent bloqué
    ments = [{"slug": s_, "name": known[s_]["name"], "role": known[s_].get("role") or ""} for s_ in dict.fromkeys(b.get("mentions") or [])
             if isinstance(s_, str) and s_ in known and s_ != agent][:6]
    gtargets = []
    if group:   # les mentions désignent qui répond ; « @tous » = tout le groupe
        gtargets = list(group["members"]) if b.get("everyone") else [m_["slug"] for m_ in ments if m_["slug"] in group["members"]]
        ments = []
    mission = b.get("mission") if b.get("_queued") and not b.get("voice") and not b.get("fork") else None   # 2.32 : seule la file du PC peut lancer un tour de mission
    mprompt = autopilot.system_prompt(mission) if mission else None
    mission = mission if mprompt else None
    agent_args = list(agent_args) + modes.append_args(voice=bool(b.get("voice")), profond=boost == "profond", location=loc, mentions=ments,
                                                      extra=([groups.prompt(group, gtargets)] if group else []) + ([mprompt] if mprompt else []) or None, suggest=True)
    from remote.server import conv
    agent_args = conv.style_args(b.get("style"), agent_args)   # style de sortie choisi pour la conversation (2.24)
    if boost and model in (None, "", "auto"):
        model = "opus"   # chef d'orchestre : le modèle le plus fort ; les sous-agents gardent chacun le leur
    run = runs.start(port, msg, cwd, sid, model, effort, agent, done, login, bool(b.get("fork")),
                     ([engine.uploads_dir()] if atts else []) + agent_dirs + _skill_dirs(), mode, account=acct, boost=boost, boost_args=bargs, agent_args=agent_args,
                     live=True)
    if mission:
        run.meta["mission"] = mission
    if not b.get("voice"):   # gardé pour être remis en attente si la limite coupe ce tour
        run.meta["chat_body"] = dict({k: b[k] for k in resume.KEEP + ("message", "_tries") if b.get(k) not in (None, "", [])}, cwd=cwd, _login=login)
    if group:
        run.meta["group"] = group["id"]
        run.meta["allow_agents"] = list(group["members"])
        if run.session_id:
            groups.set_session(group["id"], run.session_id)
    elif ments:
        run.meta["allow_agents"] = [m_["slug"] for m_ in ments]
    auth.audit("chat", login=login, session=sid, cwd=cwd, model=run.meta["model"], agent=agent, chars=len(msg), boost=boost,
               fork=bool(b.get("fork")), attachments=len(atts), location=bool(loc), mentions=[m["slug"] for m in ments])
    if not sid and not group and not b.get("ephemeral") and not b.get("voice"):
        forge.remember(asked, cwd, run.session_id)
    out = {"run": run.id, "model": run.meta["model"], "effort": run.meta["effort"], "class": run.meta["class"], "boost": boost,
           "account": acct.public() if acct else None}
    if cid:
        SENT[cid] = out
        while len(SENT) > 200:
            SENT.pop(next(iter(SENT)))
    return J(out)


class H(http.server.BaseHTTPRequestHandler):
    server_version = "ClaudyBotRemote/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def log_request(self, code="-", size="-"):
        try:
            c = int(code)
        except Exception:
            return
        if c >= 500:
            logs.log("error", f"{self.command} {self.safe_path()} -> {c}", ip=self.client_address[0])
        elif c in (403, 429):
            logs.log("warn", f"{self.command} {self.safe_path()} -> {c}", ip=self.client_address[0])

    def safe_path(self):
        p = self.path.split("?")[0]
        return "/hook/…" if p.startswith("/hook/") else p   # jamais le jeton d'un webhook dans les journaux

    def setup(self):
        super().setup()
        # `tailscale serve --tcp … --proxy-protocol=1` forwards raw TCP from loopback and prepends "PROXY TCP4 <client> …":
        # take the real tailnet source from it (only when remote.proxy_protocol is on, only from loopback) so whois/peer auth still work.
        if rcfg().get("proxy_protocol") and self.client_address[0] in ("127.0.0.1", "::1"):
            try:
                sk = self.request; sk.settimeout(3); buf = b""
                for _ in range(20):
                    buf = sk.recv(256, socket.MSG_PEEK)
                    if b"\r\n" in buf or not b"PROXY ".startswith(buf[:6]) and not buf.startswith(b"PROXY "):
                        break
                    time.sleep(0.05)
                if buf.startswith(b"PROXY ") and b"\r\n" in buf:
                    end = buf.index(b"\r\n"); parts = buf[:end].decode("ascii", "replace").split()
                    sk.recv(end + 2)
                    if len(parts) >= 6 and parts[1] in ("TCP4", "TCP6"):
                        ipaddress.ip_address(parts[2]); self.client_address = (parts[2], int(parts[4]))
                sk.settimeout(None)
            except Exception as e:
                logs.log("warn", f"PROXY protocol illisible : {type(e).__name__}")

    # ---------- helpers
    def ip(self):
        return self.client_address[0]

    def send_json(self, obj, code=200, extra=None):
        b = json.dumps(obj, ensure_ascii=False).encode()
        if getattr(self, "_set_cookie", None) and not (extra or {}).get("Set-Cookie"):
            extra = {**(extra or {}), "Set-Cookie": self._set_cookie}; self._set_cookie = None
        if code == 200 and self.command == "GET":   # cache de l'app (IndexedDB) : ETag + 304 = rien à retransférer si rien n'a changé
            etag = '"' + hashlib.sha1(b).hexdigest()[:20] + '"'
            extra = {**(extra or {}), "ETag": etag}
            if self.headers.get("If-None-Match") == etag:
                self.send_response(304)
                for k, v in extra.items():
                    self.send_header(k, v)
                self.end_headers(); return
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(b)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers(); self.wfile.write(b)

    def send_audio(self, data, mime):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (self.cors() or {}).items():
            self.send_header(k, v)
        self.end_headers(); self.wfile.write(data)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        lim = 22_000_000 if self.path.startswith("/api/upload") else 70_000_000 if self.path.startswith("/api/files/save") else 30_000_000 if self.path.startswith("/api/storage/replica/") else 20_000_000 if self.path.startswith("/api/artifacts") else 2_000_000 if self.path.startswith(("/api/ext/", "/api/studio/")) else 8_000_000 if self.path.startswith("/api/voice/stt") else 30_000_000 if self.path.startswith("/api/peer/sync/put") else 5_000_000 if self.path.startswith("/api/peer/safebox") else 400_000   # uploads: 15 MB file -> ~20 MB base64 ; save: 50 MB
        if n > lim:
            self.rfile.read(min(n, lim)) if n <= 2 * lim else None
            return {}
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return {}

    def cookie(self, name):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return None

    def who(self):
        """-> (login, proxied) or sends 403 and returns (None, None)."""
        self._set_cookie = None
        pl = auth.proxy_ok(self.ip(), self.headers)
        self.proxied_req = bool(pl)
        if pl:
            return pl, True
        login, why = auth.identity(self.ip(), self.headers)
        if not login:
            auth.audit("refused", ip=self.ip(), path=self.path.split("?")[0], reason=why)
            self.send_json({"error": "accès refusé", "reason": why}, 403)
            return None, None
        return login, False

    def device_login(self, login):
        """Appareil déjà déverrouillé (sur ce PC ou un autre de Monsieur) : nouvelle session sans retaper le PIN."""
        if not auth.device_ok(self.ip(), login):
            return False
        tok = auth.new_session(login, self.ip(), via="appareil")
        self._set_cookie = self.session_cookie(tok)
        auth.audit("login-device", login=login, ip=self.ip())
        return True

    def session_cookie(self, tok):
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" or (".ts.net" in (self.headers.get("Host") or "") and self.ip() in ("127.0.0.1", "::1")) else ""
        return f"cbr={tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age={int(auth.ttl())}{secure}"

    def authed(self, login, proxied):
        if proxied:
            return True
        if auth.session(self.token(), login) or self.device_login(login):
            return True
        self.send_json({"error": "PIN requis"}, 401, self.cors())
        return False

    def forward(self, peer, method, body=None, login=None):
        tok = vault.get("REMOTE_PROXY_TOKEN") or ""   # optional when the peer trusts this node (remote.peer_nodes)
        hd = {"Content-Type": "application/json", "X-CBR-Login": login, "X-CBR": "1"}
        if tok:
            hd["X-CBR-Proxy-Token"] = tok
        try:
            r, _used = peer_open(peer, self.path, hd, data=json.dumps(body).encode() if body is not None else None, method=method, timeout=200 if re.search(r"/api/(carnet/(\w+/ask|suggest)|public/)", self.path) else 60)
        except Exception as e:
            logs.log("error", f"relais vers {peer['name']} impossible : {type(e).__name__}")
            return self.send_json({"error": f"PC {peer['name']} injoignable : {type(e).__name__}"}, 502)
        ctype = r.headers.get("Content-Type", "application/json")
        self.send_response(r.status if hasattr(r, "status") else r.code)
        self.send_header("Content-Type", ctype); self.send_header("Cache-Control", "no-store")
        if "event-stream" in ctype:
            self.send_header("Connection", "close"); self.end_headers()
            try:
                while True:
                    chunk = r.read1(4096) if hasattr(r, "read1") else r.read(1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk); self.wfile.flush()
            except Exception:
                pass
            self.close_connection = True
        else:
            data = r.read(); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)

    # ---------- static
    def artifact(self, rest, login):
        """Fichier d'un artefact (2.24), dans son bac à sable. /artifact/@PC/<id>/… : celui d'un autre PC, relayé."""
        from remote.server import artifacts
        rest = urllib.parse.unquote(rest)
        prefix, pc = "/artifact/", None
        if rest.startswith("@"):
            pc, _, rest = rest[1:].partition("/")
            prefix += "@" + urllib.parse.quote(pc) + "/"
        head, slash, rel = rest.partition("/")
        aid, _, ticket = head.partition("~")
        if not slash:
            self.send_response(301); self.send_header("Location", prefix + urllib.parse.quote(head, safe="~") + "/"); self.send_header("Content-Length", "0"); self.end_headers(); return
        host = self.headers.get("Host") or ""
        if not re.fullmatch(r"[A-Za-z0-9.:\[\]-]{1,200}", host) or not artifacts.ID.match(aid):
            return self.send_json({"error": "artefact inconnu"}, 404)
        if not (self.proxied_req or (ticket and artifacts.ticket_ok(ticket, aid, pc or "")) or auth.session(self.token(), login)):
            return self.send_json({"error": "adresse expirée : rouvrez l'artefact depuis l'application"}, 401)
        scheme = "https" if self.headers.get("X-Forwarded-Proto") == "https" or ".ts.net" in host else "http"
        base = f"{scheme}://{host}{prefix}{head}/"
        try:
            if pc and pc != me_name():
                peer = peers().get(pc)
                if not peer:
                    raise KeyError("PC inconnu")
                hd = {"X-CBR-Login": login, "X-CBR": "1"}
                tok = vault.get("REMOTE_PROXY_TOKEN")
                if tok:
                    hd["X-CBR-Proxy-Token"] = tok
                r, _ = peer_open(peer, "/artifact/" + aid + "/" + urllib.parse.quote(rel), hd, timeout=60)
                if getattr(r, "code", 200) >= 400:
                    raise KeyError("artefact introuvable sur " + pc)
                data, ctype = r.read(), r.headers.get("Content-Type") or "application/octet-stream"
            else:
                data, ctype = artifacts.serve(aid, rel)
            code = 200
        except KeyError as e:
            data, ctype, code = f"<!doctype html><meta charset=utf-8><p style=font-family:system-ui>{html.escape(str(e).strip(chr(39)))}".encode(), "text/html; charset=utf-8", 404
        except OSError:
            data, ctype, code = "<!doctype html><meta charset=utf-8><p>Ce PC ne répond pas.".encode(), "text/html; charset=utf-8", 502
        start, end = 0, len(data) - 1
        rng = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")   # lecture et avance rapide du son et des vidéos
        if code == 200 and rng and (rng.group(1) or rng.group(2)):
            start = int(rng.group(1)) if rng.group(1) else max(0, len(data) - int(rng.group(2)))
            end = min(int(rng.group(2)), end) if rng.group(1) and rng.group(2) else end
            code = 206 if start <= end else 416
        body = data[start:end + 1] if code == 206 else b"" if code == 416 else data
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Accept-Ranges", "bytes")
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
        self.send_header("Content-Security-Policy", artifacts.csp(base))
        self.send_header("Access-Control-Allow-Origin", "*")   # la page, isolée, relit ses propres fichiers ; l'adresse est secrète et réservée au tailnet
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "private, max-age=60")
        self.end_headers(); self.wfile.write(body)

    def page(self, pid, q):
        """Page d'un artefact (2.20) : contenu produit par Claude, toujours servi dans un bac à sable (voir pages.CSP)."""
        try:
            data, code = pages.render(pid.strip("/"), q.get("v")), 200
        except KeyError as e:
            data, code = f"<!doctype html><meta charset=utf-8><p>{str(e).strip(chr(39))}".encode(), 404
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Content-Security-Policy", pages.CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.end_headers(); self.wfile.write(data)

    def static(self, path):
        base = APP if (APP / "index.html").is_file() else TESTC
        if path == "/_test" or path.startswith("/_test/"):   # minimal engine test client (not the real UI)
            base, path = TESTC, path[6:] or "/"
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        f = (base / rel).resolve()
        if not str(f).startswith(str(base.resolve())) or not f.is_file():
            f = base / "index.html"
        data = f.read_bytes()
        ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        if f.suffix == ".webmanifest":
            ctype = "application/manifest+json"
        if f.suffix in (".js", ".mjs"):
            ctype = "text/javascript"
        import hashlib as _hl
        etag = '"' + _hl.sha1(data).hexdigest()[:20] + '"'
        static = f.suffix in (".woff2", ".png", ".svg") and f.parent.name in ("fonts", "icons")
        if f.parent.name.startswith("maplibre-"):
            static = "immutable"
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304); self.send_header("ETag", etag)
            self.send_header("Cache-Control", "max-age=31536000, immutable" if static == "immutable" else "max-age=86400" if static else "no-cache"); self.end_headers(); return
        self.send_response(200)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text") or "json" in ctype or "javascript" in ctype else ""))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("ETag", etag)
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        # le code de l'app est toujours revalidé (ETag) : une mise à jour arrive en entier, jamais à moitié
        self.send_header("Cache-Control", "max-age=31536000, immutable" if static == "immutable" else "max-age=86400" if static else "no-cache")
        if f.name == "sw.js":
            self.send_header("Service-Worker-Allowed", "/")
        self.end_headers(); self.wfile.write(data)

    # ---------- routing
    def token(self):
        a = self.headers.get("Authorization") or ""
        return a[7:].strip() if a.lower().startswith("bearer ") else self.cookie("cbr")

    def cors(self):
        o = self.headers.get("Origin")
        return {"Access-Control-Allow-Origin": o, "Vary": "Origin", "Access-Control-Allow-Credentials": "true"} \
            if o and o in rcfg().get("cors_origins", []) else {}

    def origin_ok(self):
        """Stream/state-changing requests: a browser Origin, when present, must be this very server (or an explicit cors_origins entry)."""
        o = self.headers.get("Origin")
        if not o:
            return True
        if o in rcfg().get("cors_origins", []):
            return True
        return urllib.parse.urlparse(o).netloc.lower() == (self.headers.get("Host") or "").lower()

    def do_OPTIONS(self):
        h = self.cors()
        if not h:
            return self.send_json({"error": "origine non autorisée"}, 403)
        h.update({"Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
                  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-CBR, Last-Event-ID", "Access-Control-Max-Age": "600"})
        self.send_json({}, 200, h)

    def project_cwd(self, q):
        """cwd for file/command endpoints: ?project=<id> (known project) or ?cwd= (known cwd / allowed root)."""
        if q.get("project"):
            p = next((x for x in sessions.list_projects() if x["id"] == q["project"]), None)
            return p["cwd"] if p and p["cwd"] and os.path.isdir(p["cwd"]) else None
        c = q.get("cwd")
        if c and os.path.isdir(c) and (allowed_cwd(c) or read_only(c) and c in {p["cwd"] for p in sessions.list_projects()}):
            return c
        return None

    def invite(self, token):
        try:
            ip = ipaddress.ip_address(self.ip().split("%")[0])
        except ValueError:
            ip = None
        key = f"invite|{self.ip()}"
        page, code = None, 404
        if ip is not None and (ip.is_loopback or ip in auth.TS_NET or ip in auth.TS6):
            if auth.rate_limited(key):
                code = 429
            elif guest.token_ok(token):
                page = guest.render(token, self.ip())
            if page is None and code == 404:
                auth.note_failure(key)
        else:
            code = 403
        body = (page or "<!doctype html><meta charset=utf-8><title>ClaudyBot</title><p>Ce lien n'est pas ou n'est plus valable.</p>").encode()
        self.send_response(200 if page else code)
        for k, v in {"Content-Type": "text/html; charset=utf-8", "Content-Length": str(len(body)), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
                     "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
                     "X-Content-Type-Options": "nosniff"}.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query)); p = u.path
        if p.startswith("/invite/"):   # invité en lecture seule : lien à durée limitée, tailnet ou ce PC seulement
            return self.invite(p[len("/invite/"):])
        if not p.startswith("/api/"):
            login, _ = self.who()   # static shell: identity still required (tailnet only)
            if login and p.startswith("/page/"):
                self.page(p[len("/page/"):], q)
            elif login and p.startswith("/artifact/"):
                self.artifact(p[len("/artifact/"):], login)
            elif login and p == "/shell.json":   # liste des fichiers de l'application, pour la copie gardée par l'app Android
                self.send_json(shell_list(), 200)
            elif login:
                self.static(p)
            return
        if p == "/api/hello":   # no identity needed: lets an app find ClaudyBot servers on the tailnet (nothing sensitive)
            return self.send_json({"app": "claudybot-remote", "v": VERSION, "pc": me_name()}, 200, self.cors())
        login, proxied = self.who()
        if not login:
            return
        if p == "/api/ext/mcp/oauth/callback":   # retour du navigateur du téléphone après la connexion OAuth d'un MCP (validé par « state », à usage unique)
            from remote.server import mcpclient
            try:
                r = mcpclient.oauth_callback(q.get("state"), q.get("code"), q.get("error"))
                msg, ok = (f"Connecteur « {r['name']} » connecté. Le jeton est rangé dans le coffre de ce PC. Vous pouvez revenir dans ClaudyBot.", True) if r.get("ok") else ("Jeton reçu, mais Claude Code n'a pas accepté la configuration.", False)
            except Exception as e:
                msg, ok = str(e) if isinstance(e, PermissionError) else "Connexion impossible : " + type(e).__name__, False
            auth.audit("mcp-oauth-callback", login=login, ok=ok)
            body = ("<!doctype html><html lang=fr><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>ClaudyBot</title>"
                    f"<body><h1>{'Connecté' if ok else 'Échec'}</h1><p>{html.escape(msg)}</p></body></html>").encode()
            self.send_response(200 if ok else 400); self.send_header("Content-Type", "text/html; charset=utf-8"); self.send_header("Content-Security-Policy", CSP)
            self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            return
        if p == "/api/devices":   # tailnet topology: identity required (tailnet + allowed login), PIN not (the app uses it to find the server before login)
            try:
                return self.send_json(tsnet.devices({"port": int(os.environ.get("CBR_PORT") or rcfg().get("port", 8791)), "version": VERSION, "pc": me_name()}), 200, self.cors())
            except Exception as e:
                logs.exc("devices", e)
                return self.send_json({"error": "tailscale indisponible sur ce PC", "detail": type(e).__name__}, 503, self.cors())
        if p == "/api/peer/device":
            return self.send_json(pinsync.handle_device("GET", None) if proxied else {"error": "interdit"}, 200 if proxied else 403)
        if p == "/api/peer/pin":   # un pair (jamais le téléphone) demande l'empreinte du PIN commun
            return self.send_json(pinsync.handle("GET", None) if proxied else {"error": "interdit"}, 200 if proxied else 403)
        if p == "/api/me":
            return self.send_json({"login": login, "authed": proxied or bool(auth.session(self.token(), login)) or self.device_login(login), "pc": me_name(),
                                   "pin_set": auth.pin_is_set(), "vapid": push.public_key(), "version": VERSION,
                                   "claude": runs.core_runner.claude_bin()}, 200, self.cors())
        if not self.authed(login, proxied):
            return
        if not proxied:
            phones.note(self.headers.get("User-Agent"))   # 2.31 : quelle version de l'application Android utilise ce téléphone
        pc = q.get("pc")
        if pc and pc != me_name() and not proxied:  # un seul saut : une requête relayée n'est jamais re-relayée (anti-boucle)
            peer = peers().get(pc)
            return self.forward(peer, "GET", login=login) if peer else self.send_json({"error": "PC inconnu"}, 404)
        try:
            return self.get_api(p, q, login)
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError) as e:   # le téléphone a quitté la page : pas une erreur
            logs.log("info", f"GET {p} : connexion fermée avant la réponse ({type(e).__name__})")
            try:
                return self.send_json({"error": "connexion interrompue"}, 500)
            except OSError:
                self.close_connection = True
                return
        except Exception as e:
            common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "remote GET " + p, "error": repr(e)[:300]})
            logs.exc("GET " + p, e)
            return self.send_json({"error": "erreur interne"}, 500)

    def get_api(self, p, q, login):
        J = lambda o, c=200: self.send_json(o, c, self.cors())
        if p == "/api/pcs":
            return J({"pcs": pcs_status()})
        if p == "/api/browser":
            names = {}
            try:
                names = {a["slug"]: {"name": a.get("name") or a["slug"], "avatar": agenthome.avatar(a)} for a in agenthome._agents()}
            except Exception:
                pass
            return J({"sessions": [{**x, **names.get(x["key"], {"name": "Claude"})} for x in browser.sessions()], "width": browser.W, "height": browser.H})
        m = re.fullmatch(r"/api/browser/([a-z0-9._-]+)/shot", p)
        if m:
            out = browser.act(m.group(1), "shot", human=True)
            if not isinstance(out, (bytes, bytearray)):
                return J({"error": out.get("error", "pas de page ouverte")}, 404)
            self.send_response(200); self.send_header("Content-Type", "image/jpeg"); self.send_header("Content-Length", str(len(out)))
            self.send_header("Cache-Control", "no-store"); self.send_header("X-Content-Type-Options", "nosniff"); self.end_headers()
            self.wfile.write(out); return
        if p == "/api/connectors":
            return J(connectors.account(fresh=q.get("fresh") == "1", background=q.get("fresh") != "1" and q.get("wait") != "1"))
        if p == "/api/connectors/catalog":
            return J(connectors.search(q.get("q", ""), q.get("cat", ""), int(q.get("offset", 0) or 0), int(q.get("limit", 40) or 40), q.get("refresh") == "1"))
        m = re.fullmatch(r"/api/connectors/catalog/([a-z0-9._-]+)", p)
        if m:
            try:
                return J(connectors.detail(m.group(1)))
            except ValueError as e:
                return J({"error": str(e)}, 404)
        m = re.fullmatch(r"/api/connectors/icon/([a-z0-9._-]+)", p)
        if m:
            try:
                data, mime = connectors.icon(m.group(1))
            except Exception:
                return J({"error": "icône introuvable"}, 404)
            self.send_response(200); self.send_header("Content-Type", mime); self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "private, max-age=604800"); self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox"); self.end_headers()
            self.wfile.write(data); return
        if p == "/api/share":   # dépôt GitHub d'un projet et personnes qui y ont accès
            cwd = q.get("cwd") or ""
            if not allowed_cwd(cwd):
                return J({"error": "projet inconnu ou protégé"}, 403)
            try:
                return J(share.status(cwd))
            except share.ShareError as e:
                return J({"error": str(e)}, 502)
        if p == "/api/projects":
            ps = sessions.list_projects()
            try:
                names = {a["slug"]: a.get("name") or a["slug"] for a in agenthome._agents() if not agenthome._blocked(a)}
            except Exception:
                names = {}
            for x in ps:
                x["read_only"] = read_only(x["cwd"])
                sl = agenthome._cwd_slug(x["cwd"]) if names else None
                if sl and sl in names:   # dossier d'un agent : son nom, pas son identifiant
                    x["name"] = names[sl]; x["agent"] = sl
            ps = newproject.merge(ps)
            for x in ps:
                x.setdefault("read_only", read_only(x["cwd"]))
            return J({"projects": ps, "roots": [str(common.root())] + rcfg().get("project_roots", [])})
        if p == "/api/prefs":
            from remote.server import prefs
            return J(prefs.load())
        m = re.fullmatch(r"/api/sessions/([\w-]+)/agents/([\w-]+)", p)
        if m:
            d = sessions.agent_detail(m.group(1), m.group(2))
            return J(d or {"error": "détail de cet agent introuvable"}, 200 if d else 404)
        if p == "/api/sessions":
            ss = engine.apply_meta(sessions.list_sessions(q.get("project"), q.get("q"), int(q.get("limit", 100))))
            active = {r.session_id for r in runs.RUNS.values() if not r.done and not r.meta.get("side")}
            for s in ss:
                s["read_only"] = read_only(s["cwd"]); s["running"] = s["id"] in active; s["pc"] = me_name()
                eph = ephemeral.info(s["cwd"], _ts(s.get("updated")), rcfg())
                if eph:
                    s["ephemeral"] = eph
                else:
                    s.pop("ephemeral", None)   # la liste est en cache : ne pas garder une ancienne étiquette
            if q.get("all") and not self.proxied_req and not q.get("project"):
                ss = merge_peer_sessions(ss, q, login)
            from remote.server import conv
            return J({"sessions": conv.apply(ss), "sections": conv.sections()})
        if p == "/api/search":
            if q.get("all"):   # recherche globale (2.19)
                roots = [x["cwd"] for x in sessions.list_projects() if x["cwd"] and (allowed_cwd(x["cwd"]) or read_only(x["cwd"]))]
                auth.audit("search", login=login, chars=len(q.get("q", "")))
                return J(find.search(q.get("q", "")[:200], roots, [k for k in (q.get("in") or "").split(",") if k] or None))
            return J({"hits": engine.search_all(q.get("q", ""), int(q.get("limit", 40)), q.get("project"))})
        m = re.fullmatch(r"/api/session/([\w-]+)/export", p)   # conversation brute, pour la synchro entre PC (pairs seulement)
        if m:
            if not getattr(self, "proxied_req", False):
                return J({"error": "réservé aux PC appairés"}, 403)
            d = convsync.export(m.group(1))
            return J(d or {"error": "session introuvable"}, 200 if d else 404)
        m = re.fullmatch(r"/api/session/([\w-]+)/image", p)   # image collée dans un message de la conversation (2.15)
        if m:
            got = sessions.image_bytes(m.group(1), q.get("ref", ""))
            if not got:
                return J({"error": "image introuvable"}, 404)
            data, mime = got
            self.send_response(200); self.send_header("Content-Type", mime); self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "private, max-age=86400"); self.send_header("X-Content-Type-Options", "nosniff"); self.end_headers()
            self.wfile.write(data); return
        m = re.fullmatch(r"/api/session/([\w-]+)", p)
        if m:
            aft = int(q["after"]) if q.get("after", "").isdigit() else None
            if aft is not None and q.get("wait") == "1" and not runs.running_for(m.group(1)):   # attente active : direct d'une conversation menée ailleurs
                sessions.wait_change(m.group(1), aft, min(25.0, float(q.get("t", 25) or 25)))
            h = sessions.history(m.group(1), int(q.get("limit", 2000)), after=aft)
            if not h and runs.running_for(m.group(1)):   # brand-new session whose transcript is not on disk yet
                r0 = runs.running_for(m.group(1))
                h = {"session": {"id": m.group(1), "cwd": r0.meta.get("cwd"), "title": r0.message[:60], "project": None}, "items": []}
            if h:
                h["session"]["read_only"] = read_only(h["session"]["cwd"])
                eph0 = ephemeral.info(h["session"]["cwd"], _ts(h["session"].get("updated")), rcfg())
                if eph0:
                    h["session"]["ephemeral"] = eph0
                engine.apply_meta([h["session"]])
                try:
                    h["session"]["agent"] = agenthome.session_agent(m.group(1), h["session"]["cwd"])
                except Exception:
                    h["session"]["agent"] = None
                g = groups.by_session(m.group(1))
                if g:
                    h["session"]["group"] = groups.public(g)
                    h["session"]["title"] = g["name"]
                    h["session"]["agent"] = None
                r = runs.running_for(m.group(1))
                if r:   # turn still running: drop what Claude already wrote for it; the client replays the run from event 0
                    import datetime as _dt
                    cut = _dt.datetime.fromtimestamp(r.started - 1, _dt.timezone.utc)
                    def _before(it):
                        try:
                            return _dt.datetime.fromisoformat((it.get("ts") or "").replace("Z", "+00:00")) < cut
                        except Exception:
                            return True
                    h["items"] = [it for it in h["items"] if _before(it)]
                    h["running"] = {"id": r.id, "message": r.message, "started": r.started, "model": r.meta["model"], "effort": r.meta["effort"],
                                    "events": len(r.events)}
            if h and "base" in h:   # indices absolus (2.15) : offset = index du premier élément renvoyé
                h["offset"] = h["base"]; h["total"] = h["base"] + len(h["items"])
            return J(h or {"error": "session introuvable"}, 200 if h else 404)
        if p == "/api/where":
            return J(where(q.get("session") or "", login, local=bool(q.get("local")) or bool(self.proxied_req)))
        if p == "/api/agents/status":
            st = agentlink.status()
            if q.get("pcs") == "all" and not self.proxied_req and peers():
                st = merge_peer_status(st, login)
            return J({"status": st})
        if p == "/api/groups":
            return J({"groups": groups.listing()})
        if p == "/api/suggestions":
            return J({"suggestions": suggest.listing(q.get("session"))})
        if p == "/api/checkin":
            return J(scheduler.checkin_get())
        if p == "/api/agents":
            return J({"agents": agents_list(), "models": MODELS, "efforts": EFFORTS, "modes": list(runs.MODES), "catalog": models.catalog()})
        if p == "/api/models":
            return J(models.catalog())
        if p == "/api/limits":
            if q.get("refresh") == "1":   # « Actualiser » : relit les valeurs exactes tout de suite
                from remote.server.accounts import usage as acc_usage
                limits._cache["v"] = None; acc_usage._cache.clear()
            d = limits.compute()
            w = d.get("week") or {}
            return J({**d, "forecast": quota.forecast({"windows": {"seven_day": {"pct": w.get("pct"), "resets_at": w.get("resets_at")}}})})
        if p == "/api/commands":
            return J({"commands": engine.commands(self.project_cwd(q))})
        if p == "/api/files":
            cwd = self.project_cwd(q)
            if not cwd:
                return J({"error": "projet inconnu"}, 404)
            if q.get("file"):
                r = engine.read_file(cwd, q["file"]); auth.audit("file-read", login=login, cwd=cwd, file=q["file"], ok=bool(r))
                return J(r or {"error": "fichier introuvable ou protégé"}, 200 if r else 404)
            r = engine.list_dir(cwd, q.get("path", ""))
            return J(r or {"error": "dossier introuvable ou protégé"}, 200 if r else 404)
        if p == "/api/git":
            cwd = self.project_cwd(q)
            return J(engine.git_status(cwd) or {"error": "pas un dépôt git"}, 200 if cwd else 404)
        if p == "/api/permissions":
            return J({"pending": runs.pending()})
        if p == "/api/permissions/settings":
            from remote.server import permrules
            return J(permrules.public())
        if p == "/api/modes":
            return J(modes.status())
        if p == "/api/ephemeral/settings":
            return J({"minutes": ephemeral.ttl_min(rcfg())})
        if p == "/api/notify/feed":   # notifications récentes (l'APK les lit en arrière-plan) ; all=1 : tous les PC
            since = float(q.get("since") or 0)
            items = push.feed(since)
            if q.get("all") and not self.proxied_req:
                items = merge_peer_feed(items, since, login)
            return J({"items": items, "now": time.time()})
        if p == "/api/notify/settings":
            return J(push.settings())
        if p == "/api/autostart":   # ouvrir l'app à l'ouverture de session Windows
            return J(autostart.status())
        if p == "/api/safe":   # coffre personnel : noms et résumés, jamais un secret ; pas à travers un autre PC
            if self.proxied_req:
                return J({"error": "le coffre ne se lit que sur son PC"}, 403)
            try:
                return J({"types": safe.schema(), "items": safe.listing(), "pc": me_name(), "open": safe.granted(self.token())})
            except OSError:
                return J({"error": "coffre illisible : il appartient à une autre session Windows"}, 500)
        if p == "/api/vault":   # noms des secrets du coffre (jamais les valeurs)
            return J({"items": agentlink.vault_list()})
        if p == "/api/pcs/link":   # tous les PC et l'état de celui-ci
            return J({**devicelink.pcs(), "here": devicelink.info()})
        if p == "/api/runs":
            rl = [{"id": r.id, "session_id": r.session_id, "done": r.done, "cwd": r.meta["cwd"], "model": r.meta["model"],
                   "started": r.started, "agent": r.meta.get("agent")} for r in runs.RUNS.values() if not r.done or q.get("all")]
            if q.get("pcs") == "all" and not self.proxied_req and peers():
                rl = merge_peer_runs(rl, login)
            return J({"runs": rl})
        m = re.fullmatch(r"/api/runs/(\w+)/events", p)
        if m and not self.origin_ok():
            return self.send_json({"error": "origine non autorisée"}, 403)
        if m:
            lei = self.headers.get("Last-Event-ID") or ""
            return self.sse(m.group(1), int(q["from"]) if q.get("from", "").isdigit() else (int(lei) + 1 if lei.isdigit() else 0))
        if p == "/api/route":
            return J(router.route(q.get("text", "")))
        if (p == "/api/tasks/board" or p.startswith("/api/routines/")) and taskboard.handle_get(p, q, J):
            return
        if p.startswith("/api/gh/") and ghcli.handle_get(p, q, J):
            return
        if p == "/api/pcapp" and pcapp.handle_get(p, q, J):
            return
        if p.startswith("/api/voice") and voicehub.handle_get(p, q, J):
            return
        if p == "/api/tasks":
            return J({"tasks": taskboard.tasks_list()})
        if p == "/api/routines":
            return J({"routines": engine.app_routines(), "machines": [[h, "Serveur" if (m or {}).get("role") == "server" else h]
                                                                   for h, m in (common.config().get("machines") or {}).items()]})
        if p == "/api/memory" and q.get("raw"):
            return J(engine.memory_view(q.get("q")))   # files / search hits (API v2)
        if p == "/api/memory":
            items = engine.memory_items()
            if q.get("q"):
                ql = q["q"].lower(); items = [m for m in items if ql in m["text"].lower()]
            return J({"memory": items})
        if p == "/api/usage":
            u = engine.app_usage(); u["detail"] = engine.usage(int(q.get("days", 7)))
            return J(u)
        if p == "/api/costs":   # dépenses par projet / agent / routine, prévision, derniers tours (2.19)
            return J(costs.compute(int(q.get("days") or 7)))
        if p == "/api/queue":
            return J(resume.listing(q.get("session") or None))
        if p == "/api/missions":   # 2.32 : missions autonomes de ce PC
            return J(autopilot.listing(q.get("session") or None))
        m = re.fullmatch(r"/api/missions/(ms[0-9a-f]{10})", p)
        if m:
            try:
                return J(autopilot.get(m.group(1)))
            except KeyError:
                return J({"error": "mission inconnue"}, 404)
        if p == "/api/resume":
            return J(resume.listing())
        if p == "/api/logs":
            n = max(20, min(int(q.get("n", 300)), 1000))
            ls = logs.tail(n, q.get("level"), q.get("q"), q.get("source"))
            return J({"pc": me_name(), "version": VERSION, "lines": ls, "count": len(ls)})
        if p == "/api/health":
            return J({"ok": True, "pc": me_name(), "version": VERSION, "active_runs": sum(1 for r in runs.RUNS.values() if not r.done)})
        if claudy_ext.get(self, p, q, login, J):
            return
        J({"error": "inconnu"}, 404)

    def sse(self, rid, i):
        run = runs.RUNS.get(rid)
        if not run:
            return self.send_json({"error": "run inconnu"}, 404)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store"); self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        for k, v in self.cors().items():
            self.send_header(k, v)
        self.end_headers()
        self.close_connection = True
        try:
            while True:
                evs, done = run.wait_from(i, 15)
                for ev in evs:
                    self.wfile.write(f"id: {ev['i']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n".encode()); i = ev["i"] + 1
                if not evs:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
                if done and i >= len(run.events):
                    break
        except Exception:
            pass

    def do_POST(self):
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query)); p = u.path
        if p == "/internal/quit":   # graceful hand-over to a newer instance (loopback + vault token) — nothing is ever killed
            tok = vault.get("REMOTE_QUIT_TOKEN") or ""
            if not ipaddress.ip_address(self.ip()).is_loopback or not tok or self.headers.get("X-CBR-Quit") != tok:
                return self.send_json({"error": "interdit"}, 403)
            self.send_json({"ok": True})
            threading.Thread(target=lambda: (time.sleep(0.5), os._exit(0)), daemon=True).start()
            return
        if p == "/internal/agents":   # outils « agents » d'un tour en cours (MCP local, jeton du tour)
            if not ipaddress.ip_address(self.ip()).is_loopback:
                return self.send_json({"error": "interdit"}, 403)
            try:
                return self.send_json(agentlink.handle(self.body(), self.server.server_address[1]))
            except PermissionError as e:
                return self.send_json({"error": str(e)}, 403)
            except Exception as e:
                logs.exc("agents", e); return self.send_json({"error": f"{type(e).__name__}: {str(e)[:200]}"}, 500)
        if p == "/internal/perm":
            if not ipaddress.ip_address(self.ip()).is_loopback:
                return self.send_json({"error": "interdit"}, 403)
            b = self.body()
            return self.send_json(runs.perm_request(b.get("run"), b.get("token"), b.get("tool"), b.get("input") or {}))
        if p.startswith("/hook/"):   # webhook d'une routine : le jeton de l'adresse fait foi ; ce PC ou le tailnet seulement
            ip = ipaddress.ip_address(self.ip())
            if not (ip.is_loopback or (ip.version == 4 and ip in ipaddress.ip_network("100.64.0.0/10"))):
                return self.send_json({"error": "interdit"}, 403)
            n = min(int(self.headers.get("Content-Length") or 0), 8000)
            code, res = triggers.hook(p[len("/hook/"):], self.rfile.read(n).decode("utf-8", "replace") if n > 0 else "")
            return self.send_json(res, code)
        login, proxied = self.who()
        if not login:
            return
        if not self.origin_ok():
            return self.send_json({"error": "origine non autorisée"}, 403)
        if self.headers.get("X-CBR") != "1":   # CSRF guard: custom header impossible cross-origin without CORS
            return self.send_json({"error": "en-tête X-CBR manquant"}, 400)
        b = self.body()
        J = lambda o, c=200, x=None: self.send_json(o, c, {**self.cors(), **(x or {})})
        if p == "/api/peer/pin":
            if not proxied:
                return J({"error": "interdit"}, 403)
            try:
                return J(pinsync.handle("POST", b))
            except ValueError as e:
                return J({"error": str(e)}, 400)
        if p == "/api/login":
            tok, code = auth.login(login, self.ip(), str(b.get("pin", "")))
            if not tok:
                return J({"error": "PIN incorrect" if code == 401 else "trop d'essais, réessayez dans 15 min"}, code)
            pinsync.push_device(self.ip(), login, time.time() + auth.ttl())   # déverrouillé ici = déverrouillé sur les autres PC
            return J({"ok": True, "token": tok, "expires_in": int(auth.ttl())}, 200, {"Set-Cookie": self.session_cookie(tok)})
        if p in claudy_ext3.PEER_POSTS:   # synchro, sauvegardes et empreintes entre PC
            if not proxied:
                return J({"error": "interdit"}, 403)
            claudy_ext3.peer_post(self, p, b, J)
            return
        if p in ("/api/bio/challenge", "/api/bio/unlock"):   # déverrouillage par empreinte : avant toute session
            if proxied:
                return J({"error": "interdit via un autre PC"}, 403)
            if p.endswith("challenge"):
                try:
                    return J({"challenge": biometric.challenge(b.get("id"), login)})
                except LookupError as e:
                    return J({"error": str(e).strip("'\"")}, 404)
            tok, code = biometric.unlock(b.get("id"), b.get("challenge"), b.get("signature"), login, self.ip())
            if not tok:
                return J({"error": "empreinte refusée : entrez le PIN" if code == 401 else "trop d'essais, réessayez dans 15 min"}, code)
            pinsync.push_device(self.ip(), login, time.time() + auth.ttl())
            return J({"ok": True, "token": tok, "expires_in": int(auth.ttl())}, 200, {"Set-Cookie": self.session_cookie(tok)})
        if p == "/api/pin/setup":   # first-run PIN: direct (not relayed) requests from an allowed tailnet identity, only while no PIN exists
            if proxied:
                return J({"error": "interdit via un autre PC"}, 403)
            ok, code, msg = auth.setup_pin(str(b.get("pin", "")), login, self.ip())
            if not ok:
                return J({"error": msg}, code)
            pinsync.push_async(False)   # même PIN sur les autres PC qui n'en ont pas
            tok, _ = auth.login(login, self.ip(), str(b.get("pin")))
            pinsync.push_device(self.ip(), login, time.time() + auth.ttl())
            return J({"ok": True, "store": msg}, 200, {"Set-Cookie": self.session_cookie(tok)})
        if p == "/api/peer/act":   # un autre PC de Monsieur agit ici (relais authentifié uniquement)
            if not proxied:
                return J({"error": "interdit"}, 403)
            try:
                res = devicelink.handle(b, self.server.server_address[1], login)
            except (ValueError, PermissionError, FileNotFoundError, RuntimeError, KeyError) as e:
                return J({"error": str(e)}, 400)
            auth.audit("peer-act", login=login, act=b.get("act"))
            return J(res)
        if p.startswith("/api/safe/"):
            if proxied:
                return J({"error": "le coffre ne se lit que sur son PC"}, 403)
            try:
                if p == "/api/safe/save":
                    return J(safe.save(b))
                if p == "/api/safe/delete":
                    safe.delete(str(b.get("id") or ""))
                    return J({"ok": True})
                if p == "/api/safe/lock":
                    safe.lock(self.token())
                    return J({"ok": True})
                if p == "/api/safe/reveal":
                    tok = self.token()
                    if not safe.granted(tok):
                        bio = b.get("bio") if isinstance(b.get("bio"), dict) else None
                        if bio:
                            code = biometric.check(bio.get("id"), bio.get("challenge"), bio.get("signature"), login, self.ip())
                        elif b.get("pin"):
                            key = f"safe|{login}|{self.ip()}"
                            code = 429 if auth.rate_limited(key) else 200 if auth.check_pin(str(b.get("pin"))) else 401
                            if code == 401:
                                auth.note_failure(key)
                                auth.audit("coffre-pin-faux", login=login, ip=self.ip())
                        else:
                            return J({"need": "pin"})
                        if code != 200:
                            return J({"error": "trop d'essais, réessayez dans 15 min" if code == 429 else "code PIN incorrect" if not bio else "empreinte refusée"}, 429 if code == 429 else 403)
                        safe.grant(tok)
                    out = safe.reveal(str(b.get("id") or ""))
                    auth.audit("coffre-affiche", login=login, item=out["id"])   # jamais le contenu
                    return J(out)
            except KeyError as e:
                return J({"error": str(e).strip("'\"")}, 404)
            except ValueError as e:
                return J({"error": str(e)}, 400)
            except OSError:
                return J({"error": "coffre illisible : il appartient à une autre session Windows"}, 500)
            return J({"error": "action inconnue"}, 404)
        if p in ("/api/share/invite", "/api/share/remove"):   # donne ou retire un accès à quelqu'un : PIN à chaque fois
            cwd = str(b.get("cwd") or "")
            if not allowed_cwd(cwd):
                return J({"error": "projet inconnu ou protégé"}, 403)
            key = f"share|{login}|{self.ip()}"
            if auth.rate_limited(key):
                return J({"error": "trop d'essais, réessayez dans 15 min"}, 429)
            if not auth.check_pin(str(b.get("pin") or "")):
                auth.note_failure(key)
                auth.audit("partage-pin-faux", login=login, ip=self.ip())
                return J({"error": "code PIN incorrect"}, 403)
            try:
                if p.endswith("invite"):
                    out = share.invite(cwd, b.get("user"))
                    auth.audit("partage-invitation", login=login, compte=out["login"])
                    return J(out)
                return J(share.remove(cwd, b.get("user"), b.get("invitation")))
            except share.ShareError as e:
                return J({"error": str(e)}, 400)
        if p == "/api/vault":   # ajouter ou remplacer un secret (la valeur va au coffre de Windows et n'est jamais renvoyée)
            try:
                n = agentlink.vault_store(b.get("name"), b.get("value"), b.get("label"), "Monsieur")
            except ValueError as e:
                return J({"error": str(e)}, 400)
            return J({"ok": True, "name": n, "env": "CBR_SECRET_" + n})
        if p == "/api/ephemeral/keep":   # garder une conversation éphémère (elle ne sera plus supprimée)
            h = sessions.history(str(b.get("session_id") or ""), 1)
            if not h:
                return J({"error": "session introuvable"}, 404)
            try:
                ephemeral.keep(h["session"]["cwd"])
            except KeyError as e:
                return J({"error": str(e)}, 400)
            return J({"ok": True})
        if p == "/api/notify/settings":
            return J(push.set_settings(b))
        if p == "/api/autostart":
            if self.proxied_req:
                return J({"error": "réglage local à chaque PC"}, 403)
            try:
                return J(autostart.set_open_app(bool(b.get("open_app")), devicelink.H.get("port", 8791)))
            except Exception as e:
                return J({"error": str(e)}, 400)
        if p == "/api/ephemeral/settings":
            try:
                return J({"minutes": ephemeral.set_minutes(b.get("minutes"))})
            except (TypeError, ValueError) as e:
                return J({"error": str(e)}, 400)
        if p == "/api/vault/delete":
            try:
                agentlink.vault_delete(str(b.get("name") or ""))
            except KeyError:
                return J({"error": "inconnu"}, 404)
            return J({"ok": True})
        if p == "/api/pcs/act":   # Monsieur, depuis l'app, agit sur un PC (celui-ci ou un autre)
            if proxied:
                return J({"error": "interdit"}, 403)
            res = devicelink.on(b.get("pc"), {k: v for k, v in b.items() if k != "pc"}, self.server.server_address[1], login)
            auth.audit("device-act", login=login, pc=b.get("pc"), act=b.get("act"))
            return J(res, 400 if res.get("error") else 200)
        if p == "/api/peer/device":   # un pair annonce un appareil déverrouillé (ou verrouillé)
            if not proxied:
                return J({"error": "interdit"}, 403)
            try:
                return J(pinsync.handle_device("POST", b))
            except (ValueError, KeyError) as e:
                return J({"error": str(e)}, 400)
        if p == "/api/logout":
            dev = auth.logout(self.token(), self.ip()); auth.audit("logout", login=login)
            if dev:
                pinsync.push_device(dev, login, 0)   # verrouiller = verrouiller partout
            return J({"ok": True}, 200, {"Set-Cookie": "cbr=; Max-Age=0; Path=/"})
        if not self.authed(login, proxied):
            return
        pc = q.get("pc")
        if pc and pc != me_name() and not proxied:
            peer = peers().get(pc)
            return self.forward(peer, "POST", b, login) if peer else self.send_json({"error": "PC inconnu"}, 404)
        try:
            return self.post_api(p, b, login, J)
        except (ValueError, KeyError, SystemExit) as e:
            return J({"error": str(e) or "requête invalide"}, 400)
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError) as e:   # le téléphone a quitté la page : pas une erreur
            logs.log("info", f"POST {p} : connexion fermée avant la réponse ({type(e).__name__})")
            try:
                return J({"error": "connexion interrompue"}, 500)
            except OSError:
                self.close_connection = True
                return
        except Exception as e:
            common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "remote POST " + p, "error": repr(e)[:300]})
            logs.exc("POST " + p, e)
            return J({"error": "erreur interne"}, 500)

    def change_pin(self, b, login, J):
        """PIN change from the phone: needs the current PIN (same rate limit as login), new PIN >= 6 digits."""
        key = f"{login}|{self.ip()}"
        if auth.rate_limited(key):
            return J({"error": "trop d'essais, réessayez dans 15 min"}, 429)
        old, new = str(b.get("old", "")), str(b.get("new", ""))
        if not auth.check_pin(old):
            auth.note_failure(key); auth.audit("pin-change-fail", login=login, ip=self.ip())
            return J({"error": "PIN actuel incorrect"}, 401)
        if len(new) < 6 or not new.isdigit() or new == old:
            return J({"error": "nouveau PIN : 6 chiffres minimum, différent de l'actuel"}, 400)
        try:
            auth.set_pin(new)
        except BaseException as e:
            return J({"error": f"stockage du PIN impossible ({type(e).__name__})"}, 500)
        auth.audit("pin-changed", login=login, ip=self.ip())
        biometric.revoke("*")   # nouveau PIN : les empreintes sont à enregistrer à nouveau
        claudy_ext3._to_peers("/api/peer/bio", {"revoke": "*"})
        pinsync.push_async(True)   # Monsieur a changé son PIN : le même partout
        return J({"ok": True})

    def do_DELETE(self):
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query))
        m = re.fullmatch(r"/api/memory/(\w+)", u.path)
        if not m:
            return self.send_json({"error": "inconnu"}, 404)
        login, proxied = self.who()
        if not login:
            return
        if self.headers.get("X-CBR") != "1":
            return self.send_json({"error": "en-tête X-CBR manquant"}, 400)
        if not self.authed(login, proxied):
            return
        if q.get("pc") and q["pc"] != me_name() and not proxied:
            peer = peers().get(q["pc"])
            return self.forward(peer, "DELETE", None, login) if peer else self.send_json({"error": "PC inconnu"}, 404)
        try:
            auth.audit("memory-delete", login=login, id=m.group(1))
            return self.send_json(engine.memory_delete(m.group(1)), 200, self.cors())
        except ValueError as e:
            return self.send_json({"error": str(e)}, 404, self.cors())

    def post_api(self, p, b, login, J):
        m = re.fullmatch(r"/api/groups(?:/(g\w+))?(?:/(delete|restore))?", p)
        if m:
            gid, act = m.groups()
            try:
                if not gid:
                    return J(groups.create(b, login))
                return J(groups.delete(gid, login) if act == "delete" else groups.restore(gid, login) if act == "restore"
                         else groups.update(gid, b, login))
            except LookupError as e:
                return J({"error": str(e)}, 404)
            except ValueError as e:
                return J({"error": str(e)}, 400)
        m = re.fullmatch(r"/api/suggestions/(\w+)", p)
        if m:
            try:
                return J(suggest.decide(m.group(1), b.get("action"), login))
            except LookupError as e:
                return J({"error": str(e)}, 404)
            except ValueError as e:
                return J({"error": str(e)}, 400)
        if p == "/api/checkin":
            if b.get("run"):
                return J(scheduler.checkin_run(manual=True))
            try:
                return J(scheduler.checkin_set(str(b.get("freq")), login))
            except ValueError as e:
                return J({"error": str(e)}, 400)
        m = re.fullmatch(r"/api/browser/([a-z0-9._-]+)", p)
        if m:
            action = str(b.get("action"))
            if action not in ("open", "click", "type", "key", "scroll", "back", "close", "hold", "release", "forget"):
                return J({"error": "action inconnue"}, 400)
            if action in ("close", "forget", "hold", "release"):
                auth.audit("browser-" + action, login=login, key=m.group(1))
            out = browser.act(m.group(1), action, {k: b.get(k) for k in ("url", "x", "y", "text", "submit", "key", "direction")}, human=True)
            out = {k: v for k, v in out.items() if k not in ("elements", "text")}
            return J(out, 400 if out.get("error") else 200)
        if p == "/api/connectors/toggle":
            try:
                return J(connectors.toggle(str(b.get("name")), bool(b.get("on"))))
            except ValueError as e:
                return J({"error": str(e)}, 404)
        if p == "/api/chat":
            b = {k: v for k, v in b.items() if not str(k).startswith("_")}   # champs réservés à la file du PC
            return send_chat(b, login, self.server.server_address[1], J)
        m = re.fullmatch(r"/api/queue/([0-9a-f]{12})", p)
        if m:
            try:
                out = resume.action(m.group(1), str(b.get("action")), b.get("message"), b.get("when"), b.get("at"), b.get("attachments"))
            except KeyError as e:
                return J({"error": str(e).strip("'")}, 404)
            except ValueError as e:
                return J({"error": str(e)}, 400)
            auth.audit("message-attente", login=login, action=str(b.get("action"))[:12])
            return J(out)
        if p == "/api/missions":   # 2.32 : lancer une mission autonome
            b = {k: v for k, v in b.items() if not str(k).startswith("_")}
            sid, got = b.get("session_id") or b.get("session") or None, {}
            if b.get("mode") == "plan":
                return J({"error": "le mode plan ne convient pas à une mission : Claude ne ferait que proposer"}, 400)
            chk = {k: b[k] for k in ("cwd", "model", "effort", "agent", "mode", "account") if b.get(k)}
            send_chat(dict(chk, message=str(b.get("goal") or "mission"), session_id=sid, _check=True), login, self.server.server_address[1], lambda o, c=200: got.update(code=c, data=o))
            if got.get("code") != 200:
                return J(got["data"], got["code"])
            try:
                out = autopilot.start(b.get("goal"), got["data"]["cwd"], b.get("hours"), bool(b.get("workaholic")), b.get("budget"), got["data"]["session"] or sid,
                                      b.get("model"), b.get("effort"), b.get("agent"), b.get("mode"), b.get("account"), login, got["data"].get("title"))
            except ValueError as e:
                return J({"error": str(e)}, 400)
            return J(out)
        m = re.fullmatch(r"/api/missions/(ms[0-9a-f]{10})", p)
        if m:
            try:
                return J(autopilot.command(m.group(1), str(b.get("op")), login, hours=b.get("hours")))
            except KeyError:
                return J({"error": "mission inconnue"}, 404)
            except ValueError as e:
                return J({"error": str(e)}, 400)
        if p == "/api/queue":   # mettre un message en file, ou le programmer (2.28)
            b = {k: v for k, v in b.items() if not str(k).startswith("_")}
            when, got = str(b.get("when") or ""), {}
            after = str(b.get("after") or "")[:32]
            sid = b.get("session_id")
            if not sid and after in runs.RUNS:   # première réponse d'une conversation neuve : on la rejoindra
                sid = runs.RUNS[after].session_id
            check = dict(b, _check=True, session_id=sid)
            if not sid and when == "turn" and after not in runs.RUNS:
                return J({"error": "aucune réponse en cours à attendre"}, 400)
            send_chat(check, login, self.server.server_address[1], lambda o, c=200: got.update(code=c, data=o))
            if got.get("code") != 200:
                return J(got["data"], got["code"])
            if when == "turn":
                live = runs.running_for(sid)
                after = live.id if live else after if after in runs.RUNS else ("ext:" + sid if sid else "")
            try:
                item = resume.add_message(dict(b, session_id=got["data"]["session"] or sid, cwd=got["data"]["cwd"]), when, b.get("at"), after or None,
                                          title=got["data"].get("title") or str(b.get("message") or "")[:60], login=login)
            except ValueError as e:
                return J({"error": str(e)}, 400)
            auth.audit("message-attente", login=login, session=sid, when=when)
            if when == "turn":
                threading.Thread(target=resume.tick, daemon=True).start()
            return J({"item": item})
        if p == "/api/duel":   # la même question à deux modèles, côte à côte, en lecture seule (2.20)
            msg = str(b.get("message", "")).strip()
            picked = [str(x) for x in (b.get("models") or [])][:2]
            if not msg:
                return J({"error": "message vide"}, 400)
            if len(picked) != 2 or picked[0] == picked[1] or any(x == "auto" or not models.valid(x) for x in picked):
                return J({"error": "choisissez deux modèles différents"}, 400)
            cwd = b.get("cwd") or None
            if cwd and (not os.path.isdir(cwd) or not (allowed_cwd(cwd) or read_only(cwd))):
                return J({"error": "dossier de projet non autorisé"}, 400)
            port = self.server.server_address[1]
            out = []
            for model in picked:
                where = cwd or ephemeral.new_cwd()
                run = runs.start(port, msg, where, None, model, None, None, None, login, False, _skill_dirs(), "default",
                                 account=claudy_ext.account_for(model, msg, None, None), readonly="duel")
                out.append({"run": run.id, "model": run.meta["model"], "asked": model})
            auth.audit("duel", login=login, models=picked, cwd=cwd, chars=len(msg))
            return J({"duel": out})
        if p == "/api/costs":
            quota.set_enabled(bool(b.get("auto_quota")))
            return J({"ok": True, "auto_quota": quota.enabled()})
        if p == "/api/resume":   # « reprendre à la réinitialisation »
            sid = str(b.get("session_id") or "")
            h = sessions.history(sid, 1) if sid else None
            if not h:
                return J({"error": "session introuvable"}, 404)
            cwd = h["session"]["cwd"]
            if read_only(cwd):
                return J({"error": "projet en lecture seule"}, 403)
            agent = b.get("agent") or None
            if agent and agent not in {a["slug"] for a in agents_list()}:
                return J({"error": "agent inconnu"}, 400)
            model, mode = b.get("model") or "auto", b.get("mode") or "default"
            if not models.valid(model) or mode not in runs.MODES:
                return J({"error": "modèle ou mode inconnu"}, 400)
            title = (engine.apply_meta([dict(h["session"])]) or [{}])[0].get("title") or ""
            try:
                item = resume.add(sid, cwd, b.get("message"), model, agent, mode, b.get("at"), title, login)
            except ValueError as e:
                return J({"error": str(e)}, 400)
            auth.audit("resume-queue", login=login, session=sid, at=item["at"])
            return J({"ok": True, "item": item})
        m = re.fullmatch(r"/api/resume/([0-9a-f]{12})", p)
        if m:
            try:
                out = resume.action(m.group(1), str(b.get("action")))
            except KeyError as e:
                return J({"error": str(e).strip("'")}, 404)
            except ValueError as e:
                return J({"error": str(e)}, 400)
            auth.audit("resume-" + str(b.get("action")), login=login, item=m.group(1))
            return J(out)
        if p == "/api/call/ask":   # Mode Appel : question posée pendant que le tour principal travaille (copie rapide, sans outils)
            sid, question = b.get("session_id"), str(b.get("question", "")).strip()[:2000]
            if not sid or not question:
                return J({"error": "session et question requises"}, 400)
            h = sessions.history(sid, 1)
            if not h:
                return J({"error": "session introuvable"}, 404)
            cwd = h["session"]["cwd"]
            if not cwd or not os.path.isdir(cwd):
                return J({"error": "dossier du projet absent sur ce PC"}, 400)
            try:
                acct = claudy_ext.account_for("haiku", question, sid, b.get("account"))
            except ValueError as e:
                return J({"error": str(e)}, 400)
            run = runs.start(self.server.server_address[1], question, cwd, sid, "haiku", None, None, None, login, True, [], "default",
                             account=acct, boost_args=modes.side_args(), side=True)
            run.meta["side"] = True
            auth.audit("call-ask", login=login, session=sid, chars=len(question))
            return J({"run": run.id, "model": run.meta["model"]})
        if p == "/api/modes/probe":   # retester UltraCode sur chaque compte (court essai réel)
            return J(modes.status(refresh=True))
        if p == "/api/upload/replace":
            r = engine.replace_upload(str(b.get("id") or ""), b.get("data"))
            if not r:
                return J({"error": "image introuvable ou format différent"}, 400)
            auth.audit("image-annotee", login=login, upload=r["id"], size=r["size"])
            return J(r)
        if p == "/api/upload":
            r = engine.save_upload(b.get("name"), b.get("data"))
            auth.audit("upload", login=login, ok=bool(r), size=(r or {}).get("size"))
            return J(r or {"error": "fichier vide ou trop gros (15 Mo max)"}, 200 if r else 400)
        m = re.fullmatch(r"/api/runs/(\w+)/agent-stop", p)
        if m:   # 2.31 : arrêter un seul agent, Claude et les autres continuent
            ok = bool(runs.RUNS.get(m.group(1))) and runs.agent_stop(runs.RUNS[m.group(1)], b.get("task"))
            auth.audit("agent-stop", login=login, run=m.group(1), task=str(b.get("task"))[:64], ok=ok)
            return J({"ok": ok})
        if p == "/api/prefs":
            from remote.server import prefs
            try:
                out = prefs.save(b)
            except ValueError as e:
                return J({"error": str(e)}, 400)
            auth.audit("prefs", login=login, **{k: out[k] for k in out if k in b})
            return J(out)
        m = re.fullmatch(r"/api/runs/(\w+)/cancel", p)
        if m:
            ok = runs.cancel(m.group(1)); auth.audit("cancel", login=login, run=m.group(1), ok=ok)
            return J({"ok": ok})
        m = re.fullmatch(r"/api/runs/(\w+)/feedback", p)
        if m:
            run = runs.RUNS.get(m.group(1))
            if not run:
                return J({"error": "run inconnu"}, 404)
            return J({"ok": True, "recorded": engine.feedback(run.meta, b.get("signal"), b.get("note"), run.session_id)})
        if p == "/api/permissions/settings":   # « Tout autoriser sans demander » et règles « Toujours autoriser »
            from remote.server import permrules
            if "auto_admin" in b:   # 2.31 : « Auto admin » : la liste rouge passe sans demander ; l'activer demande le code PIN
                if b.get("auto_admin"):
                    key = f"admin|{login}|{self.ip()}"
                    if auth.rate_limited(key):
                        return J({"error": "trop d'essais, réessayez dans 15 min"}, 429)
                    if not auth.check_pin(str(b.get("pin") or "")):
                        auth.note_failure(key)
                        auth.audit("auto-admin-pin-faux", login=login, ip=self.ip())
                        return J({"error": "code PIN incorrect"}, 403)
                return J(permrules.set_auto_admin(bool(b.get("auto_admin")), login))
            if "auto_all" in b:
                permrules.set_auto_all(bool(b.get("auto_all")), login)
            if b.get("remove"):
                permrules.remove(str(b.get("remove")), login)
            if b.get("clear"):
                permrules.clear(login)
            return J(permrules.public())
        m = re.fullmatch(r"/api/permissions/(\w+)", p)
        if m:
            if "answer" in b or "value" in b:   # question à choix ou secret demandé par un agent
                return J({"ok": agentlink.answer(m.group(1), b.get("value") if "value" in b else b.get("answer"), login)})
            return J({"ok": runs.perm_decide(m.group(1), b.get("decision"), login)})
        m = re.fullmatch(r"/api/session/([\w-]+)/(title|summarize|pin)", p)
        if m:
            sid, act = m.groups()
            if not sessions.find_file(sid):
                return J({"error": "session introuvable"}, 404)
            if act == "title":
                t = redact.redact(str(b.get("title", "")).strip())[:80]
                return J(engine.meta_set(sid, title=t or None, tags=b.get("tags")))
            if act == "pin":
                return J(engine.meta_set(sid, pinned=bool(b.get("pinned", True))))
            return J(engine.summarize(sid) or {"error": "session introuvable"})
        if p == "/api/tasks" and b.get("action") in ("start", "pr"):
            try:
                if b["action"] == "pr":
                    t = next((x for x in taskboard.tasks_list() if x["id"] == b.get("id")), None)
                    return J(taskboard.pr_state((t or {}).get("pr")))
                res = taskboard.task_start(b, self.server.server_address[1], login, allowed_cwd)
            except LookupError as e:
                return J({"error": str(e).strip("'\"")}, 404)
            except ValueError as e:
                return J({"error": str(e)}, 400)
            auth.audit("task-start", login=login, id=b.get("id"))
            return J(res)
        if (p in ("/api/tasks", "/api/routines/preview", "/api/routines/save") or re.fullmatch(r"/api/routines/[\w.-]+/(delete|revert|restore)", p)) \
                and taskboard.handle_post(p, b, login, J):
            return
        if p.startswith("/api/gh/") and ghcli.handle_post(p, b, login, J):
            return
        if p.startswith("/api/pcapp/") and pcapp.handle_post(p, b, login, J):
            return
        if p.startswith("/api/voice/") and voicehub.handle_post(p, b, login, J, self.send_audio):
            return
        if p == "/api/tasks":
            if b.get("action") == "toggle":
                return J(engine.app_task_toggle(b.get("id")))
            return J(engine.task_action(b))
        if p == "/api/memory":
            if "fact" in b:   # API v2 form: {kind, fact}
                r = engine.memory_add(str(b.get("kind", "journal")), str(b.get("fact", "")))
            else:             # app form: {id?, scope, text}
                r = engine.memory_save(b)
            auth.audit("memory-save", login=login, kind=b.get("kind") or b.get("scope"), edit=bool(b.get("id")))
            return J(r if isinstance(r, dict) else {"result": r})
        m = re.fullmatch(r"/api/memory/(\w+)/delete", p)
        if m:
            auth.audit("memory-delete", login=login, id=m.group(1))
            return J(engine.memory_delete(m.group(1)))
        if p == "/api/routines/essai":   # essai à blanc : routine enregistrée (id) ou brouillon (prompt…), en lecture seule
            try:
                if b.get("prompt"):
                    res = scheduler.launch("_brouillon", str(b.get("name") or "brouillon")[:80], str(b["prompt"])[:8000], str(b.get("agent") or "")[:60] or None,
                                           b.get("model") if b.get("model") in ("haiku", "sonnet", "opus") else "haiku", None, 8, None, 600, False, None, True)
                else:
                    res = scheduler.run_now(str(b.get("id") or ""), "", True)
            except SystemExit:
                return J({"error": "routine inconnue"}, 404)
            auth.audit("routine-essai", login=login, id=b.get("id"))
            return J(res, 200 if res.get("ok") else 409)
        m = re.fullmatch(r"/api/routines/([\w.-]+)/run", p)
        if m:
            auth.audit("routine-run", login=login, id=m.group(1))
            return J(engine.routine_run(m.group(1)))
        if p == "/api/pin":
            return self.change_pin(b, login, J)
        if p == "/api/lesson":
            return J({"result": engine.lesson(str(b.get("agent", "")), str(b.get("text", "")))})
        m = re.fullmatch(r"/api/routines/([\w.-]+)/(enable|disable)", p)
        if m:
            # Monsieur's own explicit action from his phone = his OK (economie-tokens §11)
            r = routines_mod.set_enabled(m.group(1), m.group(2) == "enable"); auth.audit("routine-" + m.group(2), login=login, id=m.group(1))
            return J({"result": r})
        if p == "/api/push/subscribe":
            ok = push.subscribe(b.get("subscription"), login); auth.audit("push-subscribe", login=login, ok=ok)
            return J({"ok": ok})
        if p == "/api/push/unsubscribe":
            push.unsubscribe((b.get("subscription") or {}).get("endpoint", "")); return J({"ok": True})
        if p == "/api/push/test":
            return J({"sent": push.notify("ClaudyBot", "Notification de test, Monsieur.", "/#/notifications", kind="test")})
        if claudy_ext.post(self, p, b, login, J):
            return
        J({"error": "inconnu"}, 404)

class Srv(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    request_queue_size = 128   # 5 par défaut : l'app charge ses modules d'un coup, des connexions étaient refusées
    allow_reuse_address = True


def tailscale_ip():
    import subprocess
    try:
        cp = subprocess.run(["tailscale", "ip", "-4"], capture_output=True, text=True, timeout=5,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        ip = cp.stdout.strip().splitlines()[0]
        return ip if ipaddress.ip_address(ip) in auth.TS_NET else None
    except Exception:
        return None

def main():
    c = rcfg()
    if os.name == "nt" and sys.executable.lower().endswith("pythonw.exe") and c.get("bind_tailscale") and "--child" not in sys.argv:
        # the Windows firewall rule exists for python.exe (not pythonw.exe): relaunch as python.exe without any window
        import subprocess
        py = str(pathlib.Path(sys.executable).with_name("python.exe"))
        subprocess.Popen([py, str(pathlib.Path(__file__).resolve()), *sys.argv[1:], "--child"], cwd=str(ROOT),
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         creationflags=subprocess.CREATE_NO_WINDOW | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
        return 0
    port = int(os.environ.get("CBR_PORT") or c.get("port", 8791))
    devicelink.H["port"] = updater.PORT = port
    binds = ["127.0.0.1"]
    if c.get("bind_tailscale", True):
        ip = tailscale_ip()
        if ip:
            binds.append(ip)
    for b in c.get("bind", []):
        if b not in binds:
            a = ipaddress.ip_address(b)
            if a.is_loopback or a in auth.TS_NET:   # never 0.0.0.0, never LAN/Internet
                binds.append(b)
    import secrets as _s
    if "--replace" in sys.argv or os.environ.get("CBR_REPLACE"):
        try:   # ask a previous instance on this port to exit (graceful, our own server only)
            tok = vault.get("REMOTE_QUIT_TOKEN")
            if tok:
                urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}/internal/quit", data=b"{}", method="POST",
                                       headers={"X-CBR-Quit": tok}), timeout=5)
                time.sleep(1.5)
        except Exception:
            pass
    try:
        vault.set_secret("REMOTE_QUIT_TOKEN", _s.token_urlsafe(24))
    except BaseException:
        pass
    try:   # 2.28.1 : anciens coûts recomptés une fois (des totaux de conversation étaient additionnés)
        turncost.repair()
    except Exception as e:
        logs.exc("coûts", e)
    servers = []
    for b in binds:
        try:
            s = Srv((b, port), H); servers.append(s)
            threading.Thread(target=s.serve_forever, daemon=True).start()
        except OSError as e:
            common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": f"remote {b}:{port}", "error": str(e)})
            logs.log("error", f"écoute impossible sur {b}:{port} : {e}")
    if not servers:
        print("aucune interface disponible"); return 1
    threading.Thread(target=scheduler.loop, args=(port,), daemon=True).start()   # routines et point régulier (2.16.0)
    threading.Thread(target=pinsync.loop, daemon=True).start()
    threading.Thread(target=convsync.loop, daemon=True).start()
    threading.Thread(target=ghcli.ensure, daemon=True).start()
    def resume_turn(it):   # même préparation qu'un message envoyé depuis l'application
        if not os.path.isdir(it["cwd"]) or read_only(it["cwd"]):
            raise RuntimeError("dossier du projet absent ou en lecture seule")
        agent = it.get("agent")
        dirs = agenthome.prepare(agent, it["cwd"]) if agent else []
        args = list(agenthome.inline_args(agent) if agent else []) + modes.append_args(suggest=True)

        def done(run):
            last = next((e for e in reversed(run.events) if e["t"] == "done"), {})
            push.notify("Reprise terminée · " + me_name(), (last.get("result") or last.get("error") or "").strip()[:300], f"/#/chat/{run.session_id or ''}", kind="done")
        run = runs.start(port, it["message"], it["cwd"], it["session"], it.get("model") or "auto", None, agent, done, it.get("login"), False,
                         dirs + _skill_dirs(), it.get("mode") or "default", account=claudy_ext.account_for(it.get("model") or "auto", it["message"], it["session"], None),
                         agent_args=args)
        push.notify("Reprise lancée · " + me_name(), it.get("title") or it["message"][:120], f"/#/chat/{it['session']}", kind="done")
        return run.id

    def queued_turn(it):   # un message en attente part par le même chemin qu'un message de l'application
        if it.get("kind") != "message":
            return resume_turn(it)
        sent = dict(it["body"], message=it["message"], session_id=it.get("session"), _queued=it["id"], _tries=it.get("tries") or 0)
        got = {}
        send_chat(sent, it.get("login"), port, lambda o, c=200: got.update(code=c, data=o))
        if got.get("code") == 409:
            raise resume.Busy()
        if got.get("code") != 200:
            raise RuntimeError((got.get("data") or {}).get("error") or "envoi refusé")
        push.notify("Message envoyé · " + me_name(), it["message"][:140], f"/#/chat/{it['session']}" if it.get("session") else "/#/conversations", kind="done")
        return got["data"]["run"]

    def injected_turn(it):   # 2.30 : « Envoyer maintenant » : le message entre dans le tour en cours (même préparation qu'un envoi)
        sent = dict(it.get("body") or {}, message=it["message"], session_id=it["session"], inject=True)
        got = {}
        send_chat(sent, it.get("login"), port, lambda o, c=200: got.update(code=c, data=o))
        return (got.get("data") or {}).get("run") if got.get("code") == 200 and (got.get("data") or {}).get("injected") else None

    def turn_state(rid):
        if rid.startswith("ext:"):   # réponse en cours ailleurs (application Claude, terminal) : on attend le silence
            h = sessions.history(rid[4:], 1)
            return "running" if h and h.get("active") else "done"
        r = runs.RUNS.get(rid)
        return None if r is None else "done" if r.meta.get("queue_seen") else "idle" if runs.idle(r) else "running"

    def blocked(it):
        body = it.get("body") or {}
        model = body.get("model") or it.get("model") or "auto"
        try:
            acct = claudy_ext.account_for(model, it.get("message") or "", it.get("session"), body.get("account"))
        except ValueError:
            acct = None
        return quota.blocked(model, acct.id if acct else None)
    resume.STARTER, resume.BUSY, resume.STATE, resume.BLOCKED = queued_turn, runs.running_for, turn_state, blocked
    resume.INJECT, resume.IDLE, resume.HOLD = injected_turn, runs.idle, updater.between_turns
    def late_tell(x, msg):   # 2.31 : accord donné après coup : dans le tour en cours, sinon dans un nouveau tour de la même conversation
        live = runs.running_for(x["session"])
        if live and runs.inject(live, msg):
            return
        resume.add_message({"session_id": x["session"], "cwd": x.get("cwd"), "agent": x.get("agent"), "model": x.get("model"), "effort": x.get("effort"), "message": msg},
                           "at", (resume._now() + resume.dt.timedelta(seconds=2)).isoformat(), title="Accord donné après coup", login=x.get("login"), note="accord donné après coup")
    late.TELL = late_tell
    resume.NOTIFY = lambda title, text, sid: push.notify(title + " · " + me_name(), text[:200], f"/#/chat/{sid or ''}", kind="done")
    voicehub.background()   # listes de modèles relues une fois par jour, mises à jour des voix installées (2.19.0)
    def _artifacts_watch():   # 2.24 : garder la copie des artefacts tant que leurs fichiers existent encore
        from remote.server import artifacts
        while True:
            try:
                artifacts.scan(force=True)
            except Exception as e:
                logs.exc("artefacts", e)
            time.sleep(300)
    threading.Thread(target=_artifacts_watch, daemon=True).start()
    threading.Thread(target=pcapp.ensure, daemon=True).start()   # raccourcis de l'app PC, une seule fois (2.14.0)   # GitHub CLI installé tout seul s'il manque (2.14.0)   # conversations des agents : mêmes sur tous les PC
    threading.Thread(target=ephemeral.loop, args=(rcfg, lambda: [r.meta.get("cwd") for r in runs.RUNS.values() if not r.done]), daemon=True).start()
    if not rcfg().get("ultracode_probe_off"):
        threading.Timer(90, modes.probe_all_async).start()   # UltraCode : un court essai par compte, au plus une fois par 24 h
    common.save_json(common.state("remote.json"), {"pid": os.getpid(), "heartbeat": common.iso(), "binds": binds, "port": port})
    logs.log("info", f"serveur {VERSION} démarré : {', '.join(f'{b}:{port}' for b in binds)}" + (" (PROXY protocol)" if c.get("proxy_protocol") else ""))
    print(f"ClaudyBot Remote : {', '.join(f'http://{b}:{port}' for b in binds)}", flush=True)
    while True:
        time.sleep(30)
        common.save_json(common.state("remote.json"), {"pid": os.getpid(), "heartbeat": common.iso(), "binds": binds, "port": port,
                                                       "active_runs": sum(1 for r in runs.RUNS.values() if not r.done)})

if __name__ == "__main__":
    sys.exit(main())
