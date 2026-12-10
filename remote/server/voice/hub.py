"""Voix sur le PC (2.19.0) : moteur sherpa-onnx, modèles gratuits téléchargés à la demande, mises à jour, écoute et parole.
- Rangement : <racine>/tools/voice (réglage remote.voice_dir). Journal : state/changes.jsonl, avec le retour arrière.
- Téléchargements : seulement depuis les publications officielles GitHub k2-fsa/sherpa-onnx et PyPI ; empreinte SHA-256
  vérifiée quand elle est publiée, taille sinon. Chaque modèle est essayé avant d'être déclaré prêt.
- Le moteur tourne dans un processus à part (worker.py) : s'il tombe, le serveur continue. Il s'arrête seul après
  10 minutes sans usage, ce qui rend la mémoire.
- Clés ElevenLabs / serveur vocal : saisies par Monsieur dans l'app, rangées au coffre de Windows, jamais renvoyées."""
import os, re, sys, json, time, uuid, shutil, base64, hashlib, tarfile, threading, subprocess, urllib.request, pathlib
from core import common, vault
from remote.server.voice import catalog

NOWIN = 0x08000000
LOCK = threading.RLock()
JOBS = {}                 # id -> {state, done, total, error, kind, update}
QUEUE = []
_runner = None
_cancel = set()
CHECK_EVERY = 86400
IDLE_STOP = 600
SECRETS = {"eleven": "VOICE_ELEVEN_KEY", "server": "VOICE_SERVER_KEY"}


# ------------------------------------------------------------------ rangement
def base_dir():
    d = (common.config().get("remote", {}) or {}).get("voice_dir")
    return pathlib.Path(d) if d else common.p("tools", "voice")


def models_dir():
    return base_dir() / "models"


def model_dir(mid):
    return models_dir() / mid


def _meta(mid):
    return common.load_json(models_dir() / f"{mid}.json", None)


def _log(action, **kw):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "by": "remote.voice", **kw})


def settings():
    d = common.load_json(common.state("voice-settings.json"), {}) or {}
    return {"auto_update": d.get("auto_update", True), "server_url": d.get("server_url", ""), "server_stt_model": d.get("server_stt_model", "whisper-1"),
            "server_tts_model": d.get("server_tts_model", "tts-1"), "server_voice": d.get("server_voice", "alloy"),
            "eleven_voice": d.get("eleven_voice", ""), "eleven_model": d.get("eleven_model", "eleven_multilingual_v2")}


def set_settings(patch):
    cur = settings()
    for k in cur:
        if k in patch:
            v = patch[k]
            cur[k] = bool(v) if k == "auto_update" else str(v or "").strip()[:300]
    u = cur["server_url"]
    if u and not re.fullmatch(r"https?://[^\s/?#@]+(:\d+)?(/[^\s?#]*)?", u):
        raise ValueError("adresse du serveur vocal : http://hôte:port/v1")
    common.save_json(common.state("voice-settings.json"), cur)
    for which, name in SECRETS.items():
        k = patch.get(which + "_key")
        if k:                                   # écrit au coffre, jamais relu vers l'app
            vault.set_secret(name, str(k).strip()[:400])
            _log("voice-key-set", target=name)
        if patch.get(which + "_forget"):
            vault.delete(name)
            _log("voice-key-delete", target=name)
    return settings()


# ------------------------------------------------------------------ publications (liste des modèles et versions)
def _get(url, timeout=60, accept="application/vnd.github+json"):
    rq = urllib.request.Request(url, headers={"User-Agent": "ClaudyBot-Remote", "Accept": accept})
    with urllib.request.urlopen(rq, timeout=timeout) as r:
        return r.read()


def releases():
    return common.load_json(common.state("voice-releases.json"), {}) or {}


