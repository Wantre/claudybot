"""Shared helpers: root detection, config, jsonl, time."""
import json, os, datetime, pathlib

def root() -> pathlib.Path:
    env = os.environ.get("CLAUDYBOT_ROOT") or os.environ.get("CLAUDEBOT_ROOT")   # CLAUDEBOT_* : ancien nom, toujours accepté
    if env:
        return pathlib.Path(env)
    return pathlib.Path(__file__).resolve().parent.parent

def p(*parts) -> pathlib.Path:
    return root().joinpath(*parts)

def state(*parts) -> pathlib.Path:
    d = p("state")
    d.mkdir(parents=True, exist_ok=True)
    return d.joinpath(*parts)

def now() -> datetime.datetime:
    return datetime.datetime.now().astimezone()

def iso() -> str:
    return now().isoformat(timespec="seconds")

def load_json(path, default=None):
    import time as _t
    for i in range(12):
        try:
            with open(path, encoding="utf-8-sig") as f:
                return json.load(f)
        except (FileNotFoundError, json.JSONDecodeError):
            return default
        except PermissionError:   # Windows : fichier en train d'être remplacé par save_json, lisible l'instant d'après
            if i == 11 or os.path.isdir(path):
                raise
            _t.sleep(0.004 * (i + 1))

def save_json(path, data):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    import threading, time as _t
    tmp = path.with_suffix(f"{path.suffix}.{os.getpid()}.{threading.get_ident()}.tmp")   # unique: concurrent writers never collide
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    for i in range(10):
        try:
            os.replace(tmp, path); return
        except PermissionError:   # Windows: target briefly open by a reader
            _t.sleep(0.05 * (i + 1))
    os.replace(tmp, path)

def append_jsonl(path, rec):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")

def read_jsonl(path, limit=None):
    out = []
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        out.append(json.loads(line))
                    except json.JSONDecodeError:
                        pass
    except FileNotFoundError:
        return []
    return out[-limit:] if limit else out

try:
    from core import private_rules as _private   # propre aux PC de Monsieur : jamais publié
except ImportError:
    _private = None


def private(name, default):
    return getattr(_private, name, default)


def never_modify():
    """Dossiers en lecture seule (réglage never_modify, sinon la règle privée de ces PC)."""
    return [n for n in (config().get("never_modify") or private("NEVER_MODIFY", [])) if n]


def protected_label():
    return " / ".join(never_modify()) or "dossiers protégés"


def import_block():
    """Motif des agents jamais portés ; sans règle, rien n'est bloqué."""
    import re
    return re.compile(config().get("import_block") or private("IMPORT_BLOCK", r"(?!)"), re.I)


def config() -> dict:
    cfg = load_json(p("config", "claudybot.config.json"), {}) or {}
    lf = p("config", "claudybot.local.json")
    if not lf.exists() and p("config", "claudebot.local.json").exists():   # ancien nom (avant ClaudyBot)
        lf = p("config", "claudebot.local.json")
    local = load_json(lf, {}) or {}
    cfg.update(local)
    return cfg

def hostname() -> str:
    import socket
    return (os.environ.get("COMPUTERNAME") or socket.gethostname()).upper()
