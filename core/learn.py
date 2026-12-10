"""Self-improvement loop.
  lesson <agent|jarvis> "leçon"  -> agents/<agent>/memory/lessons.md (+ memory journal)
  tune                          -> adjusts core/rules.json overrides from state/feedback.jsonl (logged, reversible)
  registry                      -> regenerates agents registry + .claude/agents/*.md from agents/<slug>/ folders
  stats                         -> router / feedback / agent usage summary
  review                        -> prints a compact digest for the nightly 'auto-amelioration' routine
Every write is logged in state/changes.jsonl and committed to the local git repo (rollback: git revert).
"""
import sys, re, json, subprocess, collections, datetime
from . import common, redact

def _commit(msg):
    try:
        subprocess.run(["git", "-C", str(common.root()), "add", "-A"], capture_output=True, timeout=30)
        subprocess.run(["git", "-C", str(common.root()), "commit", "-qm", msg], capture_output=True, timeout=30)
    except Exception:
        pass

def lesson(agent, text):
    text = " ".join(text.split())
    if redact.find(text):
        raise SystemExit("REFUSÉ : la leçon contient un secret ou une donnée personnelle.")
    d = common.p("agents", agent, "memory")
    if not d.parent.exists():
        raise SystemExit(f"agent inconnu: {agent}")
    d.mkdir(parents=True, exist_ok=True)
    f = d / "lessons.md"
    old = f.read_text(encoding="utf-8") if f.exists() else "# Leçons apprises\n\n"
    if text.lower() in old.lower():
        return "déjà notée"
    f.write_text(old + f"- ({datetime.date.today()}) {text}\n", encoding="utf-8")
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "lesson", "target": agent})
    _commit(f"lesson: {agent}")
    return f"leçon ajoutée ({f.relative_to(common.root())})"

def tune(dry=False):
    rules_f = common.p("core", "rules.json")
    rules = common.load_json(rules_f, {})
    cfg = rules.get("tuning", {})
    tiers, efforts = rules["tiers"], rules["efforts"]
    by = collections.defaultdict(lambda: [0, 0])
    for r in common.read_jsonl(common.state("feedback.jsonl")):
        by[r["class"]][0 if r["signal"] == "negative" else 1] += 1
    changes = []
    classes = {c["id"]: c for c in rules["classes"]}
    classes[rules["default"]["id"]] = rules["default"]
    for cid, (neg, pos) in by.items():
        if cid not in classes:
            continue
        n = neg + pos
        base = classes[cid]
        ov = rules["overrides"].get(cid, {})
        model = ov.get("model", base.get("model")); effort = ov.get("effort", base.get("effort"))
        new = None
        if n >= cfg.get("min_samples", 6) and neg / n >= cfg.get("escalate_fail_rate", 0.34):
            ei = efforts.index(effort)
            if ei < efforts.index("high"):
                new = {"model": model, "effort": efforts[ei + 1]}
            elif tiers.index(model) < 2:
                new = {"model": tiers[tiers.index(model) + 1], "effort": effort}
        elif n >= cfg.get("deescalate_min_samples", 25) and pos / n >= cfg.get("deescalate_success_rate", 0.92):
            if cid not in ("securite", "argent") and tiers.index(model) > 0 and effort in ("low", "medium"):
                new = {"model": tiers[tiers.index(model) - 1], "effort": effort}
        if new and new != {"model": model, "effort": effort}:
            changes.append({"class": cid, "from": {"model": model, "effort": effort}, "to": new, "neg": neg, "pos": pos})
            rules["overrides"][cid] = new
    if changes and not dry:
        common.save_json(rules_f, rules)
        for c in changes:
            common.append_jsonl(common.state("router-tuning.jsonl"), {"ts": common.iso(), **c})
        # consume feedback so the next tune starts fresh for changed classes
        keep = [r for r in common.read_jsonl(common.state("feedback.jsonl")) if r["class"] not in {c["class"] for c in changes}]
        f = common.state("feedback.jsonl"); f.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in keep), encoding="utf-8")
        _commit("router: auto-tune " + ", ".join(c["class"] for c in changes))
    return changes

def _short(s, n):
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1].rsplit(" ", 1)[0] + "…"

