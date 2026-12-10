"""Inter-agent message bus (teammates). state/bus/<agent>.jsonl
CLI: python -m core.bus send <de> <à|all> "sujet" "corps" | inbox <agent> [--all] | ack <agent> <id>
Règle économie-tokens : n'envoyer que le résultat final, 2 allers-retours max, pas d'accusé de réception.
"""
import sys, uuid
from . import common

def _box(agent):
    return common.state("bus", f"{agent}.jsonl")

def send(src, dst, subject, body):
    if dst == "all":
        dsts = [f.parent.name for f in common.p("agents").glob("*/agent.json")]
    else:
        dsts = [dst]
    mid = uuid.uuid4().hex[:8]
    for d in dsts:
        common.append_jsonl(_box(d), {"id": mid, "ts": common.iso(), "from": src, "to": d,
                                      "subject": subject, "body": body})
    return mid

def inbox(agent, include_read=False):
    acked = {r["id"] for r in common.read_jsonl(common.state("bus", f"{agent}.acks.jsonl"))}
    return [m for m in common.read_jsonl(_box(agent)) if include_read or m["id"] not in acked]

def ack(agent, mid):
    common.append_jsonl(common.state("bus", f"{agent}.acks.jsonl"), {"id": mid, "ts": common.iso()})

def unread_counts():
    d = common.state("bus")
    return {f.stem: len(inbox(f.stem)) for f in d.glob("*.jsonl") if not f.stem.endswith(".acks")}

if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        print(__doc__); sys.exit(0)
    if a[0] == "send":
        print(send(a[1], a[2], a[3], " ".join(a[4:])))
    elif a[0] == "inbox":
        for m in inbox(a[1], "--all" in a):
            print(f"[{m['id']}] {m['ts']} de {m['from']} : {m['subject']}\n  {m['body']}")
    elif a[0] == "ack":
        ack(a[1], a[2]); print("ok")