def refresh(force=False):
    """Relit les deux listes officielles et la version du moteur. Au plus une fois par jour, sauf demande."""
    cur = releases()
    if not force and time.time() - cur.get("checked", 0) < CHECK_EVERY:
        return cur
    assets, errors = {}, []
    for kind, tag in catalog.TAGS.items():
        try:
            rel = json.loads(_get(f"https://api.github.com/repos/{catalog.REPO}/releases/tags/{tag}", 40))
            for a in rel.get("assets", []):
                n = a.get("name", "")
                if n.endswith(".tar.bz2"):
                    assets[n[:-8]] = {"kind": kind, "tag": tag, "size": a.get("size", 0), "digest": (a.get("digest") or "").removeprefix("sha256:"),
                                      "updated": (a.get("updated_at") or "")[:19], "created": (a.get("created_at") or "")[:10]}
        except Exception as e:
            errors.append(f"{tag} : {type(e).__name__}")
    if errors:                                  # on garde l'ancienne liste pour ce qui n'a pas répondu
        for n, a in (cur.get("assets") or {}).items():
            assets.setdefault(n, a)
    engine_latest = cur.get("engine_latest")
    try:
        rels = json.loads(_get(f"https://pypi.org/pypi/{catalog.ENGINE_PACKAGE}/json", 30, "application/json"))["releases"]
        ok = [v for v, files in rels.items() if v.startswith(catalog.ENGINE_SERIES) and re.fullmatch(r"\d+(\.\d+)+", v)
              and any(not f.get("yanked") for f in files)]
        engine_latest = max(ok, key=lambda v: tuple(map(int, v.split(".")))) if ok else engine_latest
    except Exception as e:
        errors.append(f"moteur : {type(e).__name__}")
    out = {"checked": time.time() if len(errors) < 3 else cur.get("checked", 0), "assets": assets, "engine_latest": engine_latest,
           "error": " ; ".join(errors) or None}
    common.save_json(common.state("voice-releases.json"), out)
    return out


def all_models(rel=None):
    """Catalogue fixe + voix Piper trouvées dans la liste publiée."""
    rel = rel if rel is not None else releases()
    out = [dict(m) for m in catalog.MODELS]
    for name, a in (rel.get("assets") or {}).items():
        if a["kind"] == "tts" and name.startswith("vits-piper-"):
            e = catalog.piper_entry(name, a["size"])
            if e:
                out.append(e)
    have = {m["id"] for m in out}
    if models_dir().is_dir():                   # modèle installé mais absent de la liste (hors ligne) : on le garde visible
        for f in models_dir().glob("*.json"):
            meta = common.load_json(f, {}) or {}
            if meta.get("id") and meta["id"] not in have and meta.get("entry"):
                out.append(meta["entry"])
    return out


def find(mid, rel=None):
    for m in all_models(rel):
        if m["id"] == mid:
            return m
    raise KeyError("modèle inconnu")


def latest_asset(entry, rel):
    """La version publiée la plus récente de ce modèle (date dans le nom, puis date de mise en ligne)."""
    pat = re.compile(entry["family"])
    found = [(re.findall(r"\d{4}-\d{2}-\d{2}", n)[-1:], a.get("updated", ""), n, a) for n, a in (rel.get("assets") or {}).items()
             if a["kind"] == entry["kind"] and pat.match(n)]
    if not found:
        return entry["asset"], None
    found.sort(key=lambda x: (x[0], x[1]))
    return found[-1][2], found[-1][3]


def update_of(entry, meta, rel):
    """None, ou la description de la mise à jour disponible pour un modèle installé."""
    if not meta:
        return None
    name, a = latest_asset(entry, rel)
    if not a:
        return None
    if name != meta.get("asset"):
        return {"asset": name, "size": a["size"], "date": a.get("updated", "")[:10]}
    old, new = meta.get("digest") or "", a.get("digest") or ""
    if old and new and old != new:
        return {"asset": name, "size": a["size"], "date": a.get("updated", "")[:10]}
    return None


def news(rel=None):
    """Modèles publiés après la version de ClaudyBot, dans les familles suivies, pas encore au catalogue."""
    rel = rel if rel is not None else releases()
    known = {latest_asset(m, rel)[0] for m in catalog.MODELS} | {m["asset"] for m in catalog.MODELS}
    out = []
    for n, a in (rel.get("assets") or {}).items():
        if n not in known and a.get("created", "") > catalog.BASELINE_DATE and any(re.search(w, n) for w in catalog.WATCH):
            out.append({"asset": n, "date": a["created"], "size": a["size"], "kind": a["kind"]})
    return sorted(out, key=lambda x: x["date"], reverse=True)[:8]


# ------------------------------------------------------------------ moteur
def _python():
    exe = pathlib.Path(sys.executable)
    c = exe.with_name("python.exe")
    return str(c if c.is_file() else exe)


