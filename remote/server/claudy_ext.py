"""ClaudyBot extension routes (accounts, context, storage, import, setup). Mounted by server.py with two calls:
get(handler, path, query, login, J) / post(handler, path, body, login, J) -> True when the route was handled.
Responses never contain a secret (tokens/keys go in, never out)."""
import os, pathlib, re, threading, time
from core import common
from remote.server import accounts, context, storage, limits, auth, logs, media, claudy_ext2, office
try:
    from remote.server import importers
except ImportError:   # version publiée sur GitHub : l'import depuis d'autres assistants n'y est pas
    class importers:
        history = staticmethod(lambda: [])
        sources = staticmethod(lambda: [])
        def _absent(*a):
            raise ValueError("L'import depuis d'autres assistants n'est pas dans cette version.")
        plan = apply = rollback = staticmethod(_absent)
from remote.server.accounts import login as acc_login, plans, runtime

_bg = {"started": False}

def ensure_background():
    if _bg["started"]:
        return
    _bg["started"] = True
    def loop():
        time.sleep(30)
        while True:
            try:
                storage.archive_conversations()
            except Exception as e:
                logs.log("warn", f"archive des conversations : {type(e).__name__}")
            time.sleep(900)
    threading.Thread(target=loop, daemon=True, name="claudy-archive").start()

def account_for(model, message, session_id, requested):
    from core import router
    m = model
    if m in (None, "", "auto"):
        try:
            m = router.route(message, session_id)["model"]
        except Exception:
            m = None
    if requested and not accounts.get(requested):
        raise ValueError("compte inconnu")
    return runtime.for_turn(m, requested)

def _setup_file():
    return common.state("claudybot-setup.json")

def setup_state():
    d = common.load_json(_setup_file(), None) or {"steps": {}, "done": False}
    accts = accounts.load()["accounts"]
    d["auto"] = {"accounts": len(accts), "storage_locations": len(storage.cfg()["locations"]),
                 "imports": len(importers.history()), "context_default": context.load()["default"]}
    return d

def _disk_root_ok(path):
    p = str(path)
    roots = [d["root"] for d in storage.disks()]
    return any(p.lower().startswith(r.lower()) for r in roots)

