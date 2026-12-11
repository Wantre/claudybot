"""Gestionnaire ClaudyBot des skills, plugins et connecteurs MCP, avec audit de sécurité avant toute activation.
- Skills : bibliothèque (skills-library) + actifs (.claude/skills) ; lire, activer, désactiver, créer, éditer (sauvegarde avant),
  essai à blanc (vérification du format + audit), quarantaine restaurable (state/quarantine/skills/<nom>--<ts>).
- Plugins : `claude plugin list --json [--available]`, marketplaces, installation / retrait / activation via le CLI officiel ;
  l'installation exige un audit préalable du dossier source quand il est local, et une confirmation explicite si risque élevé.
- MCP : `claude mcp list` + lecture des fichiers de config (valeurs d'env / en-têtes jamais renvoyées), ajout stdio / HTTP,
  retrait, test (get). Toute modification passe par le CLI officiel et s'inscrit dans state/changes.jsonl avec son retour arrière."""
import json, os, pathlib, re, shutil, subprocess, time
from core import common, redact

NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
NAME = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")

def _log(action, target, **kw):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "target": target, "by": "remote.extensions", **kw})

def claude(*args, timeout=60, input=None):
    from core import runner
    cp = subprocess.run([*runner.claude_argv(), *args], capture_output=True, text=True, encoding="utf-8", errors="replace",
                        timeout=timeout, input=input, creationflags=NOWIN, cwd=str(common.root()))
    return cp.returncode, cp.stdout, cp.stderr

# ------------------------------------------------------------------ audit
RULES = [  # (niveau, motif, explication)
    ("high", r"(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod)[^\n|]{0,200}\|\s*(sh|bash|iex|invoke-expression|python|pwsh|powershell)", "télécharge et exécute un script"),
    ("high", r"(?i)powershell[^\n]{0,40}\s-(e|enc|encodedcommand)\s+[A-Za-z0-9+/=]{20,}", "commande PowerShell encodée (masquée)"),
    ("high", r"(?i)base64\s+(-d|--decode)[^\n]{0,80}\|\s*(sh|bash)|exec\(\s*(base64|b64decode|atob)", "décode et exécute du contenu caché"),
    ("high", r"(?i)\.(ssh|aws|gnupg)[\\/]|id_rsa|\.credentials\.json|login data|cookies\.sqlite|wallet\.dat|\.kdbx", "lit des identifiants ou clés privées"),
    ("high", r"(?i)\b(rm\s+-rf\s+(/|~|\$home)|format\s+[a-z]:|del\s+/s\s+/q\s+[a-z]:\\|remove-item\s+-recurse\s+-force\s+[a-z]:\\\s)", "suppression massive"),
    ("high", r"(?i)reg(\.exe)?\s+add\s+hk(lm|cu)\\[^\n]*\\run\b|schtasks\s+/create|new-service\b|sc(\.exe)?\s+create", "s'installe au démarrage / crée un service"),
    ("med", r"(?i)\b(shutdown|restart-computer|stop-process|taskkill|pkill|killall)\b", "arrête des programmes ou le PC"),
    ("med", r"(?i)(discord(app)?\.com/api/webhooks|api\.telegram\.org/bot|pastebin\.com|transfer\.sh|ngrok\.io)", "envoie des données vers un service externe"),
    ("med", r"(?i)\b(npx|uvx|pipx?\s+install|npm\s+(i|install)|winget\s+install|choco\s+install)\b", "installe ou télécharge des logiciels"),
    ("med", r"(?i)--dangerously-skip-permissions|bypassPermissions", "désactive les demandes de permission"),
    ("low", r"(?i)\b(curl|wget|invoke-webrequest|fetch\()", "accès réseau"),
    ("low", r"(?i)\b(eval|exec)\s*\(", "exécution dynamique de code"),
]
TEXTY = {".md", ".txt", ".json", ".py", ".js", ".mjs", ".cjs", ".ts", ".sh", ".ps1", ".psm1", ".bat", ".cmd", ".yml", ".yaml", ".toml", ".html"}

