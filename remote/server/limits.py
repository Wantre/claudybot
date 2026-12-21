"""Usage & limits from Claude Code local data (~/.claude/projects/**/*.jsonl), the way ccusage does it. No credentials, no network.
Exact percentages and reset times come from the CLI (`get_usage`, accounts/usage.py); token counts from local logs.
 - 5-hour session window : block of 5 h starting at the floored hour of the first message after a >5 h gap.
 - weekly / Opus weekly   : rolling 7 days (Anthropic's reset anchor is not in local data) unless config remote.limits.week_reset is set.
 - % of limit             : tokens / limit, where the limit is configured (remote.limits.*_tokens) or, by default, the largest block/week seen locally.
 - cost                   : tokens x public list price (models.price) -> estimated."""
import json, time, datetime as dt, re, collections, pathlib
from . import sessions, models
from core import common

UTC = dt.timezone.utc
_cache = {"t": 0, "v": None}

def _ts(s):
    try:
        return dt.datetime.fromisoformat((s or "").replace("Z", "+00:00")).astimezone(UTC)
    except ValueError:
        return None

def _cost(u, model):
    pi, po = models.price(model); fam = models.family(model)
    got = models.cache_price(model)   # prix publié dans le journal de Claude Code, sinon le multiplicateur de la famille
    cr = got / pi if got is not None and pi else 0.05 if fam in ("opus", "sonnet") and "fable" not in (model or "") else 0.10     # cache-read multiplier (docs)
    return ((u.get("input_tokens") or 0) * pi + (u.get("output_tokens") or 0) * po
            + (u.get("cache_creation_input_tokens") or 0) * pi * 1.25 + (u.get("cache_read_input_tokens") or 0) * pi * cr) / 1e6

def _events(days=45):
    """[(ts, model, usage_dict)] deduplicated by message id + request id; plus limit-hit events."""
    base = sessions.claude_home() / "projects"; cut = time.time() - days * 86400
    ev, seen, hits = [], set(), []
    try:
        files = [f for f in base.glob("*/*.jsonl") if f.stat().st_mtime >= cut]
    except OSError:
        return ev, hits
    for f in files:
        try:
            for ln in f.open(encoding="utf-8", errors="replace"):
                if '"usage"' not in ln and "limit" not in ln:
                    continue
                try:
                    d = json.loads(ln)
                except ValueError:
                    continue
                m = d.get("message") if isinstance(d.get("message"), dict) else {}
                t = _ts(d.get("timestamp"))
                if not t:
                    continue
                if d.get("isApiErrorMessage") or (d.get("type") == "assistant" and not m.get("usage") and "limit" in json.dumps(m.get("content"))[:300].lower()):
                    txt = " ".join(c.get("text", "") for c in (m.get("content") or []) if isinstance(c, dict))
                    if re.search(r"limit", txt, re.I):
                        hits.append((t, txt[:200]))
                    continue
                u = m.get("usage")
                if not isinstance(u, dict):
                    continue
                key = (m.get("id"), d.get("requestId"))
                if key != (None, None):
                    if key in seen:
                        continue
                    seen.add(key)
                ev.append((t, m.get("model") or "", u))
        except OSError:
            continue
    ev.sort(key=lambda x: x[0])
    return ev, sorted(hits)