def registry():
    """agents/<slug>/{AGENT.md,agent.json} -> state/agents-registry.json, agents/REGISTRY.md, .claude/agents/<slug>.md"""
    reg = []
    out_dir = common.p(".claude", "agents"); out_dir.mkdir(parents=True, exist_ok=True)
    usage = collections.Counter(r.get("agent") for r in common.read_jsonl(common.state("subagents.jsonl")))
    for f in sorted(common.p("agents").glob("*/agent.json")):
        a = common.load_json(f, {})
        if not a or not a.get("enabled", True):
            stale = out_dir / f"{f.parent.name}.md"
            if stale.exists(): stale.unlink()
            continue
        persona = (f.parent / "AGENT.md").read_text(encoding="utf-8") if (f.parent / "AGENT.md").exists() else ""
        fm = ["---", f"name: {a['slug']}", "description: " + json.dumps(_short(a.get("purpose") or a.get("description") or a.get("name") or a["slug"], 300), ensure_ascii=False),
              f"model: {a.get('model') or 'sonnet'}"]
        if a.get("effort") and a.get("model") != "haiku":
            fm.append(f"effort: {a['effort']}")
        if a.get("color"):
            fm.append(f"color: {a['color']}")
        if a.get("tools"):
            fm.append("tools: " + ", ".join(a["tools"]))
        if a.get("disallowed_tools"):
            fm.append("disallowedTools: " + ", ".join(a["disallowed_tools"]))
        if a.get("permission_mode") and a["permission_mode"] != "default":
            fm.append(f"permissionMode: {a['permission_mode']}")
        pre = [s for s in a.get("preload_skills", []) if common.p(".claude", "skills", s, "SKILL.md").exists()]
        if pre:
            fm.append("skills:"); fm += [f"  - {s}" for s in pre]
        fm.append("---")
        body = [persona.strip(), "",
                "## Dossier et mémoire",
                f"Ton dossier : `agents/{a['slug']}/` (AGENT.md, agent.json, memory/, routines/).",
                f"Au début : lis `agents/{a['slug']}/memory/MEMORY.md` et `lessons.md` s'ils existent (lecture ciblée).",
                f"À la fin d'une vraie tâche : `python -m core.learn lesson {a['slug']} \"<une leçon réutilisable>\"`.",
                "Skills conseillés : " + (", ".join(a.get("skills", [])) or "aucun en propre") +
                " — autres : `python -m core.skills search \"<mots>\"`.",
                "Messages inter-agents : `python -m core.bus send|inbox` (résultat final seulement).",
                "Rends à l'orchestrateur un résultat final court ; règles de CLAUDE.md toujours en vigueur."]
        (out_dir / f"{a['slug']}.md").write_text("\n".join(fm) + "\n" + "\n".join(body) + "\n", encoding="utf-8")
        a["uses"] = usage.get(a["slug"], 0)
        reg.append(a)
    common.save_json(common.state("agents-registry.json"), reg)
    lines = ["# Registre des agents ClaudyBot", "", "Généré par `python -m core.learn registry` — éditer `agents/<slug>/agent.json`, pas ce fichier.", "",
             "| Agent | Rôle | Modèle | Effort | Utilisations | Mots-clés |", "|---|---|---|---|---|---|"]
    for a in reg:
        lines.append(f"| `{a['slug']}` {a['name']} | {_short(a.get('purpose') or a.get('description') or '', 90)} | {a.get('model')} | {a.get('effort', '-')} | {a['uses']} | {', '.join(a.get('keywords', [])[:6])} |")
    common.p("agents", "REGISTRY.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return reg

def stats():
    r = common.read_jsonl(common.state("router.jsonl"))
    fb = common.read_jsonl(common.state("feedback.jsonl"))
    return {"prompts": len(r), "by_class": collections.Counter(x["class"] for x in r).most_common(),
            "feedback": collections.Counter((x["class"], x["signal"]) for x in fb).most_common(),
            "subagents": collections.Counter(x.get("agent") for x in common.read_jsonl(common.state("subagents.jsonl"))).most_common(10)}

def review():
    s = stats()
    since = (common.now() - datetime.timedelta(days=1)).isoformat()
    runs = [x for x in common.read_jsonl(common.state("runs.jsonl")) if x.get("ts", "") >= since]
    fails = [x for x in runs if not x.get("ok")]
    print(json.dumps({"stats": s, "runs_24h": len(runs), "failed_runs_24h": [(x["routine"], x.get("error", "")[:120]) for x in fails][:10],
                      "tune_proposal": tune(dry=True)}, ensure_ascii=False, indent=1))

if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        print(__doc__); sys.exit(0)
    if a[0] == "lesson":
        print(lesson(a[1], " ".join(a[2:])))
    elif a[0] == "tune":
        print(json.dumps(tune("--dry" in a), ensure_ascii=False, indent=1))
    elif a[0] == "registry":
        print(f"{len(registry())} agents enregistrés")
    elif a[0] == "stats":
        print(json.dumps(stats(), ensure_ascii=False, indent=1))
    elif a[0] == "review":
        review()