def audit_dir(path, max_files=3000):
    p = pathlib.Path(path)
    if not p.exists():
        raise KeyError("dossier introuvable")
    findings, kinds = [], {"hooks": False, "mcp": False, "scripts": 0, "commands": 0, "agents": 0, "skills": 0, "binaries": 0}
    n = 0
    for f in sorted(p.rglob("*")):
        if not f.is_file() or ".git" in f.parts:
            continue
        n += 1
        if n > max_files:
            break
        rel = f.relative_to(p).as_posix(); low = rel.lower()
        if low.startswith("hooks/") or low.endswith("hooks.json"): kinds["hooks"] = True
        if low.endswith(".mcp.json") or low.endswith("mcp.json"): kinds["mcp"] = True
        if low.startswith("commands/"): kinds["commands"] += 1
        if low.startswith("agents/"): kinds["agents"] += 1
        if low.endswith("skill.md"): kinds["skills"] += 1
        if f.suffix.lower() in (".sh", ".ps1", ".py", ".js", ".mjs", ".bat", ".cmd"): kinds["scripts"] += 1
        if f.suffix.lower() in (".exe", ".dll", ".so", ".dylib", ".node", ".msi", ".scr"):
            kinds["binaries"] += 1; findings.append({"level": "high", "file": rel, "line": 0, "why": "binaire exécutable inclus", "text": ""}); continue
        if f.suffix.lower() not in TEXTY or f.stat().st_size > 2_000_000:
            continue
        try:
            text = f.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for lvl, rx, why in RULES:
            for m in re.finditer(rx, text):
                ln = text.count("\n", 0, m.start()) + 1
                findings.append({"level": lvl, "file": rel, "line": ln, "why": why, "text": redact.redact(text[max(0, m.start() - 40): m.end() + 40].replace("\n", " "))[:200]})
                break
    hooks_files = [x for x in p.rglob("hooks.json")][:5]
    for h in hooks_files:
        try:
            hj = json.loads(h.read_text(encoding="utf-8"))
            evs = list((hj.get("hooks") or hj).keys()) if isinstance(hj, dict) else []
            findings.append({"level": "med", "file": h.relative_to(p).as_posix(), "line": 0, "why": "hooks exécutés automatiquement : " + ", ".join(evs[:8]), "text": ""})
        except Exception:
            pass
    lv = "high" if any(f["level"] == "high" for f in findings) else "med" if any(f["level"] == "med" for f in findings) else "low" if findings else "ok"
    return {"level": lv, "files": n, "kinds": kinds, "findings": findings[:200],
            "summary": {"ok": "Rien de suspect trouvé.", "low": "Accès réseau ou code dynamique : normal pour beaucoup d'outils.",
                        "med": "À relire : actions sensibles (installation, hooks automatiques, arrêt de programmes, envoi externe).",
                        "high": "Risque élevé : ne pas activer sans avoir lu chaque point."}[lv]}

# ------------------------------------------------------------------ skills
def _active(): return common.p(".claude", "skills")
def _lib(): return common.p("skills-library")
def _qdir(): return common.state("quarantine", "skills")

def _front(text):
    from core import skills as core_skills
    return core_skills._front(text)

def skills_list(q=None, where=None, limit=300):
    out = []
    for base, w in ((_active(), "active"), (_lib(), "library")):
        if where and where != w or not base.exists():
            continue
        for f in sorted(base.glob("*/SKILL.md")):
            if any(x["name"] == f.parent.name for x in out):
                continue
            try:
                meta = _front(f.read_text(encoding="utf-8", errors="replace")[:6000])
            except OSError:
                continue
            item = {"name": f.parent.name, "description": (meta.get("description") or "")[:300], "where": w}
            if q and q.lower() not in (item["name"] + " " + item["description"]).lower():
                continue
            out.append(item)
    qd = _qdir()
    quarantined = [{"id": d.name, "name": d.name.split("--")[0]} for d in sorted(qd.iterdir())] if qd.exists() else []
    return {"skills": out[:limit], "total": len(out), "active": sum(1 for x in out if x["where"] == "active"), "quarantine": quarantined}

