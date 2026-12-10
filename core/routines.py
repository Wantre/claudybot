"""Routines (replace Grok Bot automations). Files: routines/*.json and agents/<slug>/routines/*.json
Fields: id, name, agent, schedule (cron 5 champs | @every 5m | @daily), prompt, enabled, machine (main|server|any|HOSTNAME),
        model (auto|haiku|sonnet|opus), effort, max_budget_usd, max_turns, essential, kind (claude|internal)
Convention : si rien de nouveau, la routine répond exactement « RIEN » -> aucune notification.
CLI: python -m core.routines list | enable ID | disable ID | show ID | next | run ID [--dry]
Créer/activer/accélérer une routine = OK de Monsieur obligatoire (economie-tokens §11).
"""
import sys, json, datetime
from . import common, cron

def files():
    fs = list(common.p("routines").glob("*.json")) + list(common.p("agents").glob("*/routines/*.json"))
    return sorted(fs)

def load_all():
    out = []
    for f in files():
        r = common.load_json(f, None)
        if r and r.get("id"):
            r["_file"] = str(f)
            out.append(r)
    return out

def get(rid):
    for r in load_all():
        if r["id"] == rid:
            return r
    raise SystemExit(f"routine inconnue: {rid}")

def set_enabled(rid, val):
    r = get(rid); f = r.pop("_file")
    r["enabled"] = val
    common.save_json(f, r)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "routine-" + ("enable" if val else "disable"), "target": rid})
    return f"{rid} -> {'activée' if val else 'désactivée'}"

def runs_here(r, machine_role, host):
    m = (r.get("machine") or "any").lower()
    return m in ("any", machine_role.lower(), host.lower())

def due(r, dt, last):
    try:
        return cron.matches(r["schedule"], dt, last)
    except Exception:
        return False

if __name__ == "__main__":
    a = sys.argv[1:] or ["list"]
    if a[0] == "list":
        for r in load_all():
            print(f"{'ON ' if r.get('enabled') else 'off'} {r['id']:28} {(r.get('schedule') or ''):16} {(r.get('agent') or '-'):16} {r.get('machine','any'):7} {r.get('name','')}")
    elif a[0] in ("enable", "disable"):
        print(set_enabled(a[1], a[0] == "enable"))
    elif a[0] == "show":
        print(json.dumps(get(a[1]), ensure_ascii=False, indent=1))
    elif a[0] == "next":
        now = common.now()
        for r in load_all():
            if r.get("enabled"):
                print(r["id"], cron.next_run(r["schedule"], now) or r["schedule"])
    elif a[0] == "run":
        from . import runner
        print(json.dumps(runner.run_routine(get(a[1]), dry="--dry" in a), ensure_ascii=False, indent=1))
