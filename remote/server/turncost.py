"""Coût d'un tour (2.28.1).

Pour une conversation reprise, le « total_cost_usd » annoncé par Claude est le total de la CONVERSATION, pas celui du
message : l'ajouter à chaque tour comptait la même dépense encore et encore (582 $ affichés un jour à quelques dollars,
d'où « Budget du jour atteint »). On enregistre ici la dépense du tour seul, et on recompte une fois les anciennes lignes."""
import shutil
from core import common
from remote.server import limits, logs

MARK = "costs-2.28.1.json"
BACKUP = ".avant-2.28.1"


def estimate(usage, model):
    """Prix public des jetons de ce tour."""
    try:
        return float(limits._cost(usage or {}, model or ""))
    except Exception:
        return 0.0


def _ceiling(est):
    return 10 * est + 0.10   # large : sous-agents et recherches s'ajoutent aux jetons du fil principal


def turn(total, usage, model, previous=None, resumed=True):
    """Dépense du tour. total : annoncé par Claude ; previous : dernier total connu de la conversation reprise.
    Si l'écart dépasse largement ce que valent les jetons du tour, il contient des échanges faits ailleurs
    (application de bureau, terminal) : on retient la valeur des jetons."""
    total = float(total or 0)
    if not resumed or total <= 0:
        return total
    spent = total - previous if previous is not None and total >= previous else total
    est = estimate(usage, model)
    if spent <= _ceiling(est):
        return spent
    return min(est, spent)


def previous(session):
    """Dernier total annoncé pour cette conversation, d'après nos tours enregistrés."""
    if not session:
        return None
    for r in reversed(common.read_jsonl(common.state("remote-runs.jsonl"), 3000)):
        if r.get("session") == session:
            v = r.get("session_cost", r.get("cost"))
            if v:
                return float(v)
    return None


def _rewrite(path, rows):
    bak = path.with_name(path.name + BACKUP)
    if path.exists() and not bak.exists():
        shutil.copy2(path, bak)
    tmp = path.with_name(path.name + ".tmp")
    tmp.unlink(missing_ok=True)
    for r in rows:
        common.append_jsonl(tmp, r)
    tmp.replace(path)


def repair():
    """Une seule fois : les anciens tours gardaient le total de la conversation. Les originaux sont copiés à côté."""
    mark = common.state(MARK)
    if mark.exists():
        return None
    runs_f, usage_f = common.state("remote-runs.jsonl"), common.state("usage.jsonl")
    runs, usage = common.read_jsonl(runs_f), common.read_jsonl(usage_f)
    last, seen, fixed = {}, {}, {}   # fixed : (session, ancien montant arrondi) -> liste des montants corrigés, dans l'ordre
    changed = 0
    for r in runs:
        if r.get("turn"):
            continue
        sid, total = r.get("session"), float(r.get("cost") or 0)
        if not sid or total <= 0:
            continue
        spent = total - last[sid] if sid in last and total >= last[sid] else total
        tokens = r.get("tokens")
        if tokens:   # seuls les jetons d'entrée, de sortie et mis en cache ont été gardés : estimation au tarif d'entrée mis en cache
            est = estimate({"cache_creation_input_tokens": tokens}, r.get("model"))
            if spent > _ceiling(est):
                spent = est
        last[sid] = total
        spent = round(spent, 6)
        fixed.setdefault((sid, round(total, 4)), []).append(spent)
        if abs(spent - total) > 1e-6:
            changed += 1
        r["session_cost"], r["cost"], r["turn"] = total, spent, True
    for u in usage:
        if u.get("label") != "remote" or u.get("turn"):
            continue
        sid, total = u.get("session"), float(u.get("usd") or 0)
        queue = fixed.get((sid, round(total, 4)))
        if queue:
            u["usd"] = queue.pop(0)
        elif sid and total > 0:   # ligne sans tour correspondant : au moins ne pas recompter le total précédent
            prev = seen.get(sid)
            if prev is not None and total >= prev:
                u["usd"] = round(total - prev, 6)
        seen[sid] = total
        u["turn"] = True
    before = sum(float(x.get("session_cost") or 0) for x in runs)
    after = sum(float(x.get("cost") or 0) for x in runs if x.get("session_cost"))
    if runs:
        _rewrite(runs_f, runs)
    if usage:
        _rewrite(usage_f, usage)
    done = {"ts": common.iso(), "turns": len(runs), "changed": changed, "before": round(before, 2), "after": round(after, 2)}
    common.save_json(mark, done)
    try:
        from core import budget
        budget.refresh()
    except Exception as e:
        logs.exc("budget", e)
    if changed:
        logs.log("info", f"coûts recomptés : {changed} tours, {done['before']} $ comptés pour {done['after']} $ réels")
    return done