def _tok(u):
    return (u.get("input_tokens") or 0) + (u.get("output_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0)   # cache reads excluded : they barely count toward limits

def _blocks(ev):
    blocks, cur = [], None
    for t, mdl, u in ev:
        if cur is None or t >= cur["end"] or (t - cur["last"]).total_seconds() >= 5 * 3600:
            st = t.replace(minute=0, second=0, microsecond=0)
            cur = {"start": st, "end": st + dt.timedelta(hours=5), "last": t, "tokens": 0, "cost": 0.0, "msgs": 0}
            blocks.append(cur)
        cur["last"] = t; cur["tokens"] += _tok(u); cur["cost"] += _cost(u, mdl); cur["msgs"] += 1
    return blocks

def _statusline():
    """Exact data if the user's statusline script dumped Claude Code's JSON (rate_limits) into state/statusline.json."""
    try:
        f = common.state("statusline.json"); d = json.loads(f.read_text(encoding="utf-8"))
        if time.time() - f.stat().st_mtime > 900:
            return None
        return d.get("rate_limits") or d.get("rateLimits")
    except Exception:
        return None

def compute(now=None):
    live = now is None
    if live and _cache["v"] and time.time() - _cache["t"] < 20:
        return _cache["v"]
    now = now or dt.datetime.now(UTC)
    ev, hits = _events(); cfg = (common.config().get("remote", {}) or {}).get("limits", {}) or {}
    blocks = _blocks(ev)
    active = blocks[-1] if blocks and blocks[-1]["end"] > now else None
    past = blocks[:-1] if active else blocks     # complete blocks only: the active one is what we measure
    max_block = max([b["tokens"] for b in past] or [0])
    s_lim = cfg.get("session_tokens") or None
    sess = {"active": bool(active), "estimated": True, "limit_tokens": s_lim, "limit_source": "config" if s_lim else None}
    if active:
        sess.update(start=active["start"].isoformat(), end=active["end"].isoformat(), remaining_s=int((active["end"] - now).total_seconds()),
                    tokens=active["tokens"], cost=round(active["cost"], 4), msgs=active["msgs"],
                    pct=round(min(100, 100 * active["tokens"] / s_lim), 1) if s_lim else None)
    # weekly
    wk_cut = now - dt.timedelta(days=7); wt = ot = 0; wc = oc = 0.0; wlast = None
    for t, mdl, u in ev:
        if t >= wk_cut:
            wt += _tok(u); wc += _cost(u, mdl)
            if models.family(mdl) == "opus":
                ot += _tok(u); oc += _cost(u, mdl)
    weeks = collections.Counter(); wopus = collections.Counter()
    for t, mdl, u in ev:   # rolling-week maxima over the data we have (coarse: calendar weeks)
        k = t.isocalendar()[:2]; weeks[k] += _tok(u)
        if models.family(mdl) == "opus":
            wopus[k] += _tok(u)
    w_lim = cfg.get("week_tokens") or None
    o_lim = cfg.get("opus_week_tokens") or None
    oldest = ev[0][0] if ev else None
    week = {"estimated": True, "tokens": wt, "cost": round(wc, 4), "limit_tokens": w_lim, "pct": round(min(100, 100 * wt / w_lim), 1) if w_lim else None,
            "window": "7 jours glissants", "data_since": oldest.isoformat() if oldest else None,
            "limit_source": "config" if w_lim else None}
    opus = {"applies": ot > 0 or bool(o_lim), "estimated": True, "tokens": ot, "cost": round(oc, 4), "limit_tokens": o_lim,
            "pct": round(min(100, 100 * ot / o_lim), 1) if o_lim else None, "window": "7 jours glissants"}
    # per day (14 days, Europe/Paris-agnostic: local date of the box)
    local = dt.datetime.now().astimezone().tzinfo
    days = collections.OrderedDict()
    for i in range(13, -1, -1):
        d = (now.astimezone(local) - dt.timedelta(days=i)).date().isoformat(); days[d] = {"date": d, "tokens": 0, "input": 0, "output": 0, "cache": 0, "cost": 0.0, "msgs": 0}
    bym = collections.defaultdict(lambda: [0, 0.0])
    for t, mdl, u in ev:
        d = t.astimezone(local).date().isoformat()
        if d in days:
            x = days[d]; x["input"] += u.get("input_tokens") or 0; x["output"] += u.get("output_tokens") or 0
            x["cache"] += (u.get("cache_creation_input_tokens") or 0) + (u.get("cache_read_input_tokens") or 0); x["tokens"] = x["input"] + x["output"] + x["cache"]
            x["cost"] += _cost(u, mdl); x["msgs"] += 1
        if t >= wk_cut:
            f = models.family(mdl); bym[f][0] += _tok(u); bym[f][1] += _cost(u, mdl)
    for x in days.values():
        x["cost"] = round(x["cost"], 4)
    hit = None
    if hits:
        t, txt = hits[-1]; m = re.search(r"\|(\d{9,10})", txt)
        hit = {"at": t.isoformat(), "text": txt, "resets_at": dt.datetime.fromtimestamp(int(m.group(1)), UTC).isoformat() if m else None}
        if now - t > dt.timedelta(days=2):
            hit = None
    out = {"now": now.isoformat(), "session": sess, "week": week, "opus_week": opus, "days": list(days.values()),
           "by_model": [{"family": k, "tokens": v[0], "cost": round(v[1], 4)} for k, v in sorted(bym.items(), key=lambda kv: -kv[1][0])],
           "limit_hit": hit, "exact": None, "source": "jsonl local (~/.claude/projects)", "events": len(ev),
           "note": ""}
    out["note"] = "Pourcentages et heures de réinitialisation : valeurs exactes du compte Claude (les mêmes que /usage), lues par le CLI. Jetons : journaux locaux de Claude Code. Coût : équivalent au tarif API public, à titre indicatif."
    cur = {}
    try:
        from remote.server.accounts import usage as _usage, pick as _pick
        cur = _pick() or {}
        ex = _usage.of(cur.get("id") or _usage.SYSTEM_ID) if cur.get("kind") != "apikey" else {"error": "clé API", "api": True}
    except Exception as e:   # never break the screen
        ex = {"error": type(e).__name__}
    out["account"] = {"id": cur.get("id"), "label": cur.get("label"), "subscription": (ex or {}).get("subscription")} if cur else None
    W = (ex or {}).get("windows") or {}
    if W:
        out["exact"] = ex; out["source"] = "Claude Code (/usage) + journaux locaux"
        five, seven = W.get("five_hour"), W.get("seven_day")
        if five:
            end = _ts(five["resets_at"]) if five.get("resets_at") else None
            sess.update(estimated=False, pct=five["pct"], limit_source="Claude", active=True); sess.setdefault("tokens", 0); sess.setdefault("msgs", 0); sess.setdefault("cost", 0)
            if end:
                sess.update(end=end.isoformat(), remaining_s=max(0, int((end - now).total_seconds())))
        if seven:
            end = _ts(seven["resets_at"]) if seven.get("resets_at") else None
            week.update(estimated=False, pct=seven["pct"], limit_source="Claude", resets_at=end.isoformat() if end else None, window="semaine du compte")
        for k in ("seven_day_opus", "seven_day_sonnet"):
            if W.get(k):
                o = W[k]; end = _ts(o["resets_at"]) if o.get("resets_at") else None
                opus.update(applies=True, estimated=False, pct=o["pct"], label=o["label"], resets_at=end.isoformat() if end else None, window="semaine du compte")
                break
        else:
            opus["applies"] = False   # this plan has no separate model cap: the weekly window covers every model
    else:
        out["exact_error"] = (ex or {}).get("error") or "indisponible"
        sess["pct"] = None; week["pct"] = None; opus["pct"] = None
    if live:
        _cache.update(t=time.time(), v=out)
    return out
