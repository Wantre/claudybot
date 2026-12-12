"""Mises à jour de ClaudyBot depuis GitHub (2.21.0).
- Source : les « releases » du dépôt (réglage remote.update.repo). Canal stable (versions publiées) ou bêta (préversions
  comprises). Vérification toutes les 20 minutes (gratuite quand rien n'a changé) et notification. Rien n'est installé sans le geste de Monsieur, sauf s'il
  active l'installation automatique : elle attend alors que le PC soit libre (aucun tour, terminal ni fenêtre prêtée).
  2.31 : à la fin d'un tour, elle passe avant les messages en attente (ils partent juste après le redémarrage). « Installer
  maintenant » suspend les tours en cours et les reprend ensuite.
- Confiance : chaque version porte manifest.json + manifest.sig, signés par la clé privée du PC qui publie (au coffre).
  Sans signature valide pour la clé publique de release_key.py, la version est ignorée : un compte GitHub volé ne suffit pas.
  Le manifeste donne l'empreinte SHA-256 de chaque fichier téléchargé.
- Installation : seuls remote/ et core/ sont remplacés (jamais la configuration ni les données) ; copie de retour dans
  state/rollback/ ; applier.py redémarre le serveur et remet l'ancienne version si la nouvelle ne répond pas."""
import ctypes, hashlib, io, json, os, pathlib, re, shutil, subprocess, sys, threading, time, urllib.request, zipfile
from core import common
from remote.server import cng, release_key

CODE = pathlib.Path(__file__).resolve().parents[2]
VERSION, PORT = "0.0.0", 8791          # branchés par server.py
RUNNING = lambda: 0                    # nombre de tours de Claude en cours
OCCUPIED = lambda: None                # autre raison de ne pas redémarrer tout seul (terminal actif, fenêtre prêtée)
EVERY = 20 * 60
HINT = lambda version: None            # prévenir les autres PC qu'une version vient de sortir (branché par server.py)
SUSPEND = lambda: 0                     # mettre de côté les tours en cours, repris après le redémarrage (branché par server.py)
NOTIFY = lambda title, body, url: None
LOCK = threading.Lock()
MAX_BUNDLE, MAX_APK, MAX_TOTAL = 60_000_000, 60_000_000, 250_000_000
CHANNELS = ("stable", "beta")
BUSY = {"state": None}


def _cfg():
    return (common.config().get("remote") or {}).get("update") or {}


def repo():
    r = str(_cfg().get("repo") or "Wantre/claudybot")
    if not re.fullmatch(r"[\w.-]{1,39}/[\w.-]{1,100}", r):
        raise ValueError("dépôt de mise à jour mal écrit")
    return r


def _test_api():
    u = os.environ.get("CBR_UPDATE_API") or ""
    return u if u.startswith("http://127.0.0.1:") else None   # banc de test local seulement


def api_url():
    return _test_api() or f"https://api.github.com/repos/{repo()}/releases?per_page=20"


def public_key():
    return bytes.fromhex((_test_api() and os.environ.get("CBR_UPDATE_KEY")) or release_key.PUBLIC)


def parse(v):
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)(?:-(?:beta|rc)\.?(\d+))?", str(v or "").strip())
    if not m:
        return None
    a, b, c, pre = m.groups()
    return int(a), int(b), int(c), 1 if pre is None else 0, int(pre or 0)


class Unchanged(Exception):
    """GitHub répond 304 : rien de neuf depuis la dernière vérification."""


def _releases(st):
    """Liste des versions ; l'étiquette (ETag) rend la question gratuite quand rien n'a changé."""
    url = api_url()
    if not (url.startswith("https://") or (_test_api() and url.startswith("http://127.0.0.1:"))):
        raise ValueError("adresse de téléchargement refusée")
    hd = {"User-Agent": "ClaudyBot-Remote", "Accept": "application/vnd.github+json"}
    if st.get("etag") and st.get("etag_for") == [url, VERSION, st.get("channel")] and not st.get("error"):
        hd["If-None-Match"] = st["etag"]
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=hd), timeout=60) as r:
            data, tag = r.read(4_000_001), r.headers.get("ETag")
    except urllib.error.HTTPError as e:
        if e.code == 304:
            raise Unchanged()
        raise
    if len(data) > 4_000_000:
        raise ValueError("réponse trop grosse")
    _save(etag=tag, etag_for=[url, VERSION, st.get("channel")])
    return json.loads(data.decode("utf-8"))


