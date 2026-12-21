"""Santé d'un PC (2.20.0) et veille des nouveautés de Claude Code.

Tout est lu sur place, sans rien modifier. La liste des nouveautés vient du fichier public CHANGELOG.md du dépôt officiel
anthropics/claude-code, une fois par jour ; rien n'est installé ni mis à jour d'ici."""
import ctypes, os, re, shutil, subprocess, sys, threading, time, urllib.request
from datetime import datetime, timedelta, timezone
from core import common

CHANGELOG = "https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md"
EVERY = 6 * 3600   # 2.33.2 : quatre fois par jour, les nouveaux modèles arrivent par là
_cache = {}
_lock = threading.Lock()


def claude_version():
    c = _cache.get("claude")
    if c and time.time() - c[0] < 3600:
        return c[1]
    from core import runner
    try:
        p = subprocess.run([*runner.claude_argv(), "--version"], capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        m = re.search(r"\d+\.\d+\.\d+", p.stdout)
        v = m.group(0) if m else None
    except Exception:
        v = None
    _cache["claude"] = (time.time(), v)
    return v


def _memory():
    if os.name != "nt":
        return None

    class M(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong), ("total", ctypes.c_ulonglong), ("avail", ctypes.c_ulonglong),
                    ("a", ctypes.c_ulonglong), ("b", ctypes.c_ulonglong), ("c", ctypes.c_ulonglong), ("d", ctypes.c_ulonglong), ("e", ctypes.c_ulonglong)]
    m = M()
    m.length = ctypes.sizeof(M)
    return {"total": m.total, "free": m.avail, "pct": m.load} if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)) else None


def _uptime():
    if os.name != "nt":
        return None
    k = ctypes.windll.kernel32
    k.GetTickCount64.restype = ctypes.c_ulonglong
    return int(k.GetTickCount64() / 1000)


def _since(ts, hours=24):
    try:
        t = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if not t.tzinfo:
            t = t.astimezone()
        return t > datetime.now(timezone.utc) - timedelta(hours=hours)
    except ValueError:
        return False


def snapshot(pc, version, active_runs):
    root = common.root()
    disk = shutil.disk_usage(root)
    errors = [e for e in common.read_jsonl(common.state("errors.jsonl"), 300) if _since(e.get("ts"))]
    routines = [r for r in common.read_jsonl(common.state("runs.jsonl"), 200) if _since(r.get("ts"))]
    failed = [r for r in routines if r.get("ok") is False or r.get("error")]
    turns = [r for r in common.read_jsonl(common.state("remote-runs.jsonl"), 300) if _since(r.get("ts"))]
    out = {"pc": pc, "version": version, "claude": claude_version(), "python": "%d.%d.%d" % sys.version_info[:3], "active_runs": active_runs,
           "disk": {"total": disk.total, "free": disk.free}, "memory": _memory(), "uptime": _uptime(),
           "turns_24h": len(turns), "turns_failed_24h": sum(1 for r in turns if r.get("rc") and not r.get("cancelled")),
           "routines_24h": len(routines), "routines_failed_24h": len(failed),
           "errors_24h": len(errors), "last_error": ({"ts": errors[-1].get("ts"), "where": str(errors[-1].get("where"))[:80],
                                                      "error": str(errors[-1].get("error"))[:200]} if errors else None)}
    try:
        from remote.server.voice import hub
        out["voice"] = sorted(f.stem for f in hub.models_dir().glob("*.json"))
    except Exception:
        out["voice"] = []
    try:
        from remote.server import quota
        w = ((quota.cached() or {}).get("windows") or {})
        out["quota"] = {k: w[k].get("pct") for k in ("five_hour", "seven_day") if k in w} or None
    except Exception:
        out["quota"] = None
    warn = []
    if disk.free < 10 * 1024 ** 3:
        warn.append("moins de 10 Go libres sur le disque")
    if out["memory"] and out["memory"]["pct"] >= 92:
        warn.append("mémoire presque pleine")
    if failed:
        warn.append(f"{len(failed)} routine{'s' if len(failed) > 1 else ''} en échec depuis hier")
    if not out["claude"]:
        warn.append("Claude Code ne répond pas")
    out["warnings"] = warn
    return out


