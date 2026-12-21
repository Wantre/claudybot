"""Model catalog for the picker: families + exact model IDs of the Claude lineup (source: Anthropic models overview, Dec 2026).
Claude Code accepts either an alias (haiku / sonnet / opus) or a full model ID with --model. The static list below is only the
starting point: health.refresh() hands the published Claude Code changelog to learn(), which adds the models it announces (2.33.2),
and the catalog is enriched with what THIS install really uses (recent jsonl usage + the `model` of ~/.claude/settings.json).
"current" / "older" is computed: the highest version of each family is the current one."""
import json, os, re, pathlib, threading, time
from core import common
from . import sessions

# (id, family, label, context, $in/MTok, $out/MTok, status d'origine : recalculé par rows())
_M = [
    ("claude-fable-5-2", "fable", "Fable 5.2", "1M", 8, 40, "current"),
    ("claude-opus-5-6", "opus", "Opus 5.6", "1M", 4, 20, "current"),
    ("claude-sonnet-5-6", "sonnet", "Sonnet 5.6", "1M", 2, 10, "current"),
    ("claude-haiku-5-5", "haiku", "Haiku 5.5", "1M", 0.10, 0.50, "current"),
    ("claude-fable-5-1", "fable", "Fable 5.1", "1M", 10, 50, "older"),
    ("claude-fable-5", "fable", "Fable 5", "1M", 10, 50, "older"),
    ("claude-opus-5-5", "opus", "Opus 5.5", "1M", 4, 20, "older"),
    ("claude-opus-5", "opus", "Opus 5", "1M", 5, 25, "older"),
    ("claude-opus-4-8", "opus", "Opus 4.8", "1M", 5, 25, "older"),
    ("claude-opus-4-7", "opus", "Opus 4.7", "1M", 5, 25, "older"),
    ("claude-opus-4-6", "opus", "Opus 4.6", "1M", 5, 25, "older"),
    ("claude-opus-4-5", "opus", "Opus 4.5", "200K", 5, 25, "older"),
    ("claude-sonnet-5-5", "sonnet", "Sonnet 5.5", "1M", 2, 10, "older"),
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

# ------------------------------------------------------------------ modèles appris du journal de Claude Code (2.33.2)
# « Added Claude Opus 5.6 (`claude-opus-5-6`), now the default Opus model … — 1M context, $4/$20 per Mtok with $0.20/Mtok cache reads »
_NEWS = re.compile(r"^\s*[-*]\s+(?:Added|Introducing)\s+Claude\s+([A-Z][a-z]{2,15})\s+(\d{1,2}(?:\.\d{1,2})?)\s+\(`(claude-[a-z]+-\d+(?:-\d+)?)`\)(.*)$")
_VER = re.compile(r"^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?$")
FRESH = 5   # première lecture : seuls les modèles des 5 dernières versions comptent comme « nouveaux »
_mem = {"m": None, "v": None}

def _file():
    return common.state("claude-models.json")

def ver(mid):
    """claude-opus-5-6 -> ("opus", (5, 6)) ; None si l'identifiant n'a pas cette forme."""
    m = _VER.match(base_id(mid))
    return (m.group(1), (int(m.group(2)), int(m.group(3) or 0))) if m else None

def parse_news(text):
    """Modèles annoncés, du plus récent au plus ancien. Une ligne incohérente est ignorée : rien n'est deviné."""
    out, since, rank = [], None, -1
    for line in text.splitlines():
        h = re.match(r"^##\s+v?(\d+\.\d+\.\d+)", line)
        if h:
            since = h.group(1); rank += 1
            continue
        m = _NEWS.match(line)
        if not m or not since:
            continue
        name, num, mid, rest = m.groups()
        if mid != f"claude-{name.lower()}-{num.replace('.', '-')}":
            continue
        ctx = re.search(r"\b(\d+(?:\.\d+)?[MK])\b[ -](?:token )?context", rest)
        pr = re.search(r"(?<!fast mode at )\$(\d+(?:\.\d+)?)/\$(\d+(?:\.\d+)?) per Mtok", rest)
        cr = re.search(r"\$(\d+(?:\.\d+)?)/Mtok cache reads", rest)
        out.append({"id": mid, "family": name.lower(), "label": f"{name} {num}", "context": ctx.group(1) if ctx else None,
                    "in": float(pr.group(1)) if pr else None, "out": float(pr.group(2)) if pr else None,
                    "cache": float(cr.group(1)) if cr else None, "since": since, "rank": rank})
    return out

def learned():
    """{"models": [...], "moves": {ancien: {"to": nouveau, "at": ms}}}, relu seulement quand le fichier change."""
    try:
        k = _file().stat().st_mtime_ns
    except OSError:
        return {"models": [], "moves": {}}
    if _mem["m"] != k:
        d = common.load_json(_file(), None) or {}
        _mem.update(m=k, v={"models": d.get("models") or [], "moves": d.get("moves") or {}})
    return _mem["v"]

def learn(text):
    """Reçoit le journal complet. Rend les modèles nouveaux pour ce PC. Un modèle disparu du journal reste connu."""
    news = parse_news(text)
    if not news:
        return []
    first = not _file().exists()
    d = {"models": list(learned()["models"]), "moves": dict(learned()["moves"])}
    had = {m["id"] for m in d["models"]}
    fresh = [m for m in news if m["id"] not in had and (not first or m["rank"] < FRESH)]
    d["models"] = [{k: v for k, v in m.items() if k != "rank"} for m in news] + [m for m in d["models"] if m["id"] not in {n["id"] for n in news}]
    ids = {m[0] for m in _M} | {m["id"] for m in d["models"]}
    for m in fresh:   # comme Claude Code : un choix fait sur la version d'avant passe à la nouvelle, une fois
        fam, v = ver(m["id"])
        same = sorted((ver(i)[1], i) for i in ids if ver(i) and ver(i)[0] == fam)
        if same[-1][1] == m["id"] and len(same) > 1:
            d["moves"][same[-2][1]] = {"to": m["id"], "at": int(time.time() * 1000)}
    common.save_json(_file(), dict(d, ts=time.time()))
    _cache.update(t=0, v=None)
    return fresh

def rows():
    """Liste de base + modèles appris, statut recalculé, triée : les versions actuelles d'abord."""
    got = {i: {"id": i, "family": f, "label": l, "context": c, "in": pi, "out": po, "cache": None, "since": None} for i, f, l, c, pi, po, _s in _M}
    for m in learned()["models"]:
        x = got.get(m["id"])
        if x:   # la liste de base garde ses valeurs ; le journal ajoute la version requise et le prix du cache
            x.update(since=m.get("since"), cache=m.get("cache"))
        else:
            pi, po = (m["in"], m["out"]) if m.get("in") is not None else FAMILY_PRICE[family(m["id"])]
            got[m["id"]] = {"id": m["id"], "family": m["family"], "label": m["label"], "context": m.get("context"), "in": pi, "out": po,
                            "cache": m.get("cache"), "since": m.get("since")}
    top = {}
    for i in got:
        f, v = ver(i)
        top[f] = max(top.get(f, (0, 0)), v)
    for i, x in got.items():
        f, v = ver(i)
        x["status"] = "current" if v == top[f] else "older"
    order = {f: n for n, f in enumerate(("fable", "opus", "sonnet", "haiku"))}
    return sorted(got.values(), key=lambda x: (x["status"] != "current", order.get(x["family"], 9), tuple(-n for n in ver(x["id"])[1])))

def family(model):
    m = (model or "").lower()
    for f in ("fable", "opus", "sonnet", "haiku"):
        if f in m:
            return f
    return "sonnet"

def price(model):
    """($/MTok in, $/MTok out) for an exact or dated ID (claude-opus-5-5-20260101 -> claude-opus-5-5)."""
    b = base_id((model or "").lower())
    for i, _f, _l, _c, pi, po, _s in _M:
        if i == b:
            return pi, po
    for m in learned()["models"]:
        if m["id"] == b and m.get("in") is not None:
            return m["in"], m["out"]
    return FAMILY_PRICE[family(b)]

def cache_price(model):
    """$/MTok de lecture du cache annoncé dans le journal, ou None."""
    b = base_id((model or "").lower())
    return next((m.get("cache") for m in learned()["models"] if m["id"] == b), None)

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
    from . import health
    mine = health.known_version()
    num = lambda s: tuple(int(x) for x in re.findall(r"\d+", s or "")[:3])
    out = rows()
    known = {x["id"] for x in out}
    for x in out:
        x["recent"] = rec.get(x["id"]) or next((v for k, v in rec.items() if base_id(k) == x["id"]), None)
        x["ready"] = not (mine and x["since"]) or num(mine) >= num(x["since"])   # faux : le Claude Code de ce PC est plus ancien que ce modèle
    ready = {x["id"] for x in out if x["ready"]}
    latest = {}
    for x in sorted(out, key=lambda x: ver(x["id"])[1]):   # ce que donne l'alias « opus », « sonnet »… ici
        if x["ready"]:
            latest[x["family"]] = {"id": x["id"], "label": x["label"]}
    moves = {k: m for k, m in learned()["moves"].items() if mine and m.get("to") in ready}
    for mid, ts in rec.items():   # IDs used here but unknown to the static catalog (e.g. dated snapshots, new releases)
        if base_id(mid) not in known:
            out.append({"id": mid, "family": family(mid), "label": mid.replace("claude-", "").replace("-", " ").title(), "context": None,
                        "in": price(mid)[0], "out": price(mid)[1], "status": "seen", "recent": ts})
    v = {"models": out, "families": [{"id": "auto", "label": "Auto"}, {"id": "haiku", "label": "Haiku", "alias": True}, {"id": "sonnet", "label": "Sonnet", "alias": True},
                                      {"id": "opus", "label": "Opus", "alias": True}, {"id": "fable", "label": "Fable", "alias": True}],
         "claude_default": _claude_default(), "latest": latest, "moves": moves, "claude": mine,
         "source": "nouveautés de Claude Code + usage local"}
    _cache.update(t=time.time(), v=v)
    return v