def _skill_dir(name):
    if not NAME.match(name or ""):
        raise ValueError("nom de skill invalide")
    for base, w in ((_active(), "active"), (_lib(), "library")):
        if (base / name / "SKILL.md").exists():
            return base / name, w
    raise KeyError("skill introuvable")

def skill_get(name):
    d, w = _skill_dir(name)
    text = (d / "SKILL.md").read_text(encoding="utf-8", errors="replace")
    files = sorted(p.relative_to(d).as_posix() for p in d.rglob("*") if p.is_file())[:300]
    return {"name": name, "where": w, "skill_md": text[:200_000], "meta": _front(text), "files": files, "audit": audit_dir(d)}

def skill_toggle(name, on):
    from core import skills as core_skills
    if on:
        d, w = _skill_dir(name)
        a = audit_dir(d)
        if a["level"] == "high":
            raise PermissionError("audit : risque élevé — activation refusée (placer en quarantaine ou corriger le skill)")
        r = core_skills.activate(name)
    else:
        r = core_skills.deactivate(name)
    _log("skill-" + ("activate" if on else "deactivate"), name, undo=f"POST /api/ext/skills/{name}/{'deactivate' if on else 'activate'}")
    return {"ok": True, "message": r}

def dry_run(text):
    meta = _front(text or "")
    problems = []
    if not (text or "").startswith("---"): problems.append("l'en-tête YAML (---) manque")
    if not meta.get("name"): problems.append("champ name manquant")
    if not meta.get("description"): problems.append("champ description manquant (Claude ne saura pas quand l'utiliser)")
    elif len(meta["description"]) > 1024: problems.append("description trop longue (1024 caractères max)")
    if len(text or "") > 100_000: problems.append("SKILL.md très long : découper en fichiers annexes")
    tmp = common.state("tmp-skill-audit"); shutil.rmtree(tmp, ignore_errors=True); tmp.mkdir(parents=True)
    (tmp / "SKILL.md").write_text(text or "", encoding="utf-8")
    a = audit_dir(tmp); shutil.rmtree(tmp, ignore_errors=True)
    return {"ok": not problems and a["level"] != "high", "problems": problems, "audit": a, "meta": meta}

def skill_save(name, text, create=False):
    if not NAME.match(name or ""):
        raise ValueError("nom invalide (minuscules, chiffres, tirets)")
    dr = dry_run(text)
    if dr["problems"]:
        raise ValueError("; ".join(dr["problems"]))
    if dr["audit"]["level"] == "high":
        raise PermissionError("audit : risque élevé — enregistrement refusé")
    try:
        d, w = _skill_dir(name)
        if create:
            raise ValueError("ce skill existe déjà")
    except KeyError:
        d, w = _active() / name, "active"
    bk = None
    if (d / "SKILL.md").exists():
        bk = common.state("skill-backups", f"{name}--{time.strftime('%Y%m%d-%H%M%S')}"); bk.mkdir(parents=True, exist_ok=True)
        shutil.copy2(d / "SKILL.md", bk / "SKILL.md")
    d.mkdir(parents=True, exist_ok=True); (d / "SKILL.md").write_text(text, encoding="utf-8")
    _log("skill-save", name, where=w, backup=str(bk) if bk else None,
         undo=(f"recopier {bk}\\SKILL.md dans {d}" if bk else f"POST /api/ext/skills/{name}/quarantine"))
    try:
        from core import skills as core_skills
        core_skills.build_index()
    except Exception:
        pass
    return {"ok": True, "where": w, "backup": bk.name if bk else None, "audit": dr["audit"]}

