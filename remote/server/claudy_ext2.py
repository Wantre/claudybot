"""Routes ClaudyBot 2.5 : studio d'agents, espace code (git, diff, worktrees, diff par tour, terminal), skills / plugins / MCP
avec audit, « Pendant ton absence », copie croisée entre PC. Montées par claudy_ext.get/post."""
import json, re, sys, threading
from core import common, redact
from remote.server import studio, codespace, extensions, away, replica, auth, logs, agenthome, sessions, claudy_ext3

def _srv(h):
    return sys.modules[type(h).__module__]   # module serveur en cours (jamais réimporté)

def _ro(cwd):
    return bool(cwd) and any(n and n.lower() in cwd.lower() for n in common.never_modify())

def _cwd(h, src, J):
    cwd = h.project_cwd({k: src.get(k) for k in ("project", "cwd") if src.get(k)})
    if not cwd:
        J({"error": "projet inconnu"}, 404)
    return cwd

_rep = {"job": None}

def get(h, p, q, login, J):
    if claudy_ext3.get(h, p, q, login, J):
        return True
    # ---- 2.20 : pages, santé, nouveautés, échanges entre agents, forge
    if p == "/api/pages":
        from remote.server import pages
        return J({"pages": pages.listing()}) or True
    m = re.fullmatch(r"/api/pages/([0-9a-f]{24})", p)
    if m:
        from remote.server import pages
        try:
            return J(pages.get(m.group(1))) or True
        except KeyError as e:
            return J({"error": str(e).strip("'\"")}, 404) or True
    if p == "/api/health/detail":
        from remote.server import health, runs
        srv = _srv(h)
        return J(health.snapshot(srv.me_name(), srv.VERSION, sum(1 for r in runs.RUNS.values() if not r.done))) or True
    if p == "/api/changelog":
        from remote.server import health
        return J(health.changelog(q.get("force") == "1")) or True
    if p == "/api/echanges":
        from remote.server import agentlink
        return J(agentlink.exchanges()) or True
    if p == "/api/forge":
        from remote.server import forge
        return J({"proposals": forge.proposals()}) or True
    # ---- affichage riche : tuiles de carte et images relayées
    if p.startswith(("/api/tiles/", "/api/img", "/api/vt/", "/api/geo/")):
        from remote.server import richui
        if richui.handle_get(h, p, q):
            return True
    # ---- accueil Agents (profil privé)
    if p == "/api/convsync":
        from remote.server import convsync
        return J(convsync.status()) or True
    m = re.fullmatch(r"/api/home/agent/([\w.-]+)/export", p)
    if m:   # fichiers d'un agent : seulement pour un PC appairé (synchro)
        from remote.server import convsync
        if not h.proxied_req:
            return J({"error": "réservé aux PC appairés"}, 403) or True
        d = convsync.agent_export(m.group(1))
        return J(d or {"error": "agent inconnu"}, 200 if d else 404) or True
    if p == "/api/home":
        return J(agenthome.home(sessions.list_sessions(limit=100000))) or True
    m = re.fullmatch(r"/api/home/agent/([a-z0-9-]{2,47})/memory/(\d+)", p)
    if m:
        d = agenthome.agent_detail(m.group(1), sessions.list_sessions(limit=100000))
        r = d and agenthome.memory_read(m.group(1), m.group(2), [c.get("cwd") for c in d["conversations"]])
        return J(r or {"error": "mémoire introuvable"}, 200 if r else 404) or True
    m = re.fullmatch(r"/api/home/agent/([a-z0-9-]{2,47})", p)
    if m:
        d = agenthome.agent_detail(m.group(1), sessions.list_sessions(limit=100000))
        return J(d or {"error": "agent inconnu"}, 200 if d else 404) or True
    # ---- studio
    if p == "/api/studio/agents":
        return J({"agents": studio.list_agents(), "folders": studio.folders(), "models": studio.MODELS, "efforts": studio.EFFORTS,
                  "colors": studio.COLORS, "modes": studio.MODES, "tools": studio.TOOLS}) or True
    if p == "/api/studio/gallery":
        return J({"gallery": studio.gallery()}) or True
    if p == "/api/studio/trash":
        return J({"trash": studio.trash_list()}) or True
    m = re.fullmatch(r"/api/studio/agent/([a-z0-9-]{2,47})/export", p)
    if m:
        d = studio.export(m.group(1))
        if q.get("dl") == "1":   # fichier à enregistrer (téléchargement Android ou navigateur)
            import json as _j
            data = _j.dumps(d, ensure_ascii=False, indent=2).encode("utf-8")
            h.send_response(200); h.send_header("Content-Type", "application/json; charset=utf-8")
            h.send_header("Content-Disposition", f'attachment; filename="{m.group(1)}.claudybot-agent.json"')
            h.send_header("Content-Length", str(len(data))); h.send_header("Cache-Control", "no-store"); h.end_headers(); h.wfile.write(data)
            return True
        return J(d) or True
    m = re.fullmatch(r"/api/studio/agent/([a-z0-9-]{2,47})", p)
    if m:
        a = studio.get(m.group(1))
        return J(a or {"error": "agent inconnu"}, 200 if a else 404) or True
    # ---- code
    if p.startswith("/api/code/"):
        cwd = _cwd(h, q, J)
        if not cwd:
            return True
        if p == "/api/code/info":   # dépôt ou non, sans erreur (écran Code)
            from remote.server import conpty
            return J({"repo": codespace.is_repo(cwd), "read_only": _ro(cwd), "cwd": cwd, "gh": bool(codespace._gh()), "pty": conpty.available()}) or True
        if p == "/api/code/pty/list":
            from remote.server import conpty
            return J({"ptys": conpty.list_sessions(cwd)}) or True
        if p == "/api/code/pty/read":   # attente longue (≤ 20 s) : la sortie arrive dès qu'elle existe
            from remote.server import conpty
            t = conpty.get(q.get("id"))
            if t.cwd != cwd:
                raise PermissionError("ce terminal appartient à un autre projet")
            return J(t.read(int(q.get("since") or 0), min(20.0, float(q.get("wait") or 20)))) or True
        if p == "/api/code/ci":
            return J(codespace.ci_status(cwd)) or True
        if p in ("/api/code/turns", "/api/code/turn") and not codespace.is_repo(cwd):   # dossier d'agent sans git : rien à montrer, sans erreur
            return J({"turns": [], "files": [], "diff": "", "repo": False}) or True
        if not codespace.is_repo(cwd) and p not in ("/api/code/jobs", "/api/code/job"):
            return J({"error": "pas un dépôt git", "repo": False}, 404) or True
        if p == "/api/code/status":
            return J(dict(codespace.status(cwd) or {}, read_only=_ro(cwd), repo=True)) or True
        if p == "/api/code/diff":
            return J(codespace.diff(cwd, q.get("file"), q.get("staged") == "1", q.get("ref"), q.get("ctx", 3))) or True
        if p == "/api/code/log":
            return J({"commits": codespace.log(cwd, q.get("n", 30), q.get("file"))}) or True
        if p == "/api/code/show":
            return J(codespace.show(cwd, q.get("commit"))) or True
        if p == "/api/code/branches":
            return J({"branches": codespace.branches(cwd)}) or True
        if p == "/api/code/compare":
            return J(codespace.compare(cwd, q.get("a"), q.get("b"))) or True
        if p == "/api/code/pr-draft":
            return J(codespace.pr_draft(cwd, q.get("base") or "main")) or True
        if p == "/api/code/backups":
            return J({"backups": codespace.backups(cwd)}) or True
        if p == "/api/code/jobs":
            return J({"jobs": codespace.jobs(cwd)}) or True
        if p == "/api/code/job":
            j = codespace.JOBS.get(q.get("id") or "")
            return J(j.public(int(q.get("since") or 0)) if j else {"error": "commande inconnue"}, 200 if j else 404) or True
        if p == "/api/code/turn":
            return J(_turn(h, q.get("run"), cwd, J)) or True
        if p == "/api/code/turns":
            return J(codespace.turns(cwd, q.get("session") or "")) or True
    if p == "/api/terminal/jobs":
        return J({"jobs": codespace.jobs()}) or True
    # ---- extensions
    if p == "/api/ext/skills":
        return J(extensions.skills_list(q.get("q"), q.get("where"), int(q.get("limit") or 300))) or True
    m = re.fullmatch(r"/api/ext/skills/([a-z0-9][a-z0-9._-]{0,63})", p)
    if m:
        return J(extensions.skill_get(m.group(1))) or True
    if p == "/api/ext/plugins":
        return J(extensions.plugins(q.get("available") == "1", q.get("q"), q.get("market"), int(q.get("offset") or 0), int(q.get("limit") or 60), q.get("fresh") == "1")) or True
    m = re.fullmatch(r"/api/ext/mcp/([a-z0-9][a-z0-9._-]{0,63})/tools", p)
    if m:
        from remote.server import mcpclient
        cwd = h.project_cwd(q) if (q.get("project") or q.get("cwd")) else None
        try:
            return J(mcpclient.tools(m.group(1), cwd)) or True
        except PermissionError as e:
            return J({"ok": False, "auth": True, "error": str(e)}) or True
        except (RuntimeError, TimeoutError, OSError) as e:
            return J({"ok": False, "error": redact.redact(str(e))[:300]}) or True
    if p == "/api/ext/plugins/audit":
        return J(extensions.plugin_audit(q.get("id") or "")) or True
    if p == "/api/ext/mcp":
        cwd = h.project_cwd(q) if (q.get("project") or q.get("cwd")) else None
        return J(extensions.mcp_list(cwd)) or True
    # ---- absence
    if p == "/api/away":
        try:
            titles = {s["id"]: s.get("title") for s in sessions.list_sessions(None, None, 300)}
        except Exception:
            titles = {}
        return J(away.summary(login, q.get("since"), titles)) or True
    # ---- copie entre PC
    if p == "/api/storage/replica":
        srv = _srv(h)
        return J({"peers": list(srv.peers()), "categories": list(replica.CATS), "history": replica.history(), "received": replica.received(),
                  "job": _rep["job"]}) or True
    return False