def get(h, p, q, login, J):
    ensure_background()
    if p == "/api/raw":   # médias / fichiers bruts, confinés (voir media.py)
        cwd = h.project_cwd(q) if (q.get("project") or q.get("cwd")) else None
        if (q.get("project") or q.get("cwd")) and not cwd:
            return J({"error": "projet inconnu"}, 404) or True
        path = media.resolve(q, cwd)
        auth.audit("raw-read", login=login, file=q.get("file") or q.get("path") or q.get("upload"), ok=bool(path))
        return media.send(h, path, download=q.get("dl") == "1") or True
    if p == "/api/office":   # aperçu Word / Excel / PowerPoint : même confinement que /api/raw
        cwd = h.project_cwd(q) if (q.get("project") or q.get("cwd")) else None
        if (q.get("project") or q.get("cwd")) and not cwd:
            return J({"error": "projet inconnu"}, 404) or True
        path = media.resolve(q, cwd)
        auth.audit("office-read", login=login, file=q.get("file") or q.get("path") or q.get("upload"), ok=bool(path))
        if not path:
            return J({"error": "fichier introuvable ou protégé"}, 404) or True
        try:
            d = office.read(path)
        except ValueError as e:
            return J({"error": str(e)}, 415) or True
        return J({**office.redacted(d), "cwd": cwd, "ref": q.get("file") or str(path)}) or True
    if p == "/api/accounts":
        return J(accounts.listing(deep=q.get("deep", "1") != "0")) or True
    if p == "/api/accounts/usage":
        return J({"usage": accounts.usage_by_account(int(q.get("days", 7))),
                  "switches": common.read_jsonl(common.state("claudybot-switches.jsonl"), 30)}) or True
    m = re.fullmatch(r"/api/accounts/login/([0-9a-f]{16})", p)
    if m:
        try:
            return J(acc_login.status(m.group(1))) or True
        except KeyError as e:
            return J({"error": str(e).strip("'")}, 404) or True
    if p == "/api/limits/accounts":   # exact usage of every enabled account (CLI get_usage, cache 90 s)
        from remote.server.accounts import usage as acc_usage
        return J({"accounts": acc_usage.all_accounts(q.get("refresh") == "1")}) or True
    if p == "/api/limits/plan":
        a = accounts.get(q.get("account") or accounts.SYSTEM_ID) or accounts.get(accounts.SYSTEM_ID)
        plan = accounts.plan_of(a)
        if a["kind"] == "system":
            comp = limits.compute()
            seen = bool(comp.get("limit_hit") and re.search(r"5.?hour|session", (comp["limit_hit"] or {}).get("text", ""), re.I))
        else:
            from remote.server.accounts import usage as acc_usage
            comp = acc_usage.as_view(acc_usage.of(a["id"], q.get("refresh") == "1"))
            comp["note"] = "Valeurs exactes du compte, lues par le CLI Claude (comme /usage)."
            seen = False
        v = plans.limits_view(plan, comp, seen)
        v["account"] = accounts.public(a); v["health"] = accounts.health(a)
        return J(v) or True
    if p == "/api/context":
        a = accounts.get(q.get("account") or "") or accounts.pick(q.get("model"))
        plan = accounts.plan_of(a) if a else "unknown"
        sid = q.get("session") or None
        if sid:
            v = context.view(sid, q.get("model"), plan)
            if q.get("exact") == "1" and a:   # même chiffres que /context de Claude Code, lus par le CLI
                from remote.server import sessions as _ss
                from remote.server.accounts import usage as acc_usage
                h = _ss.history(sid, 1) or {}
                cwd = (h.get("session") or {}).get("cwd")
                ac = None if v.get("setting") in (None, "", "auto") else v["setting"]
                ex = acc_usage.context(a, sid, cwd, ac) if cwd else {"error": "dossier absent"}
                if ex.get("max"):
                    v.update(exact=True, tokens=ex["tokens"], effective=ex["max"], effective_label=context.label(ex["max"]), compacts_at=ex["compacts_at"],
                             pct_window=round(100 * ex["tokens"] / (ex["raw_max"] or ex["max"]), 1), pct_compact=round(min(100, 100 * ex["tokens"] / ex["compacts_at"]), 1),
                             categories=ex["categories"], autocompact_source=ex["autocompact_source"])
                else:
                    v["exact_error"] = ex.get("error")
            return J(v) or True
        o = context.options(q.get("model") or "sonnet", plan); o["setting"] = context.load()["default"]
        return J(o) or True
    if p == "/api/storage":
        return J(dict(storage.status(), disks=storage.disks(), suggest=storage.suggest())) or True
    if p == "/api/storage/disks":
        return J({"machine": storage.machine(), "disks": storage.disks(force=bool(q.get("force")))}) or True
    if p == "/api/import/sources":
        return J({"sources": importers.sources()}) or True
    if p == "/api/import/history":
        return J({"imports": importers.history()}) or True
    if p == "/api/setup":
        return J(setup_state()) or True
    try:
        return claudy_ext2.get(h, p, q, login, J)
    except PermissionError as e:
        return J({"error": str(e)}, 403) or True
    except LookupError as e:
        if type(e).__name__ == "Gone":
            return J({"error": str(e)}, 404) or True
        return J({"error": str(e).strip("'\"")}, 400) or True
    except (ValueError, KeyError) as e:
        return J({"error": str(e).strip("'\"")}, 400) or True

def post(h, p, b, login, J):
    ensure_background()
    try:
        return _post(h, p, b, login, J)
    except (ValueError, KeyError, FileNotFoundError) as e:
        return J({"error": str(e).strip("'\"")}, 400) or True