def engine_info():
    d = common.load_json(base_dir() / "engine.json", None)
    if d and (base_dir() / d.get("dir", "?") / "sherpa_onnx").is_dir():
        return d
    return None


def _wheel(package, version, tag):
    """Le paquet officiel de PyPI pour ce Python, avec son empreinte publiée."""
    files = json.loads(_get(f"https://pypi.org/pypi/{package}/{version}/json", 40, "application/json"))["urls"]
    for f in files:
        if f["filename"].endswith(tag + ".whl") and f["url"].startswith("https://files.pythonhosted.org/") and not f.get("yanked"):
            return f
    raise RuntimeError(f"{package} {version} : pas de paquet pour ce PC ({tag})")


def _unwheel(info, into):
    data = _get(info["url"], 600, "application/octet-stream")
    if hashlib.sha256(data).hexdigest() != info["digests"]["sha256"]:
        raise RuntimeError("empreinte différente : paquet du moteur refusé")
    import io, zipfile
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for n in z.namelist():
            parts = n.replace("\\", "/").split("/")
            if n.startswith("/") or ".." in parts or ":" in parts[0]:
                raise RuntimeError("paquet suspect")
            if not parts[0].endswith(".data"):  # scripts de ligne de commande : inutiles ici
                z.extract(n, into)
    return info["digests"]["sha256"]


def engine_install(version=None):
    """Installe le moteur dans son propre dossier, sans pip ni droit administrateur : les deux paquets officiels sont
    téléchargés depuis PyPI, vérifiés et dépliés. L'ancien moteur reste jusqu'à ce que le nouveau réponde."""
    version = version or catalog.ENGINE_VERSION
    if not re.fullmatch(r"\d+(\.\d+){1,3}", version) or not version.startswith(catalog.ENGINE_SERIES):
        raise ValueError("version invalide")
    if os.name != "nt":
        raise RuntimeError("le moteur vocal n'est prévu que pour Windows")
    py = f"cp{sys.version_info[0]}{sys.version_info[1]}"
    name = f"engine-{version}"
    dst, tmp = base_dir() / name, base_dir() / (name + ".part")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True, exist_ok=True)
    try:
        shas = [_unwheel(_wheel(catalog.ENGINE_PACKAGE, version, f"{py}-{py}-win_amd64"), tmp),
                _unwheel(_wheel(catalog.ENGINE_PACKAGE + "-core", version, "py3-none-win_amd64"), tmp)]
        t = subprocess.run([_python(), "-c", "import sys; sys.path.insert(0, sys.argv[1]); import sherpa_onnx; print('ok')", str(tmp)],
                           capture_output=True, text=True, errors="replace", timeout=60, creationflags=NOWIN)
        if t.stdout.strip() != "ok":
            raise RuntimeError("le moteur installé ne démarre pas : " + (t.stderr.strip().splitlines() or ["?"])[-1][:200])
        WORKER.stop()
        old = engine_info()
        if dst.exists():
            shutil.rmtree(dst, ignore_errors=True)
        tmp.rename(dst)
        common.save_json(base_dir() / "engine.json", {"version": version, "dir": name, "installed_at": common.iso()})
        for f in base_dir().glob("engine-*"):    # on garde la version précédente seulement
            if f.is_dir() and f.name not in (name, (old or {}).get("dir")):
                shutil.rmtree(f, ignore_errors=True)
        _log("voice-engine-install", target=str(dst), version=version, sha256=shas,
             undo=f"remettre {old['dir']} dans {base_dir() / 'engine.json'}" if old else f"supprimer {base_dir()}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ------------------------------------------------------------------ processus du moteur
class _Worker:
    def __init__(self):
        self.p = None
        self.lock = threading.Lock()
        self.last = 0.0
        self.timer = None

    def _start(self):
        eng = engine_info()
        if not eng:
            raise RuntimeError("le moteur vocal n'est pas installé")
        env = dict(os.environ, PYTHONPATH=str(base_dir() / eng["dir"]), PYTHONIOENCODING="utf-8")
        self.err = open(common.state("voice-worker.log"), "ab")
        self.p = subprocess.Popen([_python(), str(pathlib.Path(__file__).with_name("worker.py"))], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=self.err, env=env, creationflags=NOWIN)

    def call(self, req, timeout=180):
        with self.lock:
            if not self.p or self.p.poll() is not None:
                self._start()
            p = self.p
            req = dict(req, id=uuid.uuid4().hex[:8])
            killer = threading.Timer(timeout, p.kill)
            killer.start()
            try:
                p.stdin.write((json.dumps(req) + "\n").encode("utf-8"))
                p.stdin.flush()
                while True:
                    line = p.stdout.readline()
                    if not line:
                        raise RuntimeError("le moteur vocal s'est arrêté (voir state/voice-worker.log)")
                    try:
                        res = json.loads(line)
                    except ValueError:
                        continue                # bavardage d'une bibliothèque
                    if res.get("id") == req["id"]:
                        break
            except (OSError, RuntimeError):
                self._kill()
                raise
            finally:
                killer.cancel()
            self.last = time.time()
            self._arm()
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "échec du moteur vocal")
        return res

    def _arm(self):
        if self.timer:
            self.timer.cancel()
        self.timer = threading.Timer(IDLE_STOP, self._idle)
        self.timer.daemon = True
        self.timer.start()

    def _idle(self):
        if time.time() - self.last >= IDLE_STOP - 1 and self.lock.acquire(blocking=False):
            try:
                self._kill()
            finally:
                self.lock.release()

    def _kill(self):
        if self.p:
            try:
                self.p.stdin.close()
                self.p.wait(timeout=5)
            except Exception:
                self.p.kill()                   # le processus que ce module a lancé
            self.p = None

    def stop(self):
        with self.lock:
            self._kill()