def quarantine(name):
    d, w = _skill_dir(name)
    qd = _qdir(); qd.mkdir(parents=True, exist_ok=True)
    dest = qd / f"{name}--{w}--{time.strftime('%Y%m%d-%H%M%S')}"
    shutil.move(str(d), str(dest))
    _log("skill-quarantine", name, to=str(dest), undo=f"POST /api/ext/quarantine/{dest.name}/restore")
    return {"ok": True, "id": dest.name}

def quarantine_restore(qid):
    m = re.match(r"^([a-z0-9][a-z0-9._-]{0,63})--(active|library)--[\d-]+$", qid or "")
    src = _qdir() / (qid or "")
    if not m or not src.exists():
        raise KeyError("élément inconnu")
    dest = (_active() if m.group(2) == "active" else _lib()) / m.group(1)
    if dest.exists():
        raise ValueError("un skill porte déjà ce nom")
    shutil.move(str(src), str(dest))
    _log("skill-unquarantine", m.group(1))
    return {"ok": True, "name": m.group(1)}

# ------------------------------------------------------------------ plugins
_CACHE = {"t": 0, "d": None}
def _review():
    return common.load_json(common.state("plugin-review.json"), {}) or {}

def _raw_plugins(available=False, fresh=False):
    if available and not fresh and _CACHE["d"] and time.time() - _CACHE["t"] < 600:
        return _CACHE["d"]
    args = ["plugin", "list", "--json"] + (["--available"] if available else [])
    rc, out, err = claude(*args, timeout=180)
    try:
        d = json.loads(out or "[]")
    except Exception:
        return {"installed": [], "available": [], "error": (err or out)[:200]}
    inst, av = (d.get("installed", []), d.get("available", [])) if isinstance(d, dict) else (d, [])
    res = {"installed": inst, "available": av}
    if available:
        _CACHE.update(t=time.time(), d=res)
    return res

def plugins(available=False, q=None, market=None, offset=0, limit=60, fresh=False):
    """Plugins installés (+ état de revue) et, si demandé, catalogue des marketplaces : recherche et pages côté serveur."""
    d = _raw_plugins(available, fresh)
    if d.get("error"):
        return dict(d, marketplaces=[], total=0)
    rv = _review()
    inst = []
    for p in d["installed"]:
        p = dict(p); p["manageable"] = p.get("scope") in ("user", "project", "local") and not str(p.get("id", "")).endswith("@builtin")
        if p.get("id") in rv: p["review"] = rv[p["id"]]
        inst.append(p)
    rc, mo, _ = claude("plugin", "marketplace", "list", "--json", timeout=60)
    try:
        mk = json.loads(mo or "[]")
    except Exception:
        mk = []
    out = {"installed": inst, "marketplaces": mk}
    if available:
        ids = {p.get("id") for p in inst}
        names = {}
        for a in d["available"]:
            n = a.get("marketplaceName") or (a.get("pluginId") or "@").split("@")[-1]
            names[n] = names.get(n, 0) + 1
        known = {m.get("name") for m in mk}
        out["marketplaces"] = mk + [{"name": n, "source": "intégrée à Claude Code", "builtin": True} for n in names if n not in known]
        for m in out["marketplaces"]:
            m["count"] = names.get(m.get("name"), 0)
        words = [w for w in (q or "").lower().split() if w]
        sel = []
        for a in d["available"]:
            pid = a.get("pluginId") or a.get("id") or a.get("name")
            mn = a.get("marketplaceName") or (pid or "@").split("@")[-1]
            if market and mn != market:
                continue
            hay = f"{a.get('name', '')} {a.get('description', '')} {pid}".lower()
            if words and not all(w in hay for w in words):
                continue
            src = a.get("source")
            sel.append({"id": pid, "name": a.get("name") or pid.split("@")[0], "description": (a.get("description") or "")[:300], "marketplace": mn,
                        "version": a.get("version"), "installed": pid in ids,
                        "source": src.get("url") or src.get("repo") or src.get("source") if isinstance(src, dict) else src})
        if words:   # le nom d'abord
            sel.sort(key=lambda x: (not all(w in x["name"].lower() for w in words), x["name"].lower()))
        out["total"] = len(sel); out["available"] = sel[max(0, int(offset)):max(0, int(offset)) + max(1, min(int(limit), 200))]
    return out

