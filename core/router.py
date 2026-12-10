"""ClaudyBot auto-router: classify a prompt -> model tier, effort, worker agent, skills.

Claude Code has no Auto mode. This router is the replacement:
  * interactive: UserPromptSubmit hook injects a short directive (delegate to the worker
    subagent whose frontmatter `model:`/`effort:` matches, or pass model/effort on the
    Agent call; add 'ultrathink' reasoning only for hard design/bugs);
  * headless: daemon/bridge call `claude -p --model X --effort Y` from route().
Rules live in core/rules.json and are tuned by core/learn.py from logged outcomes.
"""
import os, json, re, sys
from . import common

ORDER_EFFORT = ["low", "medium", "high", "xhigh"]
ORDER_TIER = ["haiku", "sonnet", "opus"]

def _rules():
    return common.load_json(common.p("core", "rules.json"), {})

def _agents():
    reg = common.load_json(common.state("agents-registry.json"), None)
    if reg is None:
        reg = []
        for f in sorted(common.p("agents").glob("*/agent.json")):
            reg.append(common.load_json(f, {}))
    return [a for a in reg if a and a.get("enabled", True)]

def _bump(val, order, n=1):
    i = order.index(val) if val in order else 1
    return order[max(0, min(len(order) - 1, i + n))]

def classify(prompt: str, rules=None):
    rules = rules or _rules()
    text = prompt.lower().strip()
    for c in rules.get("classes", []):
        if c.get("max_len") and len(text) > c["max_len"]:
            continue
        for pat in c["patterns"]:
            if re.search(pat, text):
                return dict(c), pat
    return dict(rules.get("default", {"id": "standard", "model": "sonnet", "effort": "medium"})), None

def match_agents(prompt: str, top=2):
    text = prompt.lower()
    scored = []
    for a in _agents():
        if a.get("role") == "worker":
            continue
        s = 0
        for kw in a.get("keywords", []):
            k = kw.lower()
            rx = r"(?<!\w)" + re.escape(k) + (r"(?!\w)" if len(k) <= 4 else "")
            if re.search(rx, text):
                s += 2 if " " in k else 1
        if a.get("name", "").lower() in text or a.get("slug", "") in text:
            s += 3
        if s:
            scored.append((s, a["slug"]))
    scored.sort(reverse=True)
    return [slug for _, slug in scored[:top]]

def feedback_signal(prompt: str, rules=None):
    rules = rules or _rules()
    t = prompt.lower().strip()
    fb = rules.get("feedback", {})
    if any(re.search(p, t) for p in fb.get("negative", [])):
        return "negative"
    if any(re.search(p, t) for p in fb.get("positive", [])) and len(t) < 60:
        return "positive"
    return None

def budget_mode():
    b = common.load_json(common.state("budget.json"), {}) or {}
    return b.get("mode", "normal")

def route(prompt: str, session_id=None, escalate=0):
    rules = _rules()
    c, pat = classify(prompt, rules)
    ov = rules.get("overrides", {}).get(c["id"], {})
    model, effort = ov.get("model", c.get("model", "sonnet")), ov.get("effort", c.get("effort", "medium"))
    if escalate:
        effort = _bump(effort, ORDER_EFFORT, escalate)
        if escalate >= 2:
            model = _bump(model, ORDER_TIER, 1)
    mode = budget_mode()
    if mode == "low" and c["id"] not in ("securite", "argent"):
        if model == "opus":
            model = "sonnet"
        if effort in ("high", "xhigh"):
            effort = "medium"
    agents = match_agents(prompt)
    return {
        "class": c["id"], "model": model, "effort": effort,
        "ultrathink": bool(c.get("ultrathink")) and mode != "low",
        "worker": c.get("worker"), "agents": agents,
        "needs_ok": bool(c.get("needs_ok")), "matched": pat, "budget_mode": mode,
        "escalate": escalate,
    }

def directive(r: dict) -> str:
    lines = [f"[ROUTEUR ClaudyBot] classe={r['class']} · modèle={r['model']} · effort={r['effort']}"
             + (" · budget=ÉCO" if r["budget_mode"] == "low" else "")]
    if r["class"] == "trivial":
        lines.append("Réponds directement, court, sans outil ni sous-agent.")
    else:
        targets = list(r["agents"])
        if r["worker"] and (not targets or r["class"] in ("difficile", "argent", "securite")) and r["worker"] not in targets:
            targets.append(r["worker"])
        if targets:
            lines.append("Délègue à : " + ", ".join(targets)
                         + f" (outil Agent ; si l'agent n'a pas ce niveau, passe model={r['model']} effort={r['effort']}).")
        elif r["model"] != "sonnet" or r["effort"] != "medium":
            lines.append(f"Si tu délègues, passe model={r['model']} effort={r['effort']} à l'appel Agent.")
        lines.append("Skills : cherche d'abord dans la liste ; sinon `python -m core.skills search \"<mots>\"`.")
    if r["ultrathink"]:
        lines.append("Tâche difficile : raisonne en profondeur (ultrathink) sur la conception seulement, puis exécute en effort normal.")
    if r["escalate"]:
        lines.append("Le tour précédent a échoué selon Monsieur : change d'angle, vérifie avant de répondre.")
    if r["needs_ok"]:
        lines.append("ENVOI DÉTECTÉ : prépare un brouillon, n'envoie rien sans l'OK explicite de Monsieur.")
    return "\n".join(lines)

def hook_main():
    """UserPromptSubmit hook entry: stdin JSON -> stdout JSON with additionalContext."""
    try:
        data = json.load(sys.stdin)
    except Exception:
        return 0
    prompt = data.get("prompt", "") or ""
    sid = data.get("session_id")
    if prompt.startswith("/"):
        return 0
    rules = _rules()
    sig = feedback_signal(prompt, rules)
    last = None
    for rec in reversed(common.read_jsonl(common.state("router.jsonl"), limit=200)):
        if rec.get("session") == sid:
            last = rec; break
    escalate = 0
    if sig and last:
        common.append_jsonl(common.state("feedback.jsonl"), {"ts": common.iso(), "session": sid,
                            "class": last["class"], "model": last["model"], "effort": last["effort"], "signal": sig})
        if sig == "negative":
            escalate = min(2, last.get("escalate", 0) + 1)
    r = route(prompt, sid, escalate)
    common.append_jsonl(common.state("router.jsonl"), {"ts": common.iso(), "session": sid, "class": r["class"],
                        "model": r["model"], "effort": r["effort"], "agents": r["agents"], "escalate": escalate,
                        "len": len(prompt)})
    ctx = directive(r)
    if os.environ.get("CLAUDYBOT_REMOTE") == "1":
        ctx += ("\n[REMOTE] Monsieur écrit depuis son téléphone (ClaudyBot Remote) : réponses courtes et lisibles sur mobile, "
                "listes brèves, pas de longs blocs de code sauf demande ; chaque permission d'outil lui est demandée sur le téléphone.")
    out = {"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": ctx}}
    print(json.dumps(out, ensure_ascii=False))
    return 0

if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--hook":
        sys.exit(hook_main())
    q = " ".join(sys.argv[1:]) or sys.stdin.read()
    r = route(q)
    print(json.dumps(r, ensure_ascii=False, indent=1))
    print(directive(r))
