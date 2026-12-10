"""Server log: state/remote-server.log (JSON lines, 1 MB rotation) + audit merged on read. Secrets are redacted on the way out."""
import json, os, re, threading, time, traceback
from core import common

_lock = threading.Lock()
MAX = 1_000_000
LEVELS = {"debug": 0, "info": 1, "warn": 2, "error": 3}
_SECRET = [
    (re.compile(r"(?i)(bearer\s+|cbr=|token[\"'=:\s]+|pin[\"'=:\s]+|password[\"'=:\s]+|secret[\"'=:\s]+)[A-Za-z0-9._~+/=-]{6,}"), r"\1***"),
    (re.compile(r"\b[A-Za-z0-9_-]{32,}\b"), "***"),                                  # long opaque tokens
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "***@***"),                           # e-mail / login
    (re.compile(r"\b(?:\+?\d[\s.-]?){9,14}\d\b"), "***"),                           # phone-like
    (re.compile(r"\b(?:\d[ -]?){13,19}\b"), "***"),                                 # card-like
]

def scrub(s):
    s = str(s)
    for rx, rep in _SECRET:
        s = rx.sub(rep, s)
    return s[:600]

def _path():
    return common.state("remote-server.log")

def log(level, msg, **kw):
    row = {"ts": common.iso(), "level": level, "msg": str(msg)[:800], **{k: v for k, v in kw.items() if v is not None}}
    try:
        with _lock:
            p = _path()
            if p.exists() and p.stat().st_size > MAX:
                os.replace(p, str(p) + ".1")
            with open(p, "a", encoding="utf-8") as h:
                h.write(json.dumps(row, ensure_ascii=False) + "\n")
    except Exception:
        pass

def exc(where, e=None):
    log("error", f"{where}: {e!r}" if e else where, tb=traceback.format_exc()[-700:])

_AUDIT_WARN = ("refused", "pin-fail", "pin-rate", "rate-limited", "pin-change-fail", "login-fail", "proxy-refused")

def _read(path, n):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as h:
            return h.readlines()[-n:]
    except Exception:
        return []

def tail(n=300, level=None, q=None, source=None):
    """Newest-last list of {ts, level, src, msg}. level: minimum level; q: substring filter; source: server|audit."""
    out = []
    if source in (None, "", "server"):
        for line in _read(str(_path()) + ".1", n) + _read(_path(), n):
            try:
                d = json.loads(line)
            except Exception:
                continue
            out.append({"ts": d.get("ts"), "level": d.get("level", "info"), "src": "server", "msg": scrub(d.get("msg", "") + (("\n" + d["tb"]) if d.get("tb") else ""))})
    if source in (None, "", "audit"):
        for line in _read(common.state("remote-audit.jsonl"), n):
            try:
                d = json.loads(line)
            except Exception:
                continue
            ev = d.get("event", "")
            lvl = "warn" if any(w in ev for w in _AUDIT_WARN) else "info"
            extra = " ".join(f"{k}={v}" for k, v in d.items() if k not in ("ts", "event", "login"))
            out.append({"ts": d.get("ts"), "level": lvl, "src": "audit", "msg": scrub(f"{ev} {extra}".strip())})
    out.sort(key=lambda r: r["ts"] or "")
    mn = LEVELS.get(level or "debug", 0)
    out = [r for r in out if LEVELS.get(r["level"], 1) >= mn and (not q or q.lower() in r["msg"].lower())]
    return out[-n:]
