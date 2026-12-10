"""Task tracker (JARV-n style). state/tasks.json
CLI: python -m core.tasks add "titre" [--agent x] [--tag t] | list [all] | start ID | done ID "preuve" | note ID "texte" | show ID | block ID "raison"
Status: todo -> doing -> done | blocked | review
"""
import sys
from . import common

F = lambda: common.state("tasks.json")

def _load():
    return common.load_json(F(), {"next": 1, "prefix": "CB", "tasks": []})

def _find(db, tid):
    for t in db["tasks"]:
        if t["id"].lower() == tid.lower():
            return t
    raise SystemExit(f"tâche introuvable: {tid}")

def add(title, agent=None, tag=None):
    db = _load()
    tid = f"{db['prefix']}-{db['next']}"; db["next"] += 1
    db["tasks"].append({"id": tid, "title": title, "status": "todo", "agent": agent, "tag": tag,
                        "created": common.iso(), "notes": []})
    common.save_json(F(), db)
    return tid

def set_status(tid, status, note=None):
    db = _load(); t = _find(db, tid); t["status"] = status; t["updated"] = common.iso()
    if note:
        t["notes"].append(f"{common.iso()} [{status}] {note}")
    common.save_json(F(), db)

def open_tasks():
    return [t for t in _load()["tasks"] if t["status"] not in ("done",)]

if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        print(__doc__); sys.exit(0)
    cmd = a[0]
    def opt(name):
        if name in a:
            i = a.index(name); v = a[i + 1]; del a[i:i + 2]; return v
    if cmd == "add":
        ag, tg = opt("--agent"), opt("--tag")
        print(add(" ".join(a[1:]), ag, tg))
    elif cmd == "list":
        ts = _load()["tasks"] if (len(a) > 1 and a[1] == "all") else open_tasks()
        for t in ts:
            print(f"{t['id']:8} {t['status']:8} {t.get('agent') or '-':14} {t['title']}")
    elif cmd in ("start", "done", "block", "review"):
        st = {"start": "doing", "done": "done", "block": "blocked", "review": "review"}[cmd]
        set_status(a[1], st, " ".join(a[2:]) or None); print(f"{a[1]} -> {st}")
    elif cmd == "note":
        db = _load(); t = _find(db, a[1]); t["notes"].append(f"{common.iso()} {' '.join(a[2:])}")
        common.save_json(F(), db); print("ok")
    elif cmd == "show":
        import json; print(json.dumps(_find(_load(), a[1]), ensure_ascii=False, indent=1))
