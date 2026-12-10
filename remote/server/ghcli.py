"""GitHub CLI (2.14.0) : installé tout seul s'il manque, connexion à GitHub depuis l'app.
- Installation : version officielle portable (github.com/cli/cli, zip Windows), empreinte SHA-256 vérifiée avec le
  checksums.txt de la même version, rangée dans <racine>/tools/gh (aucun droit administrateur, aucune fenêtre UAC).
  Journal : state/changes.jsonl (retour arrière : supprimer tools/gh). Réglage remote.gh_autoinstall (vrai par défaut).
- Connexion : `gh auth login --web` ; l'app affiche le code à usage unique, Monsieur le saisit lui-même sur
  github.com/login/device. Le jeton est rangé par gh dans le Gestionnaire d'identification de Windows ; jamais lu ici."""
import os, re, io, json, time, shutil, hashlib, zipfile, platform, threading, subprocess, urllib.request
from core import common

API = "https://api.github.com/repos/cli/cli/releases/latest"
ST = {"install": "idle", "error": None, "version": None, "login": None}
LOCK = threading.Lock()
LOGIN = {"proc": None, "code": None, "url": None, "state": "idle", "error": None, "started": 0}
NOWIN = 0x08000000   # CREATE_NO_WINDOW

def tools_dir():
    return common.p("tools", "gh")

def local_path():
    for c in (tools_dir() / "bin" / "gh.exe", tools_dir() / "gh.exe"):
        if c.is_file():
            return str(c)
    return None

def path():
    w = shutil.which("gh")
    if w:
        return w
    for c in (r"C:\Program Files\GitHub CLI\gh.exe", r"C:\Program Files (x86)\GitHub CLI\gh.exe"):
        if os.path.isfile(c):
            return c
    return local_path()

def _run(args, timeout=30, **kw):
    g = path()
    if not g:
        raise FileNotFoundError("GitHub CLI absent")
    return subprocess.run([g, *args], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                          creationflags=NOWIN, env=dict(os.environ, GH_PROMPT_DISABLED="1", NO_COLOR="1", GH_NO_UPDATE_NOTIFIER="1"), **kw)

def version():
    try:
        r = _run(["--version"], 15)
        m = re.search(r"gh version (\S+)", r.stdout)
        return m.group(1) if m else None
    except Exception:
        return None

def _get(url, timeout=60):
    rq = urllib.request.Request(url, headers={"User-Agent": "ClaudyBot-Remote", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(rq, timeout=timeout) as r:
        return r.read()

def _cfg():
    try:
        return common.config().get("remote", {}) or {}
    except Exception:
        return {}

def install(force=False):
    """Télécharge et installe la dernière version officielle (zip portable), empreinte vérifiée."""
    with LOCK:
        if ST["install"] == "running":
            return {"ok": False, "error": "installation déjà en cours"}
        if path() and not force:
            return {"ok": True, "already": True, "path": path(), "version": version()}
        ST.update(install="running", error=None)
    try:
        rel = json.loads(_get(API, 30))
        tag = rel["tag_name"]; ver = tag.lstrip("v")
        arch = "arm64" if platform.machine().lower() in ("arm64", "aarch64") else "amd64"
        want = f"gh_{ver}_windows_{arch}.zip"
        assets = {a["name"]: a["browser_download_url"] for a in rel.get("assets", [])}
        if want not in assets or f"gh_{ver}_checksums.txt" not in assets:
            raise RuntimeError(f"paquet {want} introuvable dans la version {tag}")
        for u in (assets[want], assets[f"gh_{ver}_checksums.txt"]):
            if not u.startswith("https://github.com/cli/cli/releases/download/"):
                raise RuntimeError("adresse de téléchargement inattendue")
        sums = _get(assets[f"gh_{ver}_checksums.txt"], 30).decode("utf-8", "replace")
        m = re.search(r"^([0-9a-f]{64})\s+" + re.escape(want) + r"\s*$", sums, re.M)
        if not m:
            raise RuntimeError("empreinte absente du fichier checksums")
        data = _get(assets[want], 300)
        if hashlib.sha256(data).hexdigest() != m.group(1):
            raise RuntimeError("empreinte différente : téléchargement refusé")
        tmp = common.p("tools", f"gh-{ver}.part")
        if tmp.exists():
            shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir(parents=True)
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for n in z.namelist():
                if n.startswith("/") or ".." in n.replace("\\", "/").split("/"):
                    raise RuntimeError("archive suspecte")
            z.extractall(tmp)
        dst = tools_dir()
        if dst.exists():
            old = common.p("tools", f"gh.old-{time.strftime('%Y%m%d-%H%M%S')}"); dst.rename(old)
        tmp.rename(dst)
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "gh-install", "target": str(dst), "version": ver,
                                                             "sha256": m.group(1), "by": "remote.ghcli", "undo": f"supprimer {dst}"})
        ST.update(install="done", version=ver)
        return {"ok": True, "path": local_path(), "version": ver}
    except Exception as e:
        ST.update(install="error", error=str(e)[:300])
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "gh-install-failed", "error": str(e)[:300], "by": "remote.ghcli"})
        return {"ok": False, "error": str(e)[:300]}

