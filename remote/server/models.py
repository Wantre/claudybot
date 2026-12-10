"""Model catalog for the picker: families + exact model IDs of the Claude lineup (source: Anthropic models overview, Dec 2026).
Claude Code accepts either an alias (haiku / sonnet / opus) or a full model ID with --model. Nothing here talks to the network:
the catalog is static, enriched with what THIS install really uses (recent jsonl usage + the `model` of ~/.claude/settings.json)."""
import json, os, re, pathlib, time
from . import sessions

# (id, family, label, context, $in/MTok, $out/MTok, status)
_M = [
    ("claude-fable-5-2", "fable", "Fable 5.2", "1M", 8, 40, "current"),
    ("claude-opus-5-5", "opus", "Opus 5.5", "1M", 4, 20, "current"),
    ("claude-sonnet-5-5", "sonnet", "Sonnet 5.5", "1M", 2, 10, "current"),
    ("claude-haiku-5-5", "haiku", "Haiku 5.5", "1M", 0.10, 0.50, "current"),
    ("claude-fable-5-1", "fable", "Fable 5.1", "1M", 10, 50, "older"),
    ("claude-fable-5", "fable", "Fable 5", "1M", 10, 50, "older"),
    ("claude-opus-5", "opus", "Opus 5", "1M", 5, 25, "older"),
    ("claude-opus-4-8", "opus", "Opus 4.8", "1M", 5, 25, "older"),
    ("claude-opus-4-7", "opus", "Opus 4.7", "1M", 5, 25, "older"),
    ("claude-opus-4-6", "opus", "Opus 4.6", "1M", 5, 25, "older"),
    ("claude-opus-4-5", "opus", "Opus 4.5", "200K", 5, 25, "older"),
    ("claude-sonnet-5", "sonnet", "Sonnet 5", "1M", 2, 10, "older"),
    ("claude-sonnet-4-6", "sonnet", "Sonnet 4.6", "1M", 3, 15, "older"),
    ("claude-haiku-4-5", "haiku", "Haiku 4.5", "200K", 1, 5, "older"),
]
FAMILY_PRICE = {"fable": (8, 40), "opus": (4, 20), "sonnet": (2, 10), "haiku": (0.10, 0.50)}
ALIASES = ("auto", "haiku", "sonnet", "opus", "fable")
_ID = re.compile(r"^claude-[a-z0-9-]{3,40}$")
_SNAP = re.compile(r"-\d{8}$")   # dated snapshot suffix : claude-opus-4-5-20251101

def base_id(mid):
    return _SNAP.sub("", mid or "")

def family(model):
    m = (model or "").lower()
    for f in ("fable", "opus", "sonnet", "haiku"):
        if f in m:
            return f
    return "sonnet"

def price(model):
    """($/MTok in, $/MTok out) for an exact or dated ID (claude-opus-5-5-20260101 -> claude-opus-5-5)."""
    m = (model or "").lower()
    best = None
    for mid, _f, _l, _c, pi, po, _s in _M:
        if base_id(m) == mid:
            best = (mid, pi, po)
    return (best[1], best[2]) if best else FAMILY_PRICE[family(m)]

def valid(model):
    """Accepted values for /api/chat: alias, catalog ID, or a plausible claude-* ID (new releases work without an update)."""
    return bool(model) and (model in ALIASES or bool(_ID.match(model)))

def _claude_default():
    try:
        s = json.loads((sessions.claude_home() / "settings.json").read_text(encoding="utf-8"))
        return s.get("model") if isinstance(s.get("model"), str) else None
    except Exception:
        return None

def _recent(limit_files=40):
    """Exact model IDs this install really used lately (from the jsonl): {id: last_ts}."""
    seen = {}
    base = sessions.claude_home() / "projects"
    try:
        files = sorted(base.glob("*/*.jsonl"), key=lambda f: f.stat().st_mtime, reverse=True)[:limit_files]
    except OSError:
        return seen
    for f in files:
        try:
            for ln in f.open(encoding="utf-8", errors="replace"):
                if '"model"' not in ln:
                    continue
                try:
                    d = json.loads(ln)
                except ValueError:
                    continue
                mid = (d.get("message") or {}).get("model") if isinstance(d.get("message"), dict) else None
                if mid and mid.startswith("claude-"):
                    seen[mid] = max(seen.get(mid, ""), d.get("timestamp") or "")
        except OSError:
            continue
    return seen

_cache = {"t": 0, "v": None}
def catalog():
    if _cache["v"] and time.time() - _cache["t"] < 60:
        return _cache["v"]
    rec = _recent()
    known = {m[0] for m in _M}
    out = [{"id": i, "family": f, "label": l, "context": c, "in": pi, "out": po, "status": s, "recent": rec.get(i) or next((v for k, v in rec.items() if base_id(k) == i), None)}
           for i, f, l, c, pi, po, s in _M]
    for mid, ts in rec.items():   # IDs used here but unknown to the static catalog (e.g. dated snapshots, new releases)
        if base_id(mid) not in known:
            out.append({"id": mid, "family": family(mid), "label": mid.replace("claude-", "").replace("-", " ").title(), "context": None,
                        "in": price(mid)[0], "out": price(mid)[1], "status": "seen", "recent": ts})
    v = {"models": out, "families": [{"id": "auto", "label": "Auto"}, {"id": "haiku", "label": "Haiku", "alias": True}, {"id": "sonnet", "label": "Sonnet", "alias": True},
                                      {"id": "opus", "label": "Opus", "alias": True}, {"id": "fable", "label": "Fable", "alias": True}],
         "claude_default": _claude_default(), "source": "docs.claude.com/models (statique) + usage local"}
    _cache.update(t=time.time(), v=v)
    return v