WORKER = _Worker()


# ------------------------------------------------------------------ téléchargement des modèles
def _download(url, dest, size, digest, mid):
    job = JOBS[mid]
    h, got = hashlib.sha256(), 0
    rq = urllib.request.Request(url, headers={"User-Agent": "ClaudyBot-Remote"})
    with urllib.request.urlopen(rq, timeout=60) as r, open(dest, "wb") as f:
        while True:
            if mid in _cancel:
                raise InterruptedError
            b = r.read(1 << 18)
            if not b:
                break
            f.write(b); h.update(b); got += len(b)
            job.update(done=got)
    if size and got != size:
        raise RuntimeError("téléchargement incomplet")
    if digest and h.hexdigest() != digest:
        raise RuntimeError("empreinte différente : fichier refusé")
    return h.hexdigest()


def _extract(archive, tmp, mid):
    with tarfile.open(archive, "r:bz2") as z:
        for m in z:
            if mid in _cancel:
                raise InterruptedError
            parts = m.name.replace("\\", "/").split("/")
            if m.name.startswith(("/", "\\")) or ".." in parts or (len(parts) > 1 and ":" in parts[0]) or not (m.isfile() or m.isdir()):
                raise RuntimeError("archive suspecte")
            z.extract(m, tmp, filter="data")
    inner = [x for x in tmp.iterdir() if x.is_dir()]
    return inner[0] if len(inner) == 1 else tmp


def _self_test(entry, d):
    """Charge le modèle et fait un essai court : un modèle qui ne marche pas n'est jamais déclaré prêt."""
    if entry["kind"] == "tts":
        out = base_dir() / "selftest.wav"
        v = entry["voices"][0] if entry["voices"] else {"id": 0}
        lang = v.get("lang", "en-US").split("-")[0] if entry["type"] != "supertonic" else "en"
        WORKER.call({"op": "tts", "type": entry["type"], "dir": str(d), "text": "OK, 1 2 3.", "sid": v["id"], "lang": lang, "speed": 1.0, "out": str(out)})
        if not out.is_file() or out.stat().st_size < 1000:
            raise RuntimeError("le modèle ne produit pas de son")
        out.unlink(missing_ok=True)
    else:
        wav = base_dir() / "selftest-silence.wav"
        wav.write_bytes(pcm_to_wav(b"\0\0" * 16000))
        lang = entry["langs"][0] if entry["langs"] != catalog.MANY else "en"
        WORKER.call({"op": "stt", "type": entry["type"], "dir": str(d), "wav": str(wav), "lang": lang})
        wav.unlink(missing_ok=True)