def ensure():
    """Au démarrage du serveur : installe gh s'il manque (réessaie au plus une fois par jour en cas d'échec)."""
    if path() or _cfg().get("gh_autoinstall") is False:
        return
    mark = common.state("gh-install-try.json")
    last = (common.load_json(mark, {}) or {}).get("ts", 0)
    if time.time() - last < 86400:
        return
    common.save_json(mark, {"ts": time.time()})
    install()

def auth_status():
    if not path():
        return {"ok": False, "installed": False}
    try:
        r = _run(["auth", "status", "--hostname", "github.com"], 20)
    except Exception as e:
        return {"ok": False, "installed": True, "error": str(e)[:200]}
    out = (r.stdout + "\n" + r.stderr)
    acc = re.search(r"Logged in to github\.com account (\S+)", out)
    if r.returncode == 0 and acc:
        return {"ok": True, "installed": True, "account": acc.group(1)}
    bad = re.search(r"account (\S+).*\n.*(token .* invalid|Failed)", out)
    return {"ok": False, "installed": True, "account": bad.group(1) if bad else None,
            "error": "jeton expiré ou invalide" if "invalid" in out else "non connecté"}

def _login_reader(p):
    buf = ""
    while True:
        ch = p.stdout.read(1) if p.stdout else ""
        if not ch:
            break
        buf += ch
        m = re.search(r"(?i)one-time code(?::\s*|\s*\()([A-Z0-9]{4}-[A-Z0-9]{4})", buf)   # « code: XXXX-XXXX » ou « code (XXXX-XXXX) »
        if m and not LOGIN["code"]:
            LOGIN.update(code=m.group(1), url="https://github.com/login/device", state="waiting")
        if len(buf) > 8000:
            buf = buf[-2000:]
    rc = p.wait()
    LOGIN.update(state="done" if rc == 0 else "error", error=None if rc == 0 else (re.sub(r"\s+", " ", buf)[-200:] or f"code {rc}"))
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "gh-login", "ok": rc == 0, "by": "remote.ghcli",
                                                         "undo": "gh auth logout --hostname github.com"})

def login_start():
    g = path()
    if not g:
        raise FileNotFoundError("GitHub CLI absent : installez-le d'abord")
    p = LOGIN.get("proc")
    if p and p.poll() is None and time.time() - LOGIN["started"] < 900:
        return login_state()
    if p and p.poll() is None:
        p.kill()
    env = dict(os.environ, GH_BROWSER="cmd /c rem", BROWSER="cmd /c rem", NO_COLOR="1", GH_NO_UPDATE_NOTIFIER="1")
    env.pop("GH_PROMPT_DISABLED", None)
    p = subprocess.Popen([g, "auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web", "--skip-ssh-key"],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                         creationflags=NOWIN, env=env)
    LOGIN.update(proc=p, code=None, url=None, state="starting", error=None, started=time.time())
    try:
        p.stdin.write("\n\n"); p.stdin.flush()   # « Press Enter to open github.com… » : le navigateur factice ne s'ouvre pas
    except Exception:
        pass
    threading.Thread(target=_login_reader, args=(p,), daemon=True).start()
    for _ in range(60):
        if LOGIN["code"] or LOGIN["state"] in ("done", "error"):
            break
        time.sleep(0.25)
    return login_state()

def login_cancel():
    p = LOGIN.get("proc")
    if p and p.poll() is None:
        p.kill()
    LOGIN.update(state="idle", code=None, url=None)
    return login_state()

def login_state():
    return {k: LOGIN[k] for k in ("state", "code", "url", "error")}

def status(with_auth=True):
    g = path()
    out = {"installed": bool(g), "path": g, "local": bool(g and g == local_path()), "install": ST["install"], "error": ST["error"],
           "version": version() if g else None, "autoinstall": _cfg().get("gh_autoinstall") is not False, "login": login_state()}
    if with_auth and g:
        out["auth"] = auth_status()
    return out

def handle_get(p, q, J):
    if p == "/api/gh/status":
        return J(status(q.get("auth") != "0")) or True
    return False

def handle_post(p, b, login, J):
    from remote.server import auth
    try:
        if p == "/api/gh/install":
            auth.audit("gh-install", login=login)
            if b.get("wait"):
                return J(install()) or True
            threading.Thread(target=install, daemon=True).start()
            return J({"ok": True, "started": True}) or True
        if p == "/api/gh/login":
            auth.audit("gh-login", login=login); return J(login_start()) or True
        if p == "/api/gh/login/cancel":
            return J(login_cancel()) or True
    except FileNotFoundError as e:
        return J({"error": str(e)}, 400) or True
    return False