def _get(url, limit):
    if not (url.startswith("https://") or (_test_api() and url.startswith("http://127.0.0.1:"))):
        raise ValueError("adresse de téléchargement refusée")
    rq = urllib.request.Request(url, headers={"User-Agent": "ClaudyBot-Remote", "Accept": "application/octet-stream" if "/assets/" in url else "*/*"})
    out = io.BytesIO()
    with urllib.request.urlopen(rq, timeout=60) as r:
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                return out.getvalue()
            out.write(chunk)
            if out.tell() > limit:
                raise ValueError("fichier trop gros")


def _state():
    return common.load_json(common.state("update.json"), {}) or {}


def _save(**kw):
    d = _state()
    d.update(kw)
    common.save_json(common.state("update.json"), d)
    return d


def _entry(version, assets, release):
    """Description vérifiée d'une version, ou ValueError."""
    if "manifest.json" not in assets or "manifest.sig" not in assets:
        raise ValueError("version sans manifeste signé")
    raw = _get(assets["manifest.json"], 64_000)
    if not cng.verify(public_key(), raw, _get(assets["manifest.sig"], 256)):
        raise ValueError("signature invalide")
    m = json.loads(raw.decode("utf-8"))
    if m.get("app") != "claudybot" or parse(m.get("version")) != parse(version):
        raise ValueError("manifeste d'une autre version")
    out = {"version": m["version"], "notes": str(m.get("notes") or "")[:4000], "published": release.get("published_at")}
    for key in ("bundle", "apk", "setup"):
        f = m.get(key)
        if not f:
            continue
        if f.get("name") not in assets or not re.fullmatch(r"[0-9a-f]{64}", str(f.get("sha256"))):
            raise ValueError(f"fichier « {key} » absent de la version")
        out[key] = {"url": assets[f["name"]], "sha256": f["sha256"], "version": f.get("version")}
    if "bundle" not in out:
        raise ValueError("version sans paquet serveur")
    return out


def check(force=False):
    with LOCK:
        st = _state()
        if not force and time.time() - (st.get("checked") or 0) < EVERY:
            return status()
        channel = st.get("channel") if st.get("channel") in CHANNELS else "stable"
        latest, error = None, None
        try:
            found = []
            for r in _releases(st):
                v = parse(r.get("tag_name"))
                if not v or r.get("draft") or (channel == "stable" and (r.get("prerelease") or not v[3])):
                    continue
                if v >= parse(VERSION):
                    found.append((v, r))
            for v, r in sorted(found, key=lambda x: x[0], reverse=True)[:3]:
                assets = {a["name"]: a.get("browser_download_url") for a in r.get("assets") or []}
                try:
                    latest = _entry(r["tag_name"], assets, r)
                    break
                except ValueError as e:
                    error = error or f"{r['tag_name']} ignorée : {e}"
        except Unchanged:
            _save(checked=time.time())
            return status()
        except urllib.error.HTTPError as e:
            error = "Aucune version publiée pour l'instant." if e.code == 404 else f"GitHub a répondu {e.code}"
        except Exception as e:
            error = f"GitHub injoignable ({type(e).__name__})"
        fresh = bool(latest and latest["version"] != (st.get("latest") or {}).get("version") and parse(latest["version"]) > parse(VERSION))
        _save(checked=time.time(), latest=latest, error=error, **({"etag": None} if error else {}))
        if fresh:
            threading.Thread(target=_hint, args=(latest["version"],), daemon=True).start()
        return status()


def _hint(version):
    try:
        HINT(version)
    except Exception:
        pass   # l'autre PC vérifie de toute façon toutes les 20 minutes


def hinted():
    """Un autre PC annonce une version : on vérifie tout de suite (sur GitHub, jamais sur parole)."""
    if time.time() - (_state().get("checked") or 0) < 30:
        return
    _save(checked=0)
    threading.Thread(target=tick, daemon=True).start()


