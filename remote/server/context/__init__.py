"""Context window like Claude: show usage, pick the auto-compact window (Auto / 200K / 400K / 1M …), suggest one.
Facts (code.claude.com/docs/en/model-config, read 2026-12-09):
- 1M native window: Fable models, Sonnet 5+, Haiku 5.5, Opus 4.7+. Opus 4.6 / Sonnet 4.6 reach 1M only with `[1m]`
  (Opus 4.6 [1m] included on Max/Ultra/Team/Enterprise, usage credits on Pro; Sonnet 4.6 [1m] usage credits on every plan).
  Haiku 4.5 / Opus 4.5: 200K.
- `auto` = window tuned by Anthropic: 400K on 1M models (compaction at ~367K), so long sessions cost less.
- `--autocompact <auto|tokens>` (min 100k, capped at the model window); compaction runs ~33K before the window.
ClaudyBot passes `--autocompact` per turn (never edits ~/.claude/settings.json)."""
import json, re
from core import common

def _f():
    return common.state("claudybot-context.json")

def load():
    d = common.load_json(_f(), None) or {}
    d.setdefault("default", "auto"); d.setdefault("sessions", {}); d.setdefault("auto_suggest", True)
    return d

NATIVE_1M = re.compile(r"fable|sonnet-5|sonnet-[6-9]|haiku-5|opus-4-[7-9]|opus-[5-9]")
OPT_1M_SUFFIX = re.compile(r"opus-4-6|sonnet-4-6")

def window(model, plan="unknown"):
    """(window_tokens, how) for a model id/alias on a plan."""
    m = (model or "").lower()
    if "[1m]" in m:
        return 1_000_000, "variante [1m]"
    if m in ("fable", "opus", "sonnet", "haiku", "best", "auto", "", "default", "opusplan"):
        return 1_000_000, "alias -> modèle actuel (1M natif)"
    if NATIVE_1M.search(m):
        return 1_000_000, "1M natif"
    return 200_000, "200K"

def one_m_variant(model, plan):
    """Is a `[1m]` variant available (and included) for an older model on this plan?"""
    m = (model or "").lower()
    if "opus-4-6" in m:
        return {"available": True, "included": plan in ("max", "ultra", "team", "enterprise", "api"), "model": "claude-opus-4-6[1m]"}
    if "sonnet-4-6" in m:
        return {"available": True, "included": plan == "api", "model": "claude-sonnet-4-6[1m]"}
    return None

SIZES = [100_000, 200_000, 300_000, 400_000, 600_000, 800_000, 1_000_000]

def label(n):
    return "Auto" if n == "auto" else (f"{n // 1_000_000}M" if n >= 1_000_000 and n % 1_000_000 == 0 else f"{n // 1000}K")

def options(model, plan="unknown"):
    w, how = window(model, plan)
    opts = [{"value": "auto", "label": "Auto", "desc": "Réglage par défaut de Claude Code pour ce modèle (valeur exacte affichée dans la jauge)"}]
    for n in SIZES:
        if n <= w:
            opts.append({"value": str(n), "label": label(n), "compacts_at": max(n - 33_000, 67_000),
                         "desc": {200_000: "Économe : idéal sur Pro", 400_000: "Équilibré", 1_000_000: "Tout le contexte : longues sessions, coûte plus"}.get(n, "")})
    v = one_m_variant(model, plan)
    return {"model": model, "plan": plan, "window": w, "window_label": label(w), "how": how, "options": opts, "one_m_variant": v}

def normalize(value, model, plan="unknown"):
    if value in (None, "", "auto"):
        return "auto"
    v = str(value).strip().lower().replace(" ", "")
    m = re.fullmatch(r"(\d+(?:\.\d+)?)([km]?)", v)
    if not m:
        raise ValueError("taille de contexte invalide")
    n = int(float(m.group(1)) * {"": 1, "k": 1000, "m": 1_000_000}[m.group(2)])
    if n < 100_000:
        raise ValueError("minimum 100K")
    return str(min(n, window(model, plan)[0]))

