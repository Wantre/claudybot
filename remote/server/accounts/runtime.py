"""Per-turn glue between runs.py and the accounts: env, history copies, quota failover, notifications."""
from core import common
from . import pick, get, env_for, unseal, release, mark_limited, next_after_limit, load, public, plan_of
from . import history

class TurnAccount:
    def __init__(self, acct, model=None):
        self.acct, self.id, self.model = acct, acct["id"], model

    def public(self):
        return {"id": self.id, "label": self.acct["label"], "kind": self.acct["kind"]}

    def env(self):
        return env_for(self.acct)

    def extra_args(self, sid, model):
        from remote.server import context
        try:
            plan = plan_of(self.acct)
        except Exception:
            plan = "unknown"
        return context.cli_args(sid, model, plan)

    def before(self, sid):
        if self.acct["kind"] == "login":
            unseal(self.acct)
        if sid:
            history.bring(self.acct, sid)

    def after(self, sid):
        try:
            if sid:
                history.bring_back(self.acct, sid)
        finally:
            if self.acct["kind"] == "login":
                release(self.acct)

    def failover(self, text, sid):
        mark_limited(self.id, text)
        nxt = next_after_limit(self.id, self.model)
        s = load()["settings"]
        try:
            from remote.server import push
            if nxt and s.get("notify_switch"):
                push.notify("ClaudyBot · bascule de compte", f"« {self.acct['label']} » a atteint sa limite : suite sur « {nxt['label']} », Monsieur.", f"/#/chat/{sid or ''}", kind="limit")
            elif not nxt:
                push.notify("ClaudyBot · limite atteinte", f"« {self.acct['label']} » est à sa limite et aucun autre compte n'est libre.", f"/#/chat/{sid or ''}", kind="limit")
        except Exception:
            pass
        common.append_jsonl(common.state("claudybot-switches.jsonl"), {"ts": common.iso(), "from": self.id, "to": nxt["id"] if nxt else None,
                                                                       "session": sid, "auto": bool(nxt)})
        return TurnAccount(nxt, self.model) if nxt else None

    def resume_message(self, original):
        return ("[ClaudyBot : le compte précédent a atteint sa limite, la conversation continue sur un autre compte. "
                "Reprends exactement où tu en étais.]\n\n" + (original or "Continue."))

def for_turn(model=None, requested=None):
    a = pick(model, requested)
    return TurnAccount(a, model) if a else None