def _rollbacks():
    base = common.state("rollback")
    out = []
    if base.is_dir():
        for d in sorted(base.iterdir(), reverse=True):   # <horodatage>_<version>
            m = re.fullmatch(r"(\d{8}-\d{6})_(\d+\.\d+\.\d+[\w.-]*)", d.name)
            if m and (d / "remote" / "server" / "server.py").is_file():
                out.append({"id": d.name, "version": m.group(2), "ts": m.group(1)})
    return out


def status():
    st = _state()
    latest = st.get("latest") or None
    newer = bool(latest and parse(latest["version"]) and parse(latest["version"]) > parse(VERSION))
    back = [r for r in _rollbacks() if r["version"] != VERSION]
    return {"current": VERSION, "repo": repo(), "channel": st.get("channel") or "stable", "auto_check": st.get("auto_check", True),
            "auto_install": bool(st.get("auto_install")), "waiting": st.get("waiting") if newer and st.get("auto_install") else None,
            "checked": st.get("checked"), "error": st.get("error"), "available": latest["version"] if newer else None,
            "notes": latest["notes"] if latest else "", "published": (latest or {}).get("published"),
            "apk": ((latest or {}).get("apk") or {}).get("version"), "apk_sha256": ((latest or {}).get("apk") or {}).get("sha256"), "rollback": back[0] if back else None,
            "last": common.load_json(common.state("update-result.json"), None), "busy": BUSY["state"], "can_apply": _installed(),
            "turns": RUNNING()}


def set_settings(patch):
    kw = {}
    if patch.get("channel") in CHANNELS:
        kw.update(channel=patch["channel"], checked=0, latest=None, error=None)
    if "auto_check" in patch:
        kw["auto_check"] = bool(patch["auto_check"])
    if "auto_install" in patch:
        kw["auto_install"] = bool(patch["auto_install"])
        if kw["auto_install"]:
            kw.update(auto_check=True, checked=0, waiting=None)
            if not _state().get("auto_install"):   # remettre l'option après l'avoir coupée : nouvel essai voulu
                kw["failed"] = None
    _save(**kw)
    return status()


def _installed():
    """Vrai sur une installation (code et données au même endroit). Un dossier de sources n'est jamais écrasé."""
    return CODE.resolve() == common.root().resolve() and not (CODE / ".git").exists()


def _fetch(f, dest, limit):
    data = _get(f["url"], limit)
    if hashlib.sha256(data).hexdigest() != f["sha256"]:
        raise ValueError("empreinte différente de celle du manifeste : rien n'est installé")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    return data


def extract(data, dest):
    """Extrait le paquet : remote/ et core/ seulement, aucun chemin qui sorte du dossier."""
    total = 0
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for i in z.infolist():
            n = i.filename
            if n.endswith("/"):
                continue
            parts = n.split("/")
            if "\\" in n or ":" in n or n.startswith("/") or ".." in parts or parts[0] not in ("remote", "core") or len(parts) < 2:
                raise ValueError(f"chemin refusé dans le paquet : {n[:80]}")
            total += i.file_size
            if total > MAX_TOTAL:
                raise ValueError("paquet trop gros une fois ouvert")
            t = dest.joinpath(*parts)
            t.parent.mkdir(parents=True, exist_ok=True)
            t.write_bytes(z.read(i))


def _code_version(folder):
    try:
        m = re.search(r'^VERSION = "([^"]+)"', (folder / "remote" / "server" / "server.py").read_text(encoding="utf-8"), re.M)
        return m.group(1) if m else None
    except OSError:
        return None


def _argv():
    if os.name == "nt":   # la ligne de commande exacte qui a lancé ce serveur
        k = ctypes.windll.kernel32
        k.GetCommandLineW.restype = ctypes.c_wchar_p
        return k.GetCommandLineW()
    return [sys.executable, *sys.argv]