def known_version():
    """Version déjà connue, sans attendre : None au premier appel, puis lue en arrière-plan."""
    c = _cache.get("claude")
    if not c or time.time() - c[0] >= 3600:
        if not _cache.get("asking"):
            _cache["asking"] = True
            def ask():
                try:
                    claude_version()
                finally:
                    _cache["asking"] = False
                    from . import models
                    models._cache.update(t=0, v=None)
            threading.Thread(target=ask, daemon=True).start()
    return c[1] if c else None


# ------------------------------------------------------------------ nouveautés de Claude Code
def _num(v):
    return tuple(int(x) for x in re.findall(r"\d+", v or "")[:3])


def parse(text, limit=40):
    out, cur = [], None
    for line in text.splitlines():
        m = re.match(r"^##\s+v?(\d+\.\d+\.\d+)", line)
        if m:
            if len(out) >= limit:
                break
            cur = {"version": m.group(1), "items": []}
            out.append(cur)
        elif cur is not None and re.match(r"^\s*[-*]\s+", line) and len(cur["items"]) < 150:
            cur["items"].append(re.sub(r"^\s*[-*]\s+", "", line).strip()[:600])
    return out


def _download():
    test = os.environ.get("CBR_CHANGELOG")   # banc de test : fichier local à la place d'internet
    if test:
        return open(test, encoding="utf-8").read()
    rq = urllib.request.Request(CHANGELOG, headers={"User-Agent": "ClaudyBot"})
    with urllib.request.urlopen(rq, timeout=30) as r:
        return r.read(3_000_000).decode("utf-8", "replace")


def due(d):
    from . import models
    age = time.time() - d.get("checked", 0)
    return age >= EVERY or (age >= 600 and not models._file().exists())   # jamais appris (première fois en 2.33.2) : tout de suite


def refresh(force=False):
    f = common.state("claude-changelog.json")
    with _lock:
        d = common.load_json(f, None) or {"checked": 0, "releases": []}
        from . import models
        if not force and not due(d):
            return d
        try:
            text = _download()
            releases = parse(text)
            if not releases:
                raise ValueError("liste illisible")
            d.update(releases=releases, error=None)
            try:
                d["new_models"] = [m["label"] for m in models.learn(text)]
            except Exception as e:   # un journal inattendu ne casse pas la liste des nouveautés
                from . import logs
                logs.exc("modèles", e)
        except Exception as e:
            d["error"] = f"{type(e).__name__}: {str(e)[:120]}"
        d["checked"] = time.time()
        common.save_json(f, d)
    return d


def changelog(force=False):
    d = refresh(force)
    mine = claude_version()
    releases = d.get("releases") or []
    newer = [r for r in releases if mine and _num(r["version"]) > _num(mine)]
    return {"installed": mine, "latest": releases[0]["version"] if releases else None, "newer": newer[:15], "behind": len(newer),
            "recent": releases[:3], "checked": d.get("checked"), "error": d.get("error")}


def tick():
    """Une fois par jour (appelé par le planificateur) : prévient une seule fois quand une nouvelle version sort."""
    d = common.load_json(common.state("claude-changelog.json"), None) or {"checked": 0}
    if not due(d):
        return

    def work():
        try:
            c = changelog()
            fresh = (common.load_json(common.state("claude-changelog.json"), None) or {}).get("new_models") or []
            if fresh:
                from remote.server import push
                push.notify("Nouveaux modèles Claude", ", ".join(fresh) + " : ajoutés à ClaudyBot.", "/#/reglages", "info")
            latest = c["latest"]
            seen = common.load_json(common.state("claude-changelog-seen.json"), {}) or {}
            if latest and c["behind"] and seen.get("version") != latest:
                common.save_json(common.state("claude-changelog-seen.json"), {"version": latest, "ts": common.iso()})
                from remote.server import push
                push.notify("Claude Code " + latest, "Nouvelle version disponible : voir ce qui change.", "/#/sante", "info")
        except Exception as e:
            from remote.server import logs
            logs.exc("nouveautés", e)
    threading.Thread(target=work, daemon=True).start()