def _install_model(mid, update):
    job = JOBS[mid]
    rel = refresh()
    entry = find(mid, rel)
    asset, a = latest_asset(entry, rel)
    if not a:
        rel = refresh(force=True)
        asset, a = latest_asset(entry, rel)
    if not a:
        raise RuntimeError("modèle introuvable dans la liste publiée (connexion à GitHub ?)")
    models_dir().mkdir(parents=True, exist_ok=True)
    free = shutil.disk_usage(models_dir()).free
    if free < a["size"] * 4 + 500_000_000:
        raise RuntimeError(f"pas assez de place : {free // 1_000_000_000} Go libres sur ce PC")
    if not engine_info():
        job.update(state="engine")
        engine_install()
    url = f"https://github.com/{catalog.REPO}/releases/download/{a['tag']}/{asset}.tar.bz2"
    arc, tmp = models_dir() / f"{mid}.part", models_dir() / f"{mid}.tmp"
    try:
        job.update(state="downloading", done=0, total=a["size"])
        sha = _download(url, arc, a["size"], a.get("digest"), mid)
        job.update(state="extracting")
        shutil.rmtree(tmp, ignore_errors=True); tmp.mkdir()
        src = _extract(arc, tmp, mid)
        job.update(state="testing")
        _self_test(entry, src)
        WORKER.stop()                           # relâche les fichiers de l'ancienne version
        dst, prev = model_dir(mid), models_dir() / f"{mid}.prev"
        shutil.rmtree(prev, ignore_errors=True)
        if dst.exists():
            dst.rename(prev)
        src.rename(dst)
        bytes_ = sum(f.stat().st_size for f in dst.rglob("*") if f.is_file())
        common.save_json(models_dir() / f"{mid}.json", {"id": mid, "asset": asset, "digest": a.get("digest") or sha, "sha256": sha,
                                                          "verified": bool(a.get("digest")), "bytes": bytes_, "installed_at": common.iso(), "entry": entry})
        shutil.rmtree(prev, ignore_errors=True)
        _log("voice-model-update" if update else "voice-model-install", target=str(dst), asset=asset, sha256=sha, undo=f"supprimer {dst} et {mid}.json")
        return entry
    finally:
        arc.unlink(missing_ok=True)
        shutil.rmtree(tmp, ignore_errors=True)


def _run_queue():
    global _runner
    while True:
        with LOCK:
            if not QUEUE:
                _runner = None
                return
            mid, update = QUEUE.pop(0)
        job = JOBS[mid]
        try:
            if mid == "engine":
                job.update(state="engine")
                engine_install(releases().get("engine_latest") if update else None)
            else:
                entry = _install_model(mid, update)
                if update:
                    _notify("Voix mise à jour", f"{entry['name']} est à jour sur ce PC.")
            job.update(state="done", error=None)
        except InterruptedError:
            job.update(state="cancelled", error=None)
        except Exception as e:
            job.update(state="error", error=str(e)[:300])
            _log("voice-failed", target=mid, error=str(e)[:300])
        finally:
            _cancel.discard(mid)


def enqueue(mid, update=False):
    global _runner
    with LOCK:
        j = JOBS.get(mid)
        if j and j["state"] in ("queued", "engine", "downloading", "extracting", "testing"):
            return j
        if mid != "engine":
            e = find(mid)
            total = latest_asset(e, releases())[1]
        JOBS[mid] = {"state": "queued", "done": 0, "total": (total or {}).get("size", 0) if mid != "engine" else 0, "error": None, "update": update}
        _cancel.discard(mid)
        QUEUE.append((mid, update))
        if not _runner:
            _runner = threading.Thread(target=_run_queue, daemon=True)
            _runner.start()
        return JOBS[mid]


def cancel(mid):
    with LOCK:
        for i, (m, _) in enumerate(QUEUE):
            if m == mid:
                QUEUE.pop(i); JOBS[mid]["state"] = "cancelled"
                return
        _cancel.add(mid)


def delete(mid):
    if mid != "engine" and not re.fullmatch(r"[\w.-]+", mid):
        raise ValueError("identifiant invalide")
    d = model_dir(mid)
    if not (models_dir() / f"{mid}.json").is_file():
        raise KeyError("modèle non installé")
    WORKER.stop()
    shutil.rmtree(d, ignore_errors=True)
    (models_dir() / f"{mid}.json").unlink(missing_ok=True)
    JOBS.pop(mid, None)
    _log("voice-model-delete", target=str(d), undo="retélécharger depuis Réglages > Voix")


