"""Token / cost budget guard (economie-tokens).
Records each headless run (total_cost_usd from `claude -p --output-format json`) in state/usage.jsonl,
computes day/week totals vs config caps, and switches state/budget.json mode: normal | low (>=80%) | stop (>=100%).
Router reads the mode (low => no opus except sécurité/argent, effort<=medium). Daemon skips non-essential routines in low/stop.
Note: with a Claude subscription the cost is a client-side estimate; caps are guide-rails, not a bill.
CLI: python -m core.budget status | record <usd> <label> | set-mode normal|low
"""
import sys, datetime
from . import common

def _caps():
    b = common.config().get("budget", {})
    return float(b.get("daily_usd", 5)), float(b.get("weekly_usd", 25)), float(b.get("low_power_ratio", 0.8))

def totals():
    now = common.now(); day = now.date(); week_start = day - datetime.timedelta(days=day.weekday())
    d = w = 0.0
    for r in common.read_jsonl(common.state("usage.jsonl")):
        try:
            t = datetime.datetime.fromisoformat(r["ts"]).date()
        except Exception:
            continue
        c = float(r.get("usd", 0) or 0)
        if t == day: d += c
        if t >= week_start: w += c
    return d, w

def refresh():
    dcap, wcap, ratio = _caps()
    d, w = totals()
    cur = common.load_json(common.state("budget.json"), {}) or {}
    mode = "normal"
    if d >= dcap or w >= wcap: mode = "stop"
    elif d >= dcap * ratio or w >= wcap * ratio: mode = "low"
    if cur.get("manual") == "low" and mode == "normal":
        mode = "low"
    st = {"mode": mode, "day_usd": round(d, 3), "week_usd": round(w, 3), "daily_cap": dcap,
          "weekly_cap": wcap, "updated": common.iso(), "manual": cur.get("manual")}
    common.save_json(common.state("budget.json"), st)
    return st

def record(usd, label, extra=None):
    rec = {"ts": common.iso(), "usd": float(usd or 0), "label": label}
    if extra: rec.update(extra)
    common.append_jsonl(common.state("usage.jsonl"), rec)
    return refresh()

def allowed(essential=False):
    m = refresh()["mode"]
    return m == "normal" or (m == "low" and essential)

if __name__ == "__main__":
    a = sys.argv[1:] or ["status"]
    if a[0] == "status":
        print(refresh())
    elif a[0] == "record":
        print(record(a[1], " ".join(a[2:])))
    elif a[0] == "set-mode":
        st = common.load_json(common.state("budget.json"), {}) or {}
        st["manual"] = None if a[1] == "normal" else a[1]
        common.save_json(common.state("budget.json"), st); print(refresh())
