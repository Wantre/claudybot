"""Exact plan usage per account, straight from the Claude Code CLI (same source as its /usage screen).

How: the CLI is started in stream-json control mode with the account's own environment, then asked
`initialize` and `get_usage` (control requests of the Agent SDK protocol). No prompt is sent, nothing is billed,
and ClaudyBot never reads a token: the CLI uses its own sign-in. Pushed `rate_limit_event` messages seen during
turns (runs.py) refresh the cache between two reads.

Returned per account: subscription type, five_hour / seven_day / seven_day_opus / seven_day_sonnet windows
({pct, resets_at}), extra usage (credits) when enabled. Values are the server's, never estimated."""
import json, subprocess, threading, time, datetime as dt

from . import get, load, unseal, release, _claude_env, SYSTEM_ID

TTL = 90             # seconds between two real reads of the same account
_cache = {}          # aid -> (t, data)
_lock = threading.Lock()
WINDOWS = ("five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet")
LABELS = {"five_hour": "Session (5 h)", "seven_day": "Semaine (tous modèles)", "seven_day_opus": "Semaine Opus", "seven_day_sonnet": "Semaine Sonnet"}


def _win(v):
    if not isinstance(v, dict):
        return None
    pct = v.get("utilization_precise", v.get("utilization"))
    if pct is None:
        return None
    pct = float(pct)
    if pct <= 1.0 and v.get("utilization_precise") is None and isinstance(v.get("utilization"), float):
        pct *= 100   # older CLIs report a 0..1 ratio
    return {"pct": round(pct, 1), "resets_at": v.get("resets_at"), "locked": v.get("locked_reason")}


def parse(resp):
    """Normalize a get_usage response (or None)."""
    if not isinstance(resp, dict):
        return None
    rl = resp.get("rate_limits") if resp.get("rate_limits_available") else None
    out = {"subscription": resp.get("subscription_type"), "available": bool(rl), "read_at": dt.datetime.now(dt.timezone.utc).isoformat(),
           "windows": {}, "extra": None}
    if isinstance(rl, dict):
        for k in WINDOWS:
            w = _win(rl.get(k))
            if w:
                w["label"] = LABELS[k]; out["windows"][k] = w
        ex = rl.get("extra_usage")
        if isinstance(ex, dict) and ex.get("is_enabled"):
            out["extra"] = {k: ex.get(k) for k in ("monthly_limit", "used_credits", "utilization", "currency", "decimal_places")}
    return out