def _notify(title, body):
    try:
        from remote.server import push
        push.notify(title, body, "/#/voix", "info")
    except Exception:
        pass


def daily():
    """Une fois par jour : relire les listes ; mettre à jour les modèles installés (ou prévenir si c'est désactivé)."""
    if not engine_info() and not models_dir().is_dir():
        return                                  # voix jamais utilisée sur ce PC : aucun appel réseau
    rel = refresh()
    st, pending = settings(), []
    for f in models_dir().glob("*.json") if models_dir().is_dir() else []:
        meta = common.load_json(f, {}) or {}
        try:
            entry = find(meta.get("id"), rel)
        except KeyError:
            continue
        u = update_of(entry, meta, rel)
        if u:
            if st["auto_update"]:
                enqueue(entry["id"], update=True)
            else:
                pending.append(entry["name"])
    mark = common.state("voice-notified.json")
    told = common.load_json(mark, []) or []
    new = [x["asset"] for x in news(rel) if x["asset"] not in told]
    if pending:
        _notify("Mise à jour de voix disponible", ", ".join(pending))
    if new:
        _notify("Nouveau modèle de voix publié", ", ".join(new[:3]))
        common.save_json(mark, (told + new)[-100:])


def background():
    def loop():
        time.sleep(90)
        while True:
            try:
                daily()
            except Exception as e:
                _log("voice-check-failed", error=str(e)[:200])
            time.sleep(3600)
    threading.Thread(target=loop, daemon=True).start()


# ------------------------------------------------------------------ état pour l'app
def state_for_app():
    rel = releases()
    eng = engine_info()
    out = []
    for m in all_models(rel):
        meta = _meta(m["id"]) if models_dir().is_dir() else None
        asset, a = latest_asset(m, rel)
        out.append({"id": m["id"], "kind": m["kind"], "name": m["name"], "note": m["note"], "license": m["license"], "langs": m["langs"],
                    "recommended": m.get("recommended", False), "piper": m.get("piper", False), "voices": len(m.get("voices") or []),
                    "size": (a or {}).get("size") or m["size"], "installed": bool(meta), "disk": (meta or {}).get("bytes"),
                    "version": (re.findall(r"\d{4}-\d{2}-\d{2}", (meta or {}).get("asset", "")) or [((meta or {}).get("installed_at") or "")[:10]])[-1] or None,
                    "update": update_of(m, meta, rel), "job": JOBS.get(m["id"])})
    d = base_dir()
    while not d.is_dir() and d.parent != d:
        d = d.parent
    return {"engine": {"installed": bool(eng), "version": (eng or {}).get("version"), "latest": rel.get("engine_latest"),
                       "tested": catalog.ENGINE_VERSION, "job": JOBS.get("engine")},
            "models": out, "news": news(rel), "checked": rel.get("checked") or None, "error": rel.get("error"), "settings": settings(),
            "keys": {k: bool(vault.get(n)) for k, n in SECRETS.items()}, "free": shutil.disk_usage(d).free, "dir": str(base_dir())}


def voices_of(engine, lang=""):
    if engine == "eleven":
        from remote.server.voice import external
        return external.eleven_voices()
    e = find(engine)
    code = (lang or "").split("-")[0].lower()
    vs = e.get("voices") or []
    if e["type"] == "kokoro" and code:
        vs = [v for v in vs if v.get("lang", "").split("-")[0] == code] or vs
    return vs


# ------------------------------------------------------------------ écoute et parole
def pcm_to_wav(pcm, rate=16000):
    import io, wave
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes(pcm)
    return b.getvalue()


def _installed(mid, kind):
    meta = _meta(mid) if re.fullmatch(r"[\w.-]+", mid or "") else None
    if not meta:
        raise KeyError("ce modèle n'est pas installé sur ce PC")
    e = meta.get("entry") or find(mid)
    cur = catalog.by_id(mid)
    if cur:
        e = cur
    if e["kind"] != kind:
        raise ValueError("ce modèle ne fait pas ça")
    return e, model_dir(mid)


