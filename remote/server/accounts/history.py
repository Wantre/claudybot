"""Transcripts follow the conversation, not the account.
Canonical store = the PC account's projects dir (what the app lists). Before a turn on another account the session jsonl
(+ its sidecar folder: subagents, tool results) is copied into that account's config dir; after the turn it is copied back.
Copies only grow a file (never shrink / never older), so nothing is ever lost, and the PC's own files are only appended to by
the CLI or replaced by a strictly longer version of the same session."""
import os, pathlib, shutil
from core import common
from . import home, load, SYSTEM_ID

def _canon():
    return home({"kind": "system"}) / "projects"

def _find(base, sid):
    if not sid or not all(c.isalnum() or c in "-_" for c in sid):
        return None
    for f in pathlib.Path(base).glob(f"*/{sid}.jsonl"):
        return f
    return None

def _newer(src, dst):
    if not dst.exists():
        return True
    a, b = src.stat(), dst.stat()
    return a.st_size > b.st_size or (a.st_size == b.st_size and a.st_mtime > b.st_mtime + 1)

def _copy(src, dst):
    if not _newer(src, dst):
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".jsonl.claudy-tmp")
    shutil.copy2(src, tmp); os.replace(tmp, dst)
    side = src.with_suffix("")   # <sid>/ sidecar folder
    if side.is_dir():
        shutil.copytree(side, dst.with_suffix(""), dirs_exist_ok=True)
    common.append_jsonl(common.state("claudybot-history.jsonl"), {"ts": common.iso(), "sid": src.stem, "from": src.parent.parent.parent.name,
                                                                  "to": dst.parent.parent.parent.name, "bytes": src.stat().st_size})
    return True

def locate(sid):
    """Newest copy of a session across the PC account and every extra account."""
    best = None
    for a in load()["accounts"]:
        f = _find(home(a) / "projects", sid)
        if f and (best is None or _newer(f, best)):
            best = f
    return best

def bring(acct, sid):
    """Make the session available (latest version) in `acct`'s config dir before `--resume`."""
    if not sid:
        return None
    src = locate(sid)
    if not src:
        return None
    if acct["kind"] == "system":
        dst = _canon() / src.parent.name / src.name
    else:
        dst = home(acct) / "projects" / src.parent.name / src.name
    if src != dst:
        _copy(src, dst)
    return dst

def bring_back(acct, sid):
    """After a turn on another account: the PC's canonical store gets the longer transcript."""
    if not sid or acct["kind"] == "system":
        return False
    src = _find(home(acct) / "projects", sid)
    if not src:
        return False
    return _copy(src, _canon() / src.parent.name / src.name)

def sync_all_back(acct):
    if acct["kind"] == "system":
        return 0
    n = 0
    for f in (home(acct) / "projects").glob("*/*.jsonl"):
        n += _copy(f, _canon() / f.parent.name / f.name)
    return n