def _launch(kind, new, expect):
    work = common.state("updates")
    work.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    plan = {"kind": kind, "from": VERSION, "expect": expect, "code": str(CODE), "new": str(new), "backup": str(common.state("rollback", f"{stamp}_{VERSION}")),
            "argv": _argv(), "cwd": os.getcwd(), "pid": os.getpid(), "port": PORT, "log": str(work / "applier.log"),
            "result": str(common.state("update-result.json"))}
    path = work / "plan.json"
    common.save_json(path, plan)
    helper = work / "applier.py"
    shutil.copy2(CODE / "remote" / "server" / "applier.py", helper)
    flags = 0x08000000 | 0x00000200 if os.name == "nt" else 0
    kw = dict(cwd=str(work), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    try:
        subprocess.Popen([sys.executable, str(helper), str(path)], creationflags=flags | (0x01000000 if os.name == "nt" else 0), **kw)
    except OSError:
        subprocess.Popen([sys.executable, str(helper), str(path)], creationflags=flags, **kw)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": kind, "from": VERSION, "to": expect, "undo": plan["backup"]})
    BUSY["restart"] = True   # plus aucun tour ne démarre : un message envoyé maintenant est gardé et part après
    threading.Thread(target=lambda: (time.sleep(1.2), os._exit(0)), daemon=True).start()   # l'assistant attend notre arrêt
    return {"restarting": True, "to": expect}


def _ready(force):
    if not _installed():
        raise ValueError("ce serveur tourne depuis les sources : mise à jour désactivée")
    if BUSY["state"]:
        raise ValueError("une mise à jour est déjà en cours")
    if RUNNING() and not force:
        raise ValueError("un tour de Claude est en cours sur ce PC : attendez sa fin")


_EXE = {}


def program():
    """Logiciel Windows de ce PC (2.31) : None s'il n'y en a pas ; sinon {"current": True|False|None} selon la dernière version publiée."""
    exe = common.root() / "app" / "ClaudyBot.exe"
    if os.name != "nt" or not exe.is_file():
        return None
    try:
        st = exe.stat()
        key = (st.st_mtime_ns, st.st_size)
        if _EXE.get("key") != key:
            _EXE.update(key=key, sha=hashlib.sha256(exe.read_bytes()).hexdigest())
        want = ((_state().get("latest") or {}).get("setup") or {}).get("sha256")
        return {"current": (_EXE["sha"] == want) if want else None}
    except OSError:
        return None


def _program(latest):
    """Logiciel Windows installé à côté du serveur : remplacé par celui de la version (un .exe en cours d'usage se renomme)."""
    f = latest.get("setup")
    exe = common.root() / "app" / "ClaudyBot.exe"
    if os.name != "nt" or not f or not exe.is_file():
        return
    try:
        if hashlib.sha256(exe.read_bytes()).hexdigest() == f["sha256"]:
            return
        new, old = exe.with_name("ClaudyBot.exe.nouveau"), exe.with_name("ClaudyBot.exe.ancien")
        _fetch(f, new, MAX_APK)
        if old.exists():
            old.unlink()
        exe.rename(old)
        new.rename(exe)
    except (OSError, ValueError) as e:   # le serveur se met à jour même si le logiciel ne peut pas être remplacé
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "logiciel non remplacé", "detail": str(e)[:200]})


def _prune():
    for old in _rollbacks()[5:]:   # cinq copies de retour suffisent
        shutil.rmtree(common.state("rollback", old["id"]), ignore_errors=True)


def restarting():
    return bool(BUSY.get("restart"))


def _bundle(latest, work):
    """Le paquet, repris du disque s'il a déjà été téléchargé (et vérifié) pendant l'attente."""
    f = work / "bundle.zip"
    if f.is_file() and hashlib.sha256(f.read_bytes()).hexdigest() == latest["bundle"]["sha256"]:
        return f.read_bytes()
    shutil.rmtree(work, ignore_errors=True)
    return _fetch(latest["bundle"], f, MAX_BUNDLE)


def prefetch():
    """Pendant que le PC travaille : tout est déjà là, l'installation ne dure que le temps du redémarrage."""
    latest = _state().get("latest") or {}
    if latest.get("bundle"):
        _bundle(latest, common.state("updates", latest["version"]))


def wanted():
    """Version à installer toute seule dès que le PC est libre, sinon None."""
    st = _state()
    v = (st.get("latest") or {}).get("version")
    ok = v and parse(v) and parse(v) > parse(VERSION) and st.get("auto_install") and st.get("failed") != v and _installed()
    return v if ok else None