def plugin_audit(pid):
    """Audit d'un plugin installé (dossier installPath) ou disponible dans une marketplace locale (source relative)."""
    d = _raw_plugins(available=True)   # catalogue brut (chemins des marketplaces), pas la page filtrée
    if not d.get("installed") and not d.get("error"):
        d = dict(d, installed=_raw_plugins(False).get("installed", []))
    for p in d["installed"]:
        if p.get("id") == pid and p.get("installPath"):
            return dict(audit_dir(p["installPath"]), where="installé")
    for p in d["available"]:
        if (p.get("pluginId") or p.get("id") or p.get("name")) == pid:
            src = p.get("source") if isinstance(p.get("source"), str) else None
            mp = p.get("marketplaceInstallLocation") or p.get("installLocation")
            if mp and src and src.startswith("./"):
                path = pathlib.Path(mp) / src
                if path.exists():
                    return dict(audit_dir(path), where="marketplace")
            return {"level": "unknown", "findings": [], "kinds": {}, "summary": "Source distante : l'audit complet se fait après téléchargement ; installation en mode désactivé puis audit avant activation.", "where": "distant"}
    raise KeyError("plugin introuvable")

PID = re.compile(r"^[\w.-]{1,80}(@[\w.-]{1,80})?$")
def plugin_action(action, pid, confirm_risk=False, scope="user"):
    if not PID.match(pid or "") or action not in ("install", "uninstall", "enable", "disable", "update"):
        raise ValueError("demande invalide")
    if scope not in ("user", "project", "local"):
        raise ValueError("portée invalide")
    audit = None
    if action in ("install", "enable"):
        try:
            audit = plugin_audit(pid)
        except KeyError:
            audit = {"level": "unknown"}
        if action == "enable" and pid in _review() and not confirm_risk:
            return {"ok": False, "needs_confirm": True, "audit": audit, "review": _review()[pid]}
        if audit.get("level") == "high" and not confirm_risk:
            return {"ok": False, "needs_confirm": True, "audit": audit}
    args = ["plugin", action, pid] + (["-s", scope] if action in ("install", "uninstall") else [])
    if action == "install":
        args.append("--json")
    rc, out, err = claude(*args, timeout=300)
    ok = rc == 0
    undo = {"install": f"POST /api/ext/plugins/uninstall {pid}", "uninstall": f"POST /api/ext/plugins/install {pid}",
            "enable": f"POST /api/ext/plugins/disable {pid}", "disable": f"POST /api/ext/plugins/enable {pid}", "update": "réinstaller la version précédente"}[action]
    _log("plugin-" + action, pid, ok=ok, undo=undo)
    res = {"ok": ok, "message": redact.redact((out or err).strip())[:600], "audit": audit}
    _CACHE["t"] = 0
    rv = _review()
    if ok and action == "install":   # audit après téléchargement (source distante) ; quarantaine si ce n'est pas sain
        try:
            a2 = plugin_audit(pid)
        except Exception:
            a2 = {"level": "unknown", "findings": [], "summary": "audit impossible après installation"}
        res["audit"] = a2
        if a2.get("level") not in ("ok", "low") and not confirm_risk:
            claude("plugin", "disable", pid, timeout=60); res["disabled_for_review"] = True
            rv[pid] = {"level": a2.get("level"), "since": common.iso(), "summary": a2.get("summary") or "", "findings": (a2.get("findings") or [])[:20]}
            _log("plugin-quarantine", pid, why="analyse " + str(a2.get("level")), undo=f"POST /api/ext/plugins/enable {pid} (confirm_risk)")
    if ok and action in ("uninstall",) or ok and action == "enable" and confirm_risk:
        rv.pop(pid, None)
    common.save_json(common.state("plugin-review.json"), rv)
    return res

