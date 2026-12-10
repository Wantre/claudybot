"""Minimal cron: 5 fields (min hour dom mon dow), @hourly/@daily/@weekly, @every Nm|Nh."""
import re, datetime

ALIASES = {"@hourly": "0 * * * *", "@daily": "0 0 * * *", "@weekly": "0 0 * * 0"}

def _field(spec, lo, hi):
    vals = set()
    for part in spec.split(","):
        step = 1
        if "/" in part:
            part, s = part.split("/"); step = int(s)
        if part in ("*", ""):
            a, b = lo, hi
        elif "-" in part:
            a, b = map(int, part.split("-"))
        else:
            a = b = int(part)
        vals.update(range(a, b + 1, step))
    return vals

def matches(expr: str, dt: datetime.datetime, last_run: datetime.datetime | None = None) -> bool:
    expr = ALIASES.get(expr.strip(), expr.strip())
    m = re.fullmatch(r"@every\s+(\d+)\s*([mh])", expr)
    if m:
        secs = int(m.group(1)) * (60 if m.group(2) == "m" else 3600)
        return last_run is None or (dt - last_run).total_seconds() >= secs - 5
    mi, ho, dom, mon, dow = expr.split()
    cron_dow = (dt.weekday() + 1) % 7  # cron: 0=Sunday
    dows = {d % 7 for d in _field(dow, 0, 7)}
    return (dt.minute in _field(mi, 0, 59) and dt.hour in _field(ho, 0, 23)
            and dt.day in _field(dom, 1, 31) and dt.month in _field(mon, 1, 12)
            and cron_dow in dows)

def next_run(expr: str, after: datetime.datetime, horizon_min=60 * 24 * 8):
    if expr.strip().startswith("@every"):
        return None
    t = after.replace(second=0, microsecond=0) + datetime.timedelta(minutes=1)
    for _ in range(horizon_min):
        if matches(expr, t):
            return t
        t += datetime.timedelta(minutes=1)
    return None