def get_for(session_id):
    d = load()
    return d["sessions"].get(session_id or "", d["default"])

def set_for(session_id, value, model=None, plan="unknown"):
    d = load(); v = normalize(value, model, plan)
    old = d["sessions"].get(session_id) if session_id else d["default"]
    if session_id:
        d["sessions"][session_id] = v
    else:
        d["default"] = v
    common.save_json(_f(), d)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "context-window", "session": session_id, "value": v, "undo": old})
    return v

def cli_args(session_id, model, plan="unknown"):
    v = get_for(session_id)
    try:
        v = normalize(v, model, plan)
    except ValueError:
        v = "auto"
    return [] if v == "auto" else ["--autocompact", v]

def usage(session_id):
    """Current context size of a session = last assistant turn's input + cache tokens (what the next request will send)."""
    from remote.server import sessions
    f = sessions.find_file(session_id)
    if not f:
        return None
    last, model, compactions, turns = None, None, 0, 0
    with open(f, encoding="utf-8", errors="replace") as h:
        for line in h:
            if '"usage"' not in line and "compact" not in line:
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if d.get("type") == "system" and d.get("subtype") == "compact_boundary" or d.get("isCompactSummary"):
                compactions += 1
            m = d.get("message") if isinstance(d.get("message"), dict) else {}
            u = m.get("usage")
            if d.get("type") == "assistant" and isinstance(u, dict) and not d.get("isSidechain") and m.get("model") != "imported":
                last = u; model = m.get("model") or model; turns += 1
    if not last:
        return {"session_id": session_id, "tokens": 0, "model": model, "turns": 0, "compactions": compactions}
    tok = (last.get("input_tokens") or 0) + (last.get("cache_read_input_tokens") or 0) + (last.get("cache_creation_input_tokens") or 0) + (last.get("output_tokens") or 0)
    return {"session_id": session_id, "tokens": tok, "model": model, "turns": turns, "compactions": compactions}

def view(session_id, model=None, plan="unknown"):
    u = usage(session_id) or {"tokens": 0, "model": model}
    mdl = model or u.get("model") or "sonnet"
    o = options(mdl, plan); setting = get_for(session_id)
    win = o["window"]
    eff = win if setting == "auto" and win < 1_000_000 else (400_000 if setting == "auto" else min(int(setting), win))
    at = max(eff - 33_000, 67_000)
    out = dict(o, session_id=session_id, setting=setting, effective=eff, effective_label=label(eff), compacts_at=at,
               tokens=u.get("tokens", 0), pct_window=round(100 * u.get("tokens", 0) / win, 1),
               pct_compact=round(min(100, 100 * u.get("tokens", 0) / at), 1), compactions=u.get("compactions", 0),
               turns=u.get("turns", 0))
    out["suggestion"] = suggest(out, plan)
    return out

def suggest(v, plan):
    """Auto mode: suggest a window from consumption and plan."""
    t, w = v["tokens"], v["window"]
    if plan == "pro" and v["setting"] != "200000" and w >= 400_000:
        return {"value": "200000", "label": "200K", "why": "Abonnement Pro : une fenêtre plus petite fait durer votre limite 5 h et hebdo."}
    if t > 300_000 and w >= 1_000_000 and plan in ("ultra", "api") and v["setting"] != "1000000":
        return {"value": "1000000", "label": "1M", "why": "Conversation très longue sur un abonnement large : gardez tout le contexte."}
    if v.get("compactions", 0) >= 3 and w >= 1_000_000 and v["setting"] in ("auto", "200000", "400000"):
        return {"value": "600000", "label": "600K", "why": f"Déjà {v['compactions']} compactages : un peu plus de place évite de perdre des détails."}
    if t < 60_000 and v["setting"] not in ("auto",):
        return {"value": "auto", "label": "Auto", "why": "Conversation courte : Auto suffit."}
    return None
