"""Où part le quota (2.19) : par projet (toutes les conversations du PC), par agent et par routine (tours lancés par
ClaudyBot), puis la trace des derniers tours (outils, durée, coût). Les montants sont des équivalents API, pas une facture."""
import datetime as dt, json, re, time
from core import common, routines as R
from remote.server import limits, quota, sessions

UTC = dt.timezone.utc
_cache = {}


def _folder(cwd):
    return re.split(r"[\\/]", str(cwd or "").rstrip("\\/"))[-1] or "?"


def _projects(since):
    base = sessions.claude_home() / "projects"
    seen, out = set(), {}
    try:
        files = [f for f in base.glob("*/*.jsonl") if f.stat().st_mtime >= since.timestamp()]
    except OSError:
        return []
    for f in files:
        cwd = None
        try:
            lines = f.open(encoding="utf-8", errors="replace")
        except OSError:
            continue
        with lines:
            for ln in lines:
                if '"usage"' not in ln and (cwd or '"cwd"' not in ln):
                    continue
                try:
                    d = json.loads(ln)
                except ValueError:
                    continue
                cwd = cwd or d.get("cwd")
                m = d.get("message") if isinstance(d.get("message"), dict) else {}
                u, t = m.get("usage"), limits._ts(d.get("timestamp"))
                if not isinstance(u, dict) or not t or t < since:
                    continue
                key = (m.get("id"), d.get("requestId"))
                if key != (None, None):
                    if key in seen:
                        continue
                    seen.add(key)
                x = out.setdefault(f.parent.name, {"id": f.parent.name, "cwd": None, "cost": 0.0, "tokens": 0, "sessions": set()})
                x["cost"] += limits._cost(u, m.get("model") or "")
                x["tokens"] += limits._tok(u)
                x["sessions"].add(f.stem)
        if f.parent.name in out and cwd:
            out[f.parent.name]["cwd"] = cwd
    return sorted(({"name": _folder(x["cwd"]) if x["cwd"] else x["id"], "cost": round(x["cost"], 4), "tokens": x["tokens"], "sessions": len(x["sessions"])}
                   for x in out.values()), key=lambda x: -x["cost"])[:20]


def _recent(path, since, limit=4000):
    out = []
    for d in common.read_jsonl(common.state(path), limit):
        t = limits._ts(d.get("ts"))
        if t and t >= since:
            out.append(d)
    return out


def _agents(runs):
    out = {}
    for r in runs:
        x = out.setdefault(r.get("agent") or "Claude", {"name": r.get("agent") or "Claude", "turns": 0, "secs": 0, "cost": 0.0, "tokens": 0})
        x["turns"] += 1
        x["secs"] += r.get("secs") or 0
        x["cost"] += r.get("cost") or 0
        x["tokens"] += r.get("tokens") or 0
    return sorted(({**x, "cost": round(x["cost"], 4)} for x in out.values()), key=lambda x: (-x["cost"], -x["turns"]))[:20]


def _routines(since):
    names = {r["id"]: r.get("name") or r["id"] for r in R.load_all()}
    out = {}
    for r in _recent("runs.jsonl", since):
        rid = str(r.get("routine") or "").split(":")[0]
        if not rid or rid.startswith("_"):
            continue
        x = out.setdefault(rid, {"id": rid, "name": names.get(rid, rid), "turns": 0, "failed": 0, "cost": 0.0})
        x["turns"] += 1
        x["failed"] += 0 if r.get("ok", True) else 1
        x["cost"] += r.get("usd") or 0
    return sorted(({**x, "cost": round(x["cost"], 4)} for x in out.values()), key=lambda x: -x["cost"])[:20]


def _trace(runs):
    return [{"ts": r.get("ts"), "session": r.get("session"), "agent": r.get("agent"), "model": r.get("model"), "folder": _folder(r.get("cwd")),
             "secs": r.get("secs"), "cost": r.get("cost"), "tokens": r.get("tokens"), "tools": r.get("tools") or {}, "limit": bool(r.get("limit")),
             "ok": not r.get("limit") and not r.get("rc"), "cancelled": bool(r.get("cancelled")), "auto_note": r.get("auto_note")}
            for r in reversed(runs[-40:])]


def compute(days=7):
    days = max(1, min(int(days), 31))
    stamp = tuple(f.stat().st_mtime_ns if f.exists() else 0 for f in (common.state("remote-runs.jsonl"), common.state("runs.jsonl")))
    c = _cache.get(days)
    if c and time.time() - c[0] < 30 and c[2] == stamp:   # un tour qui vient de finir apparaît tout de suite
        out = c[1]
    else:
        since = dt.datetime.now(UTC) - dt.timedelta(days=days)
        runs = _recent("remote-runs.jsonl", since)
        projects = _projects(since)
        out = {"days": days, "total": round(sum(p["cost"] for p in projects), 4), "projects": projects, "agents": _agents(runs),
               "routines": _routines(since), "turns": _trace(runs)}
        _cache[days] = (time.time(), out, stamp)
    data = quota.cached()
    return {**out, "forecast": quota.forecast(data), "auto_quota": quota.enabled(), "quota_known": bool(data.get("windows"))}