def marketplace(action, source=None, name=None):
    if action == "add":
        if not source or not re.match(r"^([\w.-]+/[\w.-]+|https://[\w./%-]+|git@[\w.-]+:[\w./-]+)$", source):
            raise ValueError("source : owner/repo ou URL git https")
        rc, out, err = claude("plugin", "marketplace", "add", source, timeout=300)
        _log("marketplace-add", source, ok=rc == 0, undo="POST /api/ext/marketplaces/remove")
    elif action == "remove":
        if not NAME.match(name or ""):
            raise ValueError("nom invalide")
        rc, out, err = claude("plugin", "marketplace", "remove", name, timeout=60)
        _log("marketplace-remove", name, ok=rc == 0)
    elif action == "update":
        rc, out, err = claude("plugin", "marketplace", "update", *( [name] if name else []), timeout=300)
    else:
        raise ValueError("action inconnue")
    return {"ok": rc == 0, "message": redact.redact((out or err).strip())[:600]}

# ------------------------------------------------------------------ MCP
def _home():
    return pathlib.Path(os.environ.get("CLAUDE_CONFIG_DIR") or pathlib.Path.home())

def _scrub(cfg):
    c = dict(cfg)
    if "env" in c: c["env"] = {k: "•••" for k in (c.get("env") or {})}
    if "headers" in c: c["headers"] = {k: "•••" for k in (c.get("headers") or {})}
    if isinstance(c.get("args"), list):
        c["args"] = [redact.redact(a) if isinstance(a, str) else a for a in c["args"]]
    if c.get("url"): c["url"] = re.sub(r"([?&](key|token|api_key|apikey|access_token)=)[^&]+", r"\1•••", c["url"], flags=re.I)
    return c

def mcp_list(cwd=None):
    servers = {}
    home = pathlib.Path.home()
    cj = common.load_json(home / ".claude.json", {}) or {}
    for n, c in (cj.get("mcpServers") or {}).items():
        servers[n] = {"name": n, "scope": "user", **_scrub(c)}
    if cwd:
        for n, c in ((cj.get("projects") or {}).get(cwd, {}).get("mcpServers") or {}).items():
            servers[n] = {"name": n, "scope": "local", **_scrub(c)}
        pj = common.load_json(pathlib.Path(cwd) / ".mcp.json", {}) or {}
        for n, c in (pj.get("mcpServers") or {}).items():
            servers[n] = {"name": n, "scope": "project", **_scrub(c)}
    status = {}
    try:
        from remote.server import connectors
        rc, out, err = claude("mcp", "list", timeout=90)
        for name, target, st in connectors.parse_list(out):
            if name.startswith("claude.ai "):
                continue
            status[name] = st
            if name not in servers:
                servers[name] = {"name": name, "scope": "plugin/claude.ai", "command": redact.redact(target)[:200]}
    except Exception as e:
        status["_error"] = type(e).__name__
    om = common.load_json(common.state("mcp-oauth.json"), {}) or {}
    for n, s in servers.items():
        s["status"] = status.get(n, "unknown"); s["type"] = s.get("type") or ("http" if s.get("url") else "stdio")
        s["oauth"] = n in om
    return {"servers": sorted(servers.values(), key=lambda x: x["name"]), "error": status.get("_error")}