def _turn(h, rid, cwd, J):
    from remote.server import runs
    snap, after = _snaps(rid)
    if not snap:
        return {"files": [], "diff": "", "note": "pas d'instantané pour ce tour (pas un dépôt git au moment du tour)"}
    return codespace.turn_diff(cwd, snap, after)

def _snaps(rid):
    from remote.server import runs
    r = runs.RUNS.get(rid or "")
    if r:
        return r.meta.get("snap"), r.meta.get("snap_after")
    for x in reversed(common.read_jsonl(common.state("remote-runs.jsonl"))[-5000:]):
        if x.get("run") == rid:
            return x.get("snap"), x.get("snap_after")
    return None, None

def post(h, p, b, login, J):
    if claudy_ext3.post(h, p, b, login, J):
        return True
    try:
        return _post(h, p, b, login, J)
    except PermissionError as e:
        return J({"error": str(e)}, 403) or True
    except LookupError as e:
        if type(e).__name__ == "Gone":
            return J({"error": str(e)}, 404) or True
        return J({"error": str(e).strip("'\"")}, 400) or True
    except (ValueError, FileNotFoundError) as e:
        return J({"error": str(e).strip("'\"")}, 400) or True

def _post(h, p, b, login, J):
    # ---- 2.20 : pages, échanges entre agents, forge
    if p == "/api/pages":
        from remote.server import pages
        auth.audit("page-create", login=login, kind=b.get("kind"), save=bool(b.get("save")))
        return J(pages.create(b.get("content"), b.get("kind"), b.get("title"), b.get("session"), bool(b.get("save")))) or True
    m = re.fullmatch(r"/api/pages/([0-9a-f]{24})/(keep|update|restore|delete|undelete)", p)
    if m:
        from remote.server import pages
        pid, act = m.group(1), m.group(2)
        auth.audit("page-" + act, login=login, page=pid)
        if act == "keep": return J(pages.keep(pid, b.get("title"))) or True
        if act == "update": return J(pages.update(pid, b.get("content"), b.get("why"))) or True
        if act == "restore": return J(pages.restore(pid, b.get("version"))) or True
        return J(pages.delete(pid, act == "undelete")) or True
    if p == "/api/echanges/pause":
        from remote.server import agentlink
        return J(agentlink.set_paused(b.get("paused"), login)) or True
    m = re.fullmatch(r"/api/echanges/([0-9a-f]{16})/stop", p)
    if m:
        from remote.server import agentlink
        return J(agentlink.stop_exchange(m.group(1), login)) or True
    m = re.fullmatch(r"/api/forge/([0-9a-f]{12})/ignore", p)
    if m:
        from remote.server import forge
        auth.audit("forge-ignore", login=login, id=m.group(1))
        return J(forge.ignore(m.group(1))) or True
    if p == "/api/convsync":   # synchroniser maintenant les conversations des agents avec les autres PC
        from remote.server import convsync
        auth.audit("convsync", login=login)
        return J({"report": convsync.pull(b.get("peer") or None)}) or True
    # ---- accueil Agents
    m = re.fullmatch(r"/api/home/agent/([a-z0-9-]{2,47})/skills", p)
    if m:
        auth.audit("agent-skills", login=login, agent=m.group(1))
        agenthome.set_skills(m.group(1), b.get("add") or [], b.get("remove") or [])
        return J(agenthome.agent_detail(m.group(1), sessions.list_sessions(limit=100000))) or True
    if p == "/api/ext/skills/install":
        auth.audit("skill-install", login=login, url=b.get("url"))
        return J(extensions.skill_install_url(b.get("url"), bool(b.get("activate")))) or True
    m = re.fullmatch(r"/api/home/agent/([a-z0-9-]{2,47})/(start|section|link)", p)
    if m:
        slug, act = m.groups()
        if not agenthome.agent_detail(slug, []):
            return J({"error": "agent inconnu"}, 404) or True
        auth.audit("home-" + act, login=login, agent=slug)
        if act == "start":   # dossier de l'agent prêt pour une nouvelle conversation (créé au besoin, dans le stockage ClaudyBot)
            cwd = agenthome.agent_cwd(slug, create=True); agenthome.prepare(slug, str(cwd))
            return J({"cwd": str(cwd), "agent": slug}) or True
        if act == "section":
            a = agenthome.set_section(slug, b.get("section")); return J({"ok": True, "section": a.get("folder")}) or True
        agenthome.link(b.get("session"), slug); return J({"ok": True}) or True
    if p == "/api/home/order":
        return J(agenthome.set_order(b.get("order"))) or True
    if p == "/api/home/hero":
        return J(agenthome.set_hero(b.get("slug"))) or True
    # ---- studio
    if p == "/api/studio/agent":
        a = studio.create(b); auth.audit("studio-create", login=login, agent=a["slug"]); return J(a) or True
    if p == "/api/studio/gallery":
        a = studio.from_gallery(b.get("id"), b.get("name"), b.get("folder")); auth.audit("studio-gallery", login=login, agent=a["slug"]); return J(a) or True
    if p == "/api/studio/import":
        a = studio.import_json(b.get("data"), b.get("folder")); auth.audit("studio-import", login=login, agent=a["slug"]); return J(a) or True
    if p == "/api/studio/folder/move":
        return J(studio.move_folder(b.get("from") or "", b.get("to") or "")) or True
    if p == "/api/studio/trash/restore":
        return J(studio.trash_restore(b.get("id"))) or True
    m = re.fullmatch(r"/api/studio/agent/([a-z0-9-]{2,47})/try", p)
    if m:
        auth.audit("studio-try", login=login, agent=m.group(1)); return J(studio.try_agent(m.group(1), b.get("prompt"))) or True
    m = re.fullmatch(r"/api/studio/agent/([a-z0-9-]{2,47})(?:/(delete|duplicate|restore|evals|eval))?", p)
    if m:
        slug, act = m.group(1), m.group(2)
        auth.audit("studio-" + (act or "update"), login=login, agent=slug)
        if not act: return J(studio.update(slug, b)) or True
        if act == "delete": return J(studio.trash(slug)) or True
        if act == "duplicate": return J(studio.duplicate(slug)) or True
        if act == "restore": return J(studio.restore(slug, b.get("version"))) or True
        if act == "evals": return J(studio.update(slug, {"evals": b.get("evals") or [], "why": "évaluations modifiées"})) or True
        if act == "eval": return J(studio.run_evals(slug)) or True
    # ---- code
    if p.startswith("/api/code/"):
        if p == "/api/code/backup/restore":
            return J(codespace.restore_backup(b.get("id"))) or True
        cwd = _cwd(h, b, J)
        if not cwd:
            return True
        ro = _ro(cwd)
        auth.audit("code" + p[9:].replace("/", "-"), login=login, cwd=cwd)
        if p == "/api/code/run":
            def _done(j, cwd=cwd):
                if (j.ended or 0) - j.started >= 10 and not getattr(j, "stopped", False):   # commande longue : prévenir Monsieur
                    from remote.server import push
                    import urllib.parse as _u
                    push.notify("Commande terminée" if j.rc == 0 else f"Commande en échec (code {j.rc})", f"{j.cmd[:70]} · {round(j.ended - j.started)} s",
                                "/#/code?cwd=" + _u.quote(cwd) + "&tab=term&job=" + j.id, kind="job")
            j = codespace.run(b.get("cmd"), cwd, read_only=ro, on_done=_done); return J({"id": j.id}) or True
        if p == "/api/code/init":
            return J(codespace.init(cwd, ro)) or True
        if p == "/api/code/job/input":
            return J(codespace.job_input(b.get("id"), b.get("text"))) or True
        if p.startswith("/api/code/pty/"):
            from remote.server import conpty
            if p == "/api/code/pty/open":
                t = conpty.open_session(cwd, int(b.get("cols") or 100), int(b.get("rows") or 30), read_only=ro); return J(t.public()) or True
            t = conpty.get(b.get("id"))
            if t.cwd != cwd:
                raise PermissionError("ce terminal appartient à un autre projet")
            if p == "/api/code/pty/write":
                return J({"ok": t.write(str(b.get("data") or "")[:65536])}) or True
            if p == "/api/code/pty/resize":
                t.resize(b.get("cols") or 100, b.get("rows") or 30); return J({"ok": True}) or True
            if p == "/api/code/pty/close":
                return J(conpty.close(t.id)) or True
        if p == "/api/code/job/stop":
            return J(codespace.job_stop(b.get("id"))) or True
        if not codespace.is_repo(cwd):
            return J({"error": "pas un dépôt git"}, 404) or True
        if ro:
            raise PermissionError("projet en lecture seule")
        if p == "/api/code/stage": return J(codespace.stage(cwd, b.get("files") or [], True)) or True
        if p == "/api/code/unstage": return J(codespace.stage(cwd, b.get("files") or [], False)) or True
        if p == "/api/code/commit": return J(codespace.commit(cwd, b.get("message"))) or True
        if p == "/api/code/discard": return J(codespace.discard(cwd, b.get("files") or [])) or True
        if p == "/api/code/worktree": return J(codespace.worktree_add(cwd, b.get("name"), b.get("base"))) or True
        if p == "/api/code/worktree/remove": return J(codespace.worktree_remove(cwd, b.get("path"))) or True
        if p == "/api/code/turn/revert":
            snap, after = _snaps(b.get("run") or "")
            if not snap:
                raise KeyError("pas d'instantané pour ce tour")
            return J(codespace.turn_revert(cwd, snap, b.get("files"), after=after)) or True
        if p == "/api/code/pr":
            if b.get("confirm") is not True:
                raise PermissionError("confirmation de Monsieur requise")
            return J(codespace.pr_create(cwd, b.get("base") or "main", b.get("title"), b.get("body"))) or True
        if p == "/api/code/branch":
            name = b.get("name") or ""
            if not codespace.BRANCH.match(name): raise ValueError("nom de branche invalide")
            rc, out, err = codespace.git(cwd, "switch", *(["-c"] if b.get("create") else []), name)
            if rc: raise ValueError(err[:200])
            codespace._log("branch", cwd, branch=name, create=bool(b.get("create")))
            return J(codespace.status(cwd)) or True
    # ---- extensions
    m = re.fullmatch(r"/api/ext/skills/([a-z0-9][a-z0-9._-]{0,63})/(activate|deactivate|quarantine|save)", p)
    if m:
        n, act = m.groups(); auth.audit("skill-" + act, login=login, skill=n)
        if act == "activate": return J(extensions.skill_toggle(n, True)) or True
        if act == "deactivate": return J(extensions.skill_toggle(n, False)) or True
        if act == "quarantine": return J(extensions.quarantine(n)) or True
        return J(extensions.skill_save(n, b.get("text") or "")) or True
    if p == "/api/ext/skills":
        auth.audit("skill-new", login=login, skill=b.get("name")); return J(extensions.skill_save(b.get("name"), b.get("text") or "", create=True)) or True
    if p == "/api/ext/skills/dry-run":
        return J(extensions.dry_run(b.get("text") or "")) or True
    m = re.fullmatch(r"/api/ext/quarantine/([\w.-]+)/restore", p)
    if m:
        return J(extensions.quarantine_restore(m.group(1))) or True
    m = re.fullmatch(r"/api/ext/plugins/(install|uninstall|enable|disable|update)", p)
    if m:
        auth.audit("plugin-" + m.group(1), login=login, plugin=b.get("id"))
        return J(extensions.plugin_action(m.group(1), b.get("id"), bool(b.get("confirm_risk")), b.get("scope") or "user")) or True
    m = re.fullmatch(r"/api/ext/marketplaces/(add|remove|update)", p)
    if m:
        auth.audit("marketplace-" + m.group(1), login=login)
        return J(extensions.marketplace(m.group(1), b.get("source"), b.get("name"))) or True
    if p == "/api/ext/mcp":
        auth.audit("mcp-add", login=login, name=b.get("name"))
        return J(extensions.mcp_add(b.get("name"), b.get("type") or "stdio", b.get("command"), b.get("args"), b.get("url"),
                                    b.get("scope") or "user", b.get("env"), b.get("headers"), bool(b.get("confirm_risk")))) or True
    m = re.fullmatch(r"/api/ext/mcp/([a-z0-9][a-z0-9._-]{0,63})/call", p)
    if m:
        from remote.server import mcpclient
        if codespace.RED.search(json.dumps(b.get("arguments") or {}, ensure_ascii=False)):
            raise PermissionError("arguments refusés (liste rouge)")
        auth.audit("mcp-call", login=login, name=m.group(1), tool=b.get("tool"))
        try:
            return J(mcpclient.call(m.group(1), b.get("tool"), b.get("arguments") or {})) or True
        except (RuntimeError, TimeoutError, OSError) as e:
            return J({"ok": False, "error": redact.redact(str(e))[:300]}) or True
    if p == "/api/ext/mcp/oauth/start":
        from remote.server import mcpclient
        auth.audit("mcp-oauth-start", login=login, name=b.get("name"))
        base = (b.get("base") or "").rstrip("/")
        if not re.match(r"^https?://[\w.:-]+$", base):
            raise ValueError("adresse de retour invalide")
        try:
            return J(mcpclient.oauth_start(b.get("name"), b.get("url"), base + "/api/ext/mcp/oauth/callback", b.get("scope") or "user")) or True
        except (RuntimeError, OSError) as e:
            return J({"ok": False, "error": redact.redact(str(e))[:300]}) or True
    m = re.fullmatch(r"/api/ext/mcp/([a-z0-9][a-z0-9._-]{0,63})/(remove|test)", p)
    if m:
        auth.audit("mcp-" + m.group(2), login=login, name=m.group(1))
        return J(extensions.mcp_remove(m.group(1), b.get("scope") or "user") if m.group(2) == "remove" else extensions.mcp_test(m.group(1))) or True
    # ---- absence
    if p == "/api/away/digest":
        try:
            titles = {s["id"]: s.get("title") for s in sessions.list_sessions(None, None, 300)}
        except Exception:
            titles = {}
        return J(away.tell(login, b.get("since"), titles)) or True
    if p == "/api/away/seen":
        return J({"seen": away.mark_seen(login)}) or True
    # ---- copie entre PC
    if p.startswith("/api/storage/replica/") and p.rsplit("/", 1)[-1] in ("need", "put", "commit"):
        if not auth.proxy_ok(h.ip(), h.headers):
            return J({"error": "réservé aux PC pairs"}, 403) or True
        act = p.rsplit("/", 1)[-1]
        if act == "need": return J(replica.need(b.get("source"), b.get("category"), b.get("manifest") or {})) or True
        if act == "put": return J(replica.put(b.get("source"), b.get("category"), b.get("files") or [], b.get("batch"))) or True
        return J(replica.commit(b.get("source"), b.get("category"), b.get("batch"), b.get("stats") or {})) or True
    if p == "/api/storage/replica":
        srv = _srv(h); peer = b.get("peer"); cats = b.get("categories") or None
        if b.get("dry"):
            return J(replica.send(srv, peer, cats, dry=True)) or True
        if _rep["job"] and not _rep["job"].get("done"):
            return J({"error": "une copie est déjà en cours"}, 409) or True
        job = _rep["job"] = {"peer": peer, "started": common.iso(), "done": False, "progress": {}}
        def go():
            try:
                job["report"] = replica.send(srv, peer, cats, progress=lambda c, n, t: job["progress"].__setitem__(c, [n, t]))
            except Exception as e:
                job["error"] = str(e)[:300]; logs.log("error", f"copie vers {peer} : {type(e).__name__}")
            job["done"] = True; job["ended"] = common.iso()
        threading.Thread(target=go, daemon=True, name="claudy-replica").start()
        auth.audit("replica-send", login=login, peer=peer)
        return J({"ok": True, "job": job}) or True
    return False