def _post(h, p, b, login, J):
    if p == "/api/files/save":   # photo / fichier du téléphone enregistré dans un projet (jamais d'écrasement)
        import base64
        cwd = h.project_cwd({k: b.get(k) for k in ("project", "cwd") if b.get(k)})
        raw = base64.b64decode(b.get("data") or "", validate=False) if b.get("data") else b""
        if not cwd:
            return J({"error": "projet inconnu"}, 404) or True
        if not raw or len(raw) > 50 * 1024 * 1024:
            return J({"error": "fichier vide ou trop gros (50 Mo max)"}, 400) or True
        r = media.save_into_project(cwd, b.get("dir") or "", b.get("name"), raw)
        auth.audit("file-save", login=login, cwd=cwd, ok=bool(r), size=len(raw))
        return J(r or {"error": "dossier refusé (protégé, lecture seule ou hors du projet)"}, 200 if r else 403) or True
    if p == "/api/accounts":
        act = b.get("action")
        if act == "create-login":
            a = accounts.create(b.get("label"), "login", b.get("plan"))
            fl = acc_login.start(a["id"], b.get("email"))
            auth.audit("account-create", login=login, id=a["id"], kind="login")
            return J({"account": accounts.public(a), "flow": fl}) or True
        if act == "add-token":
            a = accounts.add_token(b.get("label"), b.get("token"), b.get("plan"))
            auth.audit("account-create", login=login, id=a["id"], kind="token")
            return J({"account": a}) or True
        if act == "add-apikey":
            a = accounts.add_apikey(b.get("label"), b.get("key"))
            auth.audit("account-create", login=login, id=a["id"], kind="apikey")
            return J({"account": a}) or True
        return J({"error": "action inconnue"}, 400) or True
    if p == "/api/accounts/settings":
        return J({"settings": accounts.settings_set(b)}) or True
    if p == "/api/accounts/order":
        return J({"accounts": accounts.reorder(list(b.get("ids") or []))}) or True
    m = re.fullmatch(r"/api/accounts/login/([0-9a-f]{16})/(code|cancel|restart)", p)
    if m:
        if m.group(2) == "code":
            r = acc_login.submit(m.group(1), b.get("code")); auth.audit("account-login-code", login=login, state=r["state"])
            return J(r) or True
        if m.group(2) == "restart":
            fl = acc_login.FLOWS.get(m.group(1))
            if not fl:
                raise KeyError("connexion inconnue")
            acc_login.cancel(m.group(1)); return J(acc_login.start(fl.acct["id"])) or True
        return J(acc_login.cancel(m.group(1))) or True
    m = re.fullmatch(r"/api/accounts/([a-z0-9-]{3,40})(/(delete|refresh|clear-limit|simulate-limit|login))?", p)
    if m:
        aid, act = m.group(1), m.group(3)
        a = accounts.get(aid)
        if not a:
            return J({"error": "compte inconnu"}, 404) or True
        if act == "delete":
            auth.audit("account-delete", login=login, id=aid); return J(accounts.remove(aid)) or True
        if act == "refresh":
            accounts.cli_status(a, force=True); return J(accounts.public(a, deep=True)) or True
        if act == "clear-limit":
            accounts.clear_limit(aid); return J({"ok": True}) or True
        if act == "simulate-limit":   # test / demo: behaves exactly like a real quota hit for this account
            r = accounts.mark_limited(aid, b.get("text") or "Claude usage limit reached (simulation ClaudyBot)")
            auth.audit("account-simulate-limit", login=login, id=aid); return J({"ok": True, "limited": r}) or True
        if act == "login":
            if a["kind"] != "login":
                raise ValueError("ce compte ne se connecte pas par lien")
            return J({"flow": acc_login.start(aid, b.get("email"))}) or True
        return J({"account": accounts.update(aid, b)}) or True
    if p == "/api/context":
        v = context.set_for(b.get("session_id"), b.get("value"), b.get("model"), b.get("plan") or "unknown")
        auth.audit("context-window", login=login, session=b.get("session_id"), value=v)
        return J({"ok": True, "value": v, "label": context.label(int(v)) if v != "auto" else "Auto"}) or True
    if p == "/api/storage/bench":
        root = b.get("root") or ""
        if root not in [d["root"] for d in storage.disks()]:
            raise ValueError("disque inconnu")
        return J({"root": root, "bench": storage.bench(root)}) or True
    if p == "/api/storage/location":
        if not _disk_root_ok(b.get("path") or ""):
            raise ValueError("le chemin doit être sur un disque détecté de ce PC")
        mx = b.get("max_gb"); mx = float(mx) if mx not in (None, "") else None
        l = storage.add_location(b["path"], mx, b.get("roles"), b.get("label"))
        auth.audit("storage-location", login=login, id=l["id"]); return J({"location": l}) or True
    m = re.fullmatch(r"/api/storage/location/(loc-[0-9a-f]{6})/delete", p)
    if m:
        return J(storage.remove_location(m.group(1))) or True
    if p == "/api/storage/migrate":
        r = storage.migrate(b.get("category"), b.get("location"), dry=b.get("dry", True) is not False)
        auth.audit("storage-migrate", login=login, category=b.get("category"), dry=r.get("dry")); return J(r) or True
    if p == "/api/storage/rollback":
        return J(storage.rollback(b.get("id"))) or True
    if p == "/api/storage/archive":
        return J(storage.archive_conversations()) or True
    if p == "/api/storage/setup":   # wizard: one click = location on the chosen disk + assign every category to it
        root = b.get("root") or ""
        if root not in [d["root"] for d in storage.disks()]:
            raise ValueError("disque inconnu")
        mx = b.get("max_gb"); mx = float(mx) if mx not in (None, "") else None
        l = storage.add_location(root, mx, None, b.get("label"))
        c = storage.cfg(); res = {}
        for cat in storage.CATEGORIES:
            cur = c["assign"].get(cat)
            if cur == l["id"]:
                continue
            r = storage.migrate(cat, l["id"], dry=False)
            if not r.get("migration") and r.get("files", 0) == 0:   # empty category: just point it there
                c = storage.cfg(); c["assign"][cat] = l["id"]; storage.save(c)
            res[cat] = {k: r.get(k) for k in ("files", "bytes", "migration", "note")}
        auth.audit("storage-setup", login=login, location=l["id"])
        return J({"location": l, "categories": res, "paths": storage.status()["paths"]}) or True
    if p == "/api/import/plan":
        path = b.get("path") or ""
        if not path or not os.path.exists(path):
            raise FileNotFoundError("chemin introuvable sur ce PC")
        ro = next((n for n in common.never_modify() if n and n.lower() in path.lower()), None)
        if ro:
            raise ValueError(f"{ro} est en lecture seule")
        return J(importers.plan(path, b.get("format"), {"projects_root": b.get("projects_root")})) or True
    m = re.fullmatch(r"/api/import/([0-9]{8}-[0-9]{6}-[0-9a-f]{4})/(apply|rollback)", p)
    if m:
        if m.group(2) == "apply":
            r = importers.apply(m.group(1), b.get("kinds"))
            _register_imported_projects(); auth.audit("import", login=login, id=m.group(1), created=r["created"])
            return J(r) or True
        r = importers.rollback(m.group(1)); auth.audit("import-rollback", login=login, id=m.group(1)); return J(r) or True
    if p == "/api/setup":
        d = common.load_json(_setup_file(), None) or {"steps": {}, "done": False}
        st = b.get("step")
        if st in ("welcome", "accounts", "storage", "context", "import", "done"):
            d["steps"][st] = common.iso()
        if b.get("done") or st == "done":
            d["done"] = True
        if b.get("reset"):
            d = {"steps": {}, "done": False}
        common.save_json(_setup_file(), d)
        return J(setup_state()) or True
    return claudy_ext2.post(h, p, b, login, J)

def _register_imported_projects():
    """Imported conversations live under <projects>/imported/<agent>: make sure that root is an allowed project root."""
    root = str(storage.path_for("projects"))
    lf = common.p("config", "claudybot.local.json")
    cfg = common.load_json(lf, {}) or {}
    r = cfg.setdefault("remote", common.config().get("remote", {}) or {})
    roots = r.setdefault("project_roots", [])
    if root not in roots:
        roots.append(root); common.save_json(lf, cfg)
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "project-root-add", "path": root,
                                                            "undo": f"retirer {root} de remote.project_roots"})