def control(acct, request, args=(), cwd=None, timeout=30):
    """Ask the CLI one control request (Agent SDK protocol) in the account's environment, without sending any prompt.
    Returns (response_dict, None) or (None, error_text)."""
    from core import runner
    env = _claude_env(acct)
    if env is None:
        return None, "secret absent"
    if acct["kind"] == "login":
        unseal(acct)
    p = None
    try:
        p = subprocess.Popen([*runner.claude_argv(), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", *args],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, cwd=cwd or None,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        got = {}

        def rd():
            for line in p.stdout:
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                if o.get("type") == "control_response":
                    r = o.get("response") or {}
                    got[r.get("request_id")] = r
        threading.Thread(target=rd, daemon=True).start()

        def send(o):
            p.stdin.write((json.dumps(o) + "\n").encode()); p.stdin.flush()
        send({"type": "control_request", "request_id": "cb-init", "request": {"subtype": "initialize"}})
        t0 = time.time()
        while "cb-init" not in got and time.time() - t0 < timeout:
            time.sleep(.1)
        send({"type": "control_request", "request_id": "cb-q", "request": request})
        while "cb-q" not in got and time.time() - t0 < timeout:
            time.sleep(.1)
        r = got.get("cb-q")
        if not r:
            return None, "le CLI n'a pas répondu"
        if r.get("subtype") != "success":
            return None, str(r.get("error") or "lecture refusée")[:200]
        return r.get("response") or {}, None
    except OSError as e:
        return None, type(e).__name__
    finally:
        if p:
            try:
                p.kill()
            except OSError:
                pass
        if acct["kind"] == "login":
            release(acct)


def read(acct, timeout=30):
    """One real read of the plan usage through the CLI. Returns the parsed dict, or {"error": ...}."""
    if acct["kind"] == "apikey":
        return {"error": "clé API : facturation à l'usage, sans fenêtre 5 h ni hebdomadaire", "api": True}
    r, err = control(acct, {"subtype": "get_usage", "skip_behaviors": True}, timeout=timeout)
    if err:
        return {"error": err}
    return parse(r) or {"error": "réponse vide"}


_ctx_cache = {}
def context(acct, session_id, cwd, autocompact=None, force=False):
    """Exact context of a conversation (same as /context): tokens used, window, auto-compact buffer, categories."""
    key = (acct["id"], session_id, autocompact)
    c = _ctx_cache.get(key)
    if c and not force and time.time() - c[0] < 45:
        return c[1]
    args = ["--resume", session_id] if session_id else []
    if autocompact:
        args += ["--autocompact", str(autocompact)]
    r, err = control(acct, {"subtype": "get_context_usage"}, args, cwd)
    if err:
        return {"error": err}
    cats = [{"id": x.get("id"), "name": x.get("name"), "tokens": x.get("tokens"), "kind": x.get("kind")} for x in (r.get("categories") or [])]
    buf = next((x["tokens"] for x in cats if x["id"] == "autocompact_buffer"), 0) or 0
    d = {"tokens": r.get("totalTokens"), "max": r.get("maxTokens"), "raw_max": r.get("rawMaxTokens"), "pct": r.get("percentage"),
         "compacts_at": (r.get("maxTokens") or 0) - buf if r.get("maxTokens") else None, "autocompact_source": r.get("autocompactSource"),
         "categories": [x for x in cats if x["kind"] in ("used", "buffer", "free")], "read_at": dt.datetime.now(dt.timezone.utc).isoformat()}
    _ctx_cache[key] = (time.time(), d)
    return d


def of(aid, force=False):
    a = get(aid)
    if not a:
        return {"error": "compte inconnu"}
    with _lock:
        c = _cache.get(aid)
        if c and not force and time.time() - c[0] < TTL:
            return c[1]
    d = read(a)
    with _lock:
        if "error" in d and c:          # keep the last real value, flagged as such
            d = dict(c[1], stale=True, error=d["error"])
        _cache[aid] = (time.time(), d)
    return d


def all_accounts(force=False):
    accts = [a for a in load()["accounts"] if a.get("enabled") and not a.get("pending")]
    res = {}
    ths = [threading.Thread(target=lambda a=a: res.__setitem__(a["id"], of(a["id"], force)), daemon=True) for a in accts]
    for t in ths:
        t.start()
    for t in ths:
        t.join(45)
    return [{"id": a["id"], "label": a["label"], "kind": a["kind"], **(res.get(a["id"]) or {"error": "délai dépassé"})} for a in accts]


def pushed(aid, info):
    """A `rate_limit_event` seen in a turn's stream: update the cached windows of that account at once."""
    if not isinstance(info, dict) or not aid:
        return
    wins = info.get("unifiedWindows") if isinstance(info.get("unifiedWindows"), dict) else (
        {info["rateLimitType"]: info} if isinstance(info.get("rateLimitType"), str) else {})
    with _lock:
        c = _cache.get(aid); d = dict(c[1]) if c else {"windows": {}, "available": True}
        d["windows"] = dict(d.get("windows") or {})
        for k, v in wins.items():
            if k in WINDOWS and isinstance(v, dict) and v.get("utilization") is not None:
                u = float(v["utilization"]); u = u * 100 if u <= 1 else u
                ra = v.get("resetsAt")
                if isinstance(ra, (int, float)):
                    ra = dt.datetime.fromtimestamp(ra, dt.timezone.utc).isoformat()
                d["windows"][k] = {"pct": round(u, 1), "resets_at": ra or (d["windows"].get(k) or {}).get("resets_at"), "label": LABELS[k],
                                   "locked": None}
        if info.get("status") == "rejected":
            d["rejected"] = {"resets_at": info.get("resetsAt"), "type": info.get("rateLimitType")}
        d["pushed_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
        _cache[aid] = (c[0] if c else 0, d)   # keep the read time: a real read still happens after TTL


def as_view(d):
    """session / week / opus_week blocks (same shape as limits.compute) built only from exact values."""
    W = (d or {}).get("windows") or {}
    now = dt.datetime.now(dt.timezone.utc)

    def left(iso):
        try:
            return max(0, int((dt.datetime.fromisoformat(str(iso).replace("Z", "+00:00")) - now).total_seconds()))
        except ValueError:
            return None
    f, s = W.get("five_hour"), W.get("seven_day")
    o = W.get("seven_day_opus") or W.get("seven_day_sonnet")
    sess = {"active": bool(f), "estimated": False, "pct": f["pct"] if f else None, "end": f.get("resets_at") if f else None,
            "remaining_s": left(f["resets_at"]) if f and f.get("resets_at") else None, "limit_source": "Claude"}
    week = {"estimated": False, "pct": s["pct"] if s else None, "resets_at": s.get("resets_at") if s else None, "window": "semaine du compte", "limit_source": "Claude"}
    opus = {"applies": bool(o), "estimated": False, "pct": o["pct"] if o else None, "label": o["label"] if o else None, "resets_at": o.get("resets_at") if o else None}
    return {"session": sess, "week": week, "opus_week": opus, "exact": d if W else None, "exact_error": None if W else (d or {}).get("error")}
