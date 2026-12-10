"""Conversations éphémères : questions rapides dans un dossier temporaire, supprimées après N minutes sans activité.
Chaque conversation éphémère a son propre dossier sous state/ephemeral/. Le ménage (toutes les minutes) supprime la
transcription Claude et le dossier quand la dernière activité date de plus de N minutes et qu'aucun tour n'est en cours.
« Garder » la retire du ménage. Jamais synchronisée entre PC (convsync ne copie que les conversations d'agents).
Seules les conversations créées ici comme éphémères sont concernées : rien d'autre n'est jamais supprimé."""
import os, pathlib, secrets, shutil, threading, time
from core import common

DEFAULT_MIN = 30
_lock = threading.Lock()

def root():
    r = common.state("ephemeral"); r.mkdir(parents=True, exist_ok=True)
    return r

def _reg():
    return common.load_json(common.state("ephemeral.json"), {}) or {}

def _save(d):
    common.save_json(common.state("ephemeral.json"), d)

def settings():
    return common.load_json(common.state("ephemeral-settings.json"), {}) or {}

def set_minutes(m):
    m = int(m)
    if not 5 <= m <= 7 * 24 * 60:
        raise ValueError("entre 5 minutes et 7 jours")
    common.save_json(common.state("ephemeral-settings.json"), {**settings(), "minutes": m})
    return m

def ttl_min(cfg=None):
    try:
        return max(5, min(int(settings().get("minutes") or (cfg or {}).get("ephemeral_min") or DEFAULT_MIN), 7 * 24 * 60))
    except (TypeError, ValueError):
        return DEFAULT_MIN

def new_cwd():
    d = root() / f"e-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}"
    d.mkdir(parents=True)
    with _lock:
        r = _reg(); r[d.name] = {"created": time.time(), "keep": False}; _save(r)
    return str(d)

def _key(cwd):
    if not cwd:
        return None
    try:
        p = pathlib.Path(cwd).resolve()
        return p.name if p.parent == root().resolve() else None
    except Exception:
        return None

def info(cwd, updated_ts=None, cfg=None):
    """{'expires': ts} pour une conversation éphémère non gardée, sinon None."""
    k = _key(cwd); r = _reg().get(k) if k else None
    if not r or r.get("keep"):
        return None
    last = max(updated_ts or 0, r.get("created", 0), r.get("touched", 0))
    return {"expires": last + ttl_min(cfg) * 60, "ttl_min": ttl_min(cfg)}

def touch(cwd):
    k = _key(cwd)
    if k:
        with _lock:
            r = _reg()
            if k in r:
                r[k]["touched"] = time.time(); _save(r)

def keep(cwd):
    k = _key(cwd)
    with _lock:
        r = _reg()
        if not k or k not in r:
            raise KeyError("pas une conversation éphémère")
        r[k]["keep"] = True; _save(r)
    common.append_jsonl(common.state("ephemeral.jsonl"), {"ts": common.iso(), "action": "keep", "dir": k})
    return True

def _transcripts(cwd):
    from remote.server import sessions
    out = []
    base = sessions.claude_home() / "projects"
    want = os.path.normcase(os.path.abspath(cwd))
    for s in sessions.list_sessions(limit=100000):
        if s.get("cwd") and os.path.normcase(os.path.abspath(s["cwd"])) == want:
            f = sessions.find_file(s["id"])
            if f:
                out.append(pathlib.Path(f))
    return out

def sweep(cfg=None, busy_cwds=(), now=None):
    """Supprime les conversations éphémères inactives. Rend la liste des dossiers supprimés."""
    now = now or time.time(); gone = []
    busy = {os.path.normcase(os.path.abspath(c)) for c in busy_cwds if c}
    for k, r in list(_reg().items()):
        if r.get("keep"):
            continue
        d = root() / k
        if os.path.normcase(os.path.abspath(d)) in busy:
            continue
        files = _transcripts(str(d)) if d.exists() else []
        last = max([r.get("created", 0), r.get("touched", 0)] + [f.stat().st_mtime for f in files if f.exists()])
        if now - last < ttl_min(cfg) * 60:
            continue
        for f in files:
            try:
                f.unlink()
                side = f.with_suffix("")   # dossier compagnon éventuel (sous-agents, outils)
                if side.is_dir():
                    shutil.rmtree(side, ignore_errors=True)
                if f.parent.exists() and not any(f.parent.iterdir()):
                    f.parent.rmdir()
            except OSError:
                pass
        shutil.rmtree(d, ignore_errors=True)
        with _lock:
            reg = _reg(); reg.pop(k, None); _save(reg)
        common.append_jsonl(common.state("ephemeral.jsonl"), {"ts": common.iso(), "action": "deleted", "dir": k, "sessions": [f.stem for f in files]})
        gone.append(k)
    return gone

def loop(cfg_fn, busy_fn):
    while True:
        try:
            sweep(cfg_fn(), busy_fn())
        except Exception as e:
            common.append_jsonl(common.state("ephemeral.jsonl"), {"ts": common.iso(), "action": "error", "error": str(e)[:200]})
        time.sleep(60)