def between_turns():
    """Appelé quand un tour vient de finir, avant d'envoyer le message suivant : vrai si ClaudyBot va redémarrer pour se mettre à jour."""
    if restarting():
        return True
    v = wanted()
    if not v or BUSY["state"] or RUNNING() or OCCUPIED():
        return False
    if not common.state("updates", v, "bundle.zip").is_file():
        return False   # pas encore téléchargée : le message part, l'installation se fera à la prochaine pause
    try:
        _save(waiting=None, tried=time.time())
        apply(v, block=False)
        return True
    except (ValueError, OSError) as e:
        _save(waiting=str(e)[:160])
        return False


def apply(version, force=False, block=True):
    if not LOCK.acquire(blocking=block):   # la file d'attente ne patiente jamais ici (elle tient déjà son propre verrou)
        raise ValueError("une mise à jour est déjà en cours")
    try:
        _ready(force)
        latest = _state().get("latest") or {}
        if latest.get("version") != version or not parse(version) or parse(version) <= parse(VERSION):
            raise ValueError("version inconnue : relancez la vérification")
        BUSY["state"] = "téléchargement"
        try:
            work = common.state("updates", version)
            data = _bundle(latest, work)
            shutil.rmtree(work / "new", ignore_errors=True)
            extract(data, work / "new")
            if _code_version(work / "new") != version:
                raise ValueError("le paquet n'annonce pas la version promise")
            _program(latest)
            _prune()
            if RUNNING():   # un tour a pu commencer pendant le téléchargement
                if not force:
                    raise ValueError("un tour de Claude est en cours")
                BUSY["state"] = "mise de côté des tours en cours"
                BUSY["restart"] = True
                SUSPEND()
            return _launch("mise à jour", work / "new", version)
        except BaseException:
            BUSY["restart"] = False
            raise
        finally:
            BUSY["state"] = None
    finally:
        LOCK.release()


def rollback(force=False):
    with LOCK:
        _ready(force)
        back = next((r for r in _rollbacks() if r["version"] != VERSION), None)
        if not back:
            raise ValueError("aucune version précédente gardée")
        if RUNNING():
            BUSY["restart"] = True
            SUSPEND()
        return _launch("retour arrière", common.state("rollback", back["id"]), back["version"])


def apk():
    """APK de la dernière version, téléchargée puis vérifiée une fois."""
    f = (_state().get("latest") or {}).get("apk")
    if not f:
        raise ValueError("aucune application publiée")
    dest = common.state("updates", "apk", f"ClaudyBot-{f['sha256'][:12]}.apk")
    if not dest.is_file() or hashlib.sha256(dest.read_bytes()).hexdigest() != f["sha256"]:
        _fetch(f, dest, MAX_APK)
    return dest


def _announce():
    """Après un redémarrage : dire ce que la mise à jour a donné, une seule fois."""
    r = common.load_json(common.state("update-result.json"), None)
    if not r or r.get("ts") == _state().get("announced"):
        return
    kw = {"announced": r.get("ts")}
    if r.get("state") == "réussie":
        NOTIFY("ClaudyBot est à jour", f"Version {r.get('to')} installée sur ce PC.", "/#/maj")
    else:
        kw["failed"] = r.get("to")   # une version qui n'a pas démarré n'est jamais réessayée toute seule
        NOTIFY("Mise à jour non installée", f"La version {r.get('to')} n'a pas démarré : la {r.get('from')} est restée.", "/#/maj")
    _save(**kw)


def tick():
    """Appelé par le planificateur : vérifie, prévient une fois par version, installe si c'est demandé et que le PC est libre."""
    _announce()
    st = _state()
    if not st.get("auto_check", True):
        return
    out = check()
    version = out["available"]
    if not version:
        return
    st = _state()
    auto = bool(st.get("auto_install")) and out["can_apply"] and st.get("failed") != version
    if st.get("notified") != version:
        _save(notified=version)
        NOTIFY("Mise à jour de ClaudyBot", f"Version {version} : elle s'installera dès que le PC sera libre." if auto else f"Version {version} prête à installer.", "/#/maj")
    if not auto:
        return
    why = "un tour de Claude est en cours" if RUNNING() else OCCUPIED()
    if why or BUSY["state"]:
        if st.get("waiting") != why:
            _save(waiting=why)
        try:
            prefetch()
        except (ValueError, OSError) as e:
            common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "maj", "error": repr(e)[:200]})
        return
    _save(waiting=None, tried=time.time())
    try:
        apply(version)
    except (ValueError, OSError) as e:
        _save(waiting=str(e)[:160])