def transcribe(engine, wav, lang="fr-FR"):
    if len(wav) < 100 or wav[:4] != b"RIFF":
        raise ValueError("audio illisible")
    t = time.time()
    if engine in ("eleven", "server"):
        from remote.server.voice import external
        text = external.stt(engine, wav, lang)
    else:
        e, d = _installed(engine, "stt")
        tmp = base_dir() / f"stt-{uuid.uuid4().hex[:8]}.wav"
        tmp.write_bytes(wav)
        try:
            text = WORKER.call({"op": "stt", "type": e["type"], "dir": str(d), "wav": str(tmp), "lang": (lang or "fr").split("-")[0].lower()})["text"]
        finally:
            tmp.unlink(missing_ok=True)         # la voix de Monsieur n'est jamais gardée
    return {"ok": True, "text": text.strip(), "ms": int((time.time() - t) * 1000)}


def speak(engine, text, voice=0, lang="fr-FR", speed=1.0):
    """Renvoie (octets audio, type MIME)."""
    text = (text or "").strip()[:2000]
    if not text:
        raise ValueError("rien à dire")
    speed = max(0.6, min(1.8, float(speed or 1.0)))
    if engine in ("eleven", "server"):
        from remote.server.voice import external
        return external.tts(engine, text, voice, speed)
    e, d = _installed(engine, "tts")
    code = (lang or "fr").split("-")[0].lower()
    vs = e.get("voices") or [{"id": 0}]
    try:
        sid = int(voice)
    except (TypeError, ValueError):
        sid = 0
    v = next((x for x in vs if x["id"] == sid), vs[0])
    if e["type"] == "supertonic" and code not in e["langs"]:
        code = "en"
    if e["type"] == "kokoro":                   # la langue suit la voix choisie
        code = v.get("lang", "en-US").split("-")[0]
    out = base_dir() / f"tts-{uuid.uuid4().hex[:8]}.wav"
    try:
        WORKER.call({"op": "tts", "type": e["type"], "dir": str(d), "text": text, "sid": v["id"], "lang": code, "speed": speed, "out": str(out)})
        return out.read_bytes(), "audio/wav"
    finally:
        out.unlink(missing_ok=True)


# ------------------------------------------------------------------ routes
def handle_get(p, q, J):
    if p == "/api/voice":
        if q.get("check") or not releases().get("assets"):
            refresh(force=bool(q.get("check")))
        J(state_for_app())
        return True
    if p == "/api/voice/voices":
        try:
            J({"voices": voices_of(q.get("engine", ""), q.get("lang", ""))})
        except KeyError as e:
            J({"error": str(e).strip("'\"")}, 404)
        except Exception as e:
            J({"error": str(e)[:200]}, 400)
        return True
    return False


def handle_post(p, b, login, J, audio):
    """`audio(octets, mime)` envoie une réponse binaire."""
    try:
        if p == "/api/voice/settings":
            return J({"ok": True, "settings": set_settings(b)}) or True
        if p == "/api/voice/engine":
            enqueue("engine", update=b.get("action") == "update")
            return J({"ok": True}) or True
        m = re.fullmatch(r"/api/voice/models/([\w.-]+)", p)
        if m:
            mid, act = m.group(1), b.get("action")
            if act in ("download", "update"):
                enqueue(mid, update=act == "update")
            elif act == "cancel":
                cancel(mid)
            elif act == "delete":
                delete(mid)
            else:
                raise ValueError("action inconnue")
            return J({"ok": True, "job": JOBS.get(mid)}) or True
        if p == "/api/voice/stt":
            try:
                wav = base64.b64decode(b.get("audio") or "", validate=True)
            except Exception:
                raise ValueError("audio illisible")
            return J(transcribe(str(b.get("engine") or ""), wav, str(b.get("lang") or "fr-FR"))) or True
        if p == "/api/voice/tts":
            data, mime = speak(str(b.get("engine") or ""), str(b.get("text") or ""), b.get("voice"), str(b.get("lang") or "fr-FR"), b.get("speed"))
            audio(data, mime)
            return True
    except KeyError as e:
        J({"error": str(e).strip("'\"")}, 404)
        return True
    except ValueError as e:
        J({"error": str(e)}, 400)
        return True
    except (RuntimeError, OSError) as e:
        _log("voice-error", target=p, error=str(e)[:200])
        J({"error": str(e)[:300]}, 502)
        return True
    return False
