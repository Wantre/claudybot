"""Quota réel du compte (2.19) : valeurs lues par Claude Code, jamais estimées.

Sert au choix « Auto » (un cran plus bas quand la semaine s'épuise), à la prévision de fin de semaine et à la file de reprise."""
import datetime as dt, threading, time
from core import common

UTC = dt.timezone.utc
_busy = threading.Lock()
_tried = {}


def _settings():
    return common.state("auto-quota.json")


def enabled():
    return bool((common.load_json(_settings(), {}) or {}).get("on", True))


def set_enabled(on):
    common.save_json(_settings(), {"on": bool(on)})
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "auto-quota", "target": "on" if on else "off", "undo": "régler à l'inverse dans Limites"})


def _usage():
    from remote.server.accounts import usage
    return usage


def cached(aid=None):
    """Dernière lecture connue, sans attendre ; en demande une nouvelle en tâche de fond si elle a plus de 30 minutes."""
    u = _usage()
    aid = aid or u.SYSTEM_ID
    c = u._cache.get(aid)
    if (not c or time.time() - c[0] > 1800) and time.time() - _tried.get(aid, 0) > 600 and not _busy.locked():
        _tried[aid] = time.time()

        def read():
            with _busy:
                try:
                    u.of(aid)
                except Exception:
                    pass
        threading.Thread(target=read, daemon=True).start()
    return (c[1] if c else {}) or {}


def when(iso):
    try:
        if isinstance(iso, (int, float)):
            return dt.datetime.fromtimestamp(iso, UTC)
        return dt.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone(UTC)
    except (ValueError, OSError, OverflowError):
        return None


def _pct(windows, key):
    w = windows.get(key) or {}
    end = when(w.get("resets_at"))
    if w.get("pct") is None or (end and end <= dt.datetime.now(UTC)):   # fenêtre déjà repartie de zéro
        return 0
    return float(w["pct"])


def adjust(model, effort, cls, aid=None):
    """(modèle, effort, raison ou None) : ce que « Auto » choisit compte tenu du quota restant."""
    if not enabled():
        return model, effort, None
    w = cached(aid).get("windows") or {}
    week, five, opus = _pct(w, "seven_day"), _pct(w, "five_hour"), _pct(w, "seven_day_opus")
    sensitive = cls in ("securite", "argent")
    m, e, why = model, effort, None
    if week >= 95:
        m, e = ("sonnet" if sensitive else "haiku"), ("medium" if sensitive else "low")
        why = f"semaine à {week:.0f} % : au plus économe"
    elif week >= 80 or five >= 90:
        if m == "opus" and not sensitive:
            m = "sonnet"
        if e in ("high", "xhigh") and not sensitive:
            e = "medium"
        why = f"semaine à {week:.0f} %" if week >= 80 else f"session de 5 h à {five:.0f} %"
        why += " : un cran en dessous"
    if m == "opus" and opus >= 80:
        m, why = "sonnet", f"quota Opus à {opus:.0f} % : Sonnet à la place"
    return (m, e, why) if (m, e) != (model, effort) else (model, effort, None)


def forecast(data=None, now=None):
    """Prévision de fin de semaine au rythme actuel : {pct, resets_at, projected, full_at} ou None."""
    data = data if data is not None else cached()
    now = now or dt.datetime.now(UTC)
    w = (data.get("windows") or {}).get("seven_day") or {}
    end = when(w.get("resets_at"))
    if w.get("pct") is None or not end or end <= now:
        return None
    pct, total = float(w["pct"]), 7 * 86400
    elapsed = total - (end - now).total_seconds()
    out = {"pct": pct, "resets_at": end.isoformat(), "projected": None, "full_at": None}
    if elapsed < total * 0.05:
        return out           # trop tôt dans la semaine pour prévoir
    out["projected"] = round(pct * total / elapsed)
    if out["projected"] > 100 and 0 < pct < 100:
        out["full_at"] = (now + dt.timedelta(seconds=(100 - pct) * elapsed / pct)).isoformat()
    return out


def next_reset(aid=None):
    """Quand le quota qui bloque repart : fenêtre pleine d'abord, sinon la session de 5 h."""
    data = cached(aid)
    now = dt.datetime.now(UTC)
    w = data.get("windows") or {}
    full = [when(x.get("resets_at")) for x in w.values() if (x.get("pct") or 0) >= 99]
    full = [x for x in full if x and x > now]
    if full:
        return max(full)
    rej = when((data.get("rejected") or {}).get("resets_at"))
    if rej and rej > now:
        return rej
    five = when((w.get("five_hour") or {}).get("resets_at"))
    return five if five and five > now else None


def blocked(model="auto", aid=None):
    """Quand le quota est plein (100 %) pour ce modèle : la date de son retour. Sinon None."""
    data = cached(aid)
    now = dt.datetime.now(UTC)
    w = data.get("windows") or {}
    keys = ["five_hour", "seven_day"] + (["seven_day_opus"] if model == "opus" else [])
    extra = data.get("extra") or {}   # usage supplémentaire activé et pas épuisé : le forfait plein ne bloque pas
    covered = bool(extra) and (extra.get("monthly_limit") is None or (extra.get("used_credits") or 0) < extra["monthly_limit"])
    ends = [] if covered else [when((w.get(k) or {}).get("resets_at")) for k in keys if ((w.get(k) or {}).get("pct") or 0) >= 100]
    ends.append(when((data.get("rejected") or {}).get("resets_at")))
    ends = [x for x in ends if x and x > now]
    return max(ends) if ends else None