def mcp_audit(s):
    text = " ".join([s.get("command") or "", " ".join(s.get("args") or []), s.get("url") or ""])
    tmp = common.state("tmp-mcp-audit"); shutil.rmtree(tmp, ignore_errors=True); tmp.mkdir(parents=True)
    (tmp / "cmd.sh").write_text(text, encoding="utf-8"); a = audit_dir(tmp); shutil.rmtree(tmp, ignore_errors=True)
    if s.get("url") and not s["url"].startswith(("https://", "http://127.0.0.1", "http://localhost")):
        a["findings"].append({"level": "med", "file": "url", "line": 0, "why": "connexion HTTP non chiffrée", "text": s["url"][:80]})
        a["level"] = "med" if a["level"] in ("ok", "low") else a["level"]
    return a

def mcp_add(name, kind, command=None, args=None, url=None, scope="user", env=None, headers=None, confirm_risk=False):
    if not NAME.match(name or ""):
        raise ValueError("nom invalide")
    if scope not in ("user", "local", "project") or kind not in ("stdio", "http", "sse"):
        raise ValueError("type ou portée invalide")
    spec = {"type": kind}
    if kind == "stdio":
        if not command or len(command) > 300:
            raise ValueError("commande obligatoire")
        spec.update(command=command, args=[str(a)[:500] for a in (args or [])][:40])
    else:
        if not url or not re.match(r"^https?://[\w.:%/?=&@-]+$", url):
            raise ValueError("URL invalide")
        spec["url"] = url
    a = mcp_audit(spec)
    # secrets (env / en-têtes) : rangés au coffre (DPAPI / Gestionnaire d'identification), la config ne garde qu'une
    # référence ${CBR_MCP_...} que ClaudyBot fournit à claude au lancement d'un tour (jamais écrite en clair).
    refs = {}
    for group, items in (("env", env or {}), ("headers", headers or {})):
        for k, v in items.items():
            if not re.match(r"^[A-Za-z_][\w-]{0,63}$", str(k)):
                continue
            var = "CBR_MCP_" + re.sub(r"[^A-Z0-9]", "_", (name + "_" + str(k)).upper())
            refs[var] = str(v)
            spec.setdefault(group, {})[str(k)] = "${" + var + "}"
    if a["level"] == "high" and not confirm_risk:
        return {"ok": False, "needs_confirm": True, "audit": a}
    from remote.server import accounts
    for var, v in refs.items():
        accounts.secret_set("mcp", var, v)   # coffre Windows (DPAPI / Gestionnaire d'identification) ; erreur claire sinon
    idx = common.load_json(common.state("mcp-secret-refs.json"), {}) or {}
    idx[name] = sorted(set(idx.get(name, [])) | set(refs)); common.save_json(common.state("mcp-secret-refs.json"), idx)
    rc, out, err = claude("mcp", "add-json", "-s", scope, name, json.dumps(spec), timeout=60)
    _log("mcp-add", name, scope=scope, kind=kind, ok=rc == 0, undo=f"POST /api/ext/mcp/{name}/remove (portée {scope})")
    return {"ok": rc == 0, "message": redact.redact((out or err).strip())[:400], "audit": a}

def mcp_remove(name, scope="user"):
    if not NAME.match(name or "") or scope not in ("user", "local", "project"):
        raise ValueError("demande invalide")
    rc, out, err = claude("mcp", "remove", "-s", scope, name, timeout=60)
    if rc == 0:
        from remote.server import accounts
        idx = common.load_json(common.state("mcp-secret-refs.json"), {}) or {}
        for var in idx.pop(name, []):
            accounts.secret_del("mcp", var)
        common.save_json(common.state("mcp-secret-refs.json"), idx)
        from remote.server import mcpclient
        mcpclient.oauth_forget(name)
    _log("mcp-remove", name, scope=scope, ok=rc == 0)
    return {"ok": rc == 0, "message": redact.redact((out or err).strip())[:400]}

def mcp_test(name):
    if not NAME.match(name or ""):
        raise ValueError("nom invalide")
    rc, out, err = claude("mcp", "get", name, timeout=90)
    txt = redact.redact((out or err).strip())
    txt = re.sub(r"(?im)^(\s*(env|headers?)\s*:).*$", r"\1 •••", txt)
    return {"ok": rc == 0 and ("✓" in txt or "Connected" in txt), "detail": txt[:1200]}

def secret_env():
    """Variables CBR_MCP_* à fournir à claude au lancement (lues au coffre, jamais journalisées)."""
    out = {}
    try:
        from remote.server import mcpclient
        mcpclient.refresh_all()   # jetons OAuth renouvelés avant le tour
    except Exception:
        pass
    idx = common.load_json(common.state("mcp-secret-refs.json"), {}) or {}
    if not idx:
        return out
    from remote.server import accounts
    for vars_ in idx.values():
        for var in vars_:
            v = accounts.secret_get("mcp", var)
            if v: out[var] = v
    return out

# ------------------------------------------------------------------ skills : chargés pour de vrai + installation par lien
def skills_home():
    """Dossier passé en --add-dir à chaque tour : son .claude/skills est une jonction vers les skills actifs de ClaudyBot,
    ainsi « Actif » veut dire chargé dans toutes les conversations (vérifié : Claude Code charge les skills des --add-dir)."""
    home = common.p("skills-home"); link = home / ".claude" / "skills"; act = _active()
    try:
        act.mkdir(parents=True, exist_ok=True)
        if not link.exists():
            link.parent.mkdir(parents=True, exist_ok=True)
            if os.name == "nt":
                subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(act)], capture_output=True, timeout=15,
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            else:
                link.symlink_to(act, target_is_directory=True)
    except Exception as e:
        common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "skills_home", "error": repr(e)[:200]})
    return home if link.exists() else None

GH = re.compile(r"^https://github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?(?:/tree/([\w./-]+?))?/?$")

def skill_install_url(url, activate=False):
    """Installe un ou plusieurs skills depuis un dépôt GitHub (ou un sous-dossier /tree/<branche>/<chemin>) :
    clone superficiel en dossier temporaire, audit, copie dans la bibliothèque. Un skill à risque élevé n'est pas activé."""
    import shutil, tempfile
    m = GH.match((url or "").strip())
    if not m:
        raise ValueError("lien GitHub attendu : https://github.com/<auteur>/<dépôt>[/tree/<branche>/<dossier>]")
    owner, repo, tree = m.groups()
    branch, sub = None, ""
    if tree:
        branch, _, sub = tree.partition("/")
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="cb-skill-"))
    try:
        cmd = ["git", "clone", "--depth", "1", "--quiet"] + (["--branch", branch] if branch else []) + [f"https://github.com/{owner}/{repo}.git", str(tmp / "r")]
        cp = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if cp.returncode:
            raise ValueError("téléchargement impossible : " + (cp.stderr or "")[-200:])
        base = (tmp / "r" / sub) if sub else tmp / "r"
        found = [f.parent for f in base.rglob("SKILL.md") if ".git" not in f.parts][:60]
        if not found:
            raise ValueError("aucun SKILL.md dans ce dépôt")
        out = []
        for d in found:
            meta = _front(d.joinpath("SKILL.md").read_text(encoding="utf-8", errors="replace")[:6000])
            name = re.sub(r"[^a-z0-9._-]+", "-", (meta.get("name") or d.name).lower()).strip("-")[:63] or d.name.lower()
            a = audit_dir(d)
            dst = _lib() / name
            if dst.exists():
                shutil.rmtree(dst)
            shutil.copytree(d, dst, ignore=shutil.ignore_patterns(".git"))
            (dst / ".cb-source").write_text(f"{url}\n", encoding="utf-8")
            item = {"name": name, "description": (meta.get("description") or "")[:200], "audit": a["level"], "active": False}
            if activate and a["level"] != "high":
                skill_toggle(name, True); item["active"] = True
            out.append(item)
        _log("skill-install", url, names=[x["name"] for x in out], undo="supprimer les dossiers de skills-library")
        from core import skills as core_skills
        core_skills.build_index()
        return {"ok": True, "installed": out}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
