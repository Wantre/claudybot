"""Skill indexer & search. Active skills: .claude/skills/<name>/SKILL.md (loaded by Claude Code).
Library (hundreds, not loaded to save context): skills-library/<name>/SKILL.md
CLI: python -m core.skills index | search "mots" [-n 10] | activate <name> | deactivate <name> | show <name> | new <name> "description"
Activation copies library -> .claude/skills, logs the change (state/changes.jsonl) and commits (git) for rollback.
"""
import sys, re, json, shutil, math, subprocess
from . import common

ACTIVE = lambda: common.p(".claude", "skills")
LIB = lambda: common.p("skills-library")
INDEX = lambda: common.p("skills-library", "index.json")

def _front(text):
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n", text, re.S)
    meta = {}
    if m:
        cur = None
        for line in m.group(1).splitlines():
            mm = re.match(r"^([A-Za-z_-]+):\s*(.*)$", line)
            if mm:
                cur = mm.group(1); val = mm.group(2).strip()
                meta[cur] = "" if val in (">-", ">", "|", "|-") else val.strip("'\"")
            elif cur and line.startswith(" "):
                meta[cur] = (meta[cur] + " " + line.strip()).strip()
    return meta

def build_index():
    items = []
    for base, where in ((ACTIVE(), "active"), (LIB(), "library")):
        if not base.exists():
            continue
        for f in sorted(base.glob("*/SKILL.md")):
            meta = _front(f.read_text(encoding="utf-8", errors="replace"))
            items.append({"name": f.parent.name, "description": meta.get("description", "")[:400],
                          "where": where, "path": f.parent.relative_to(common.root()).as_posix()})
    seen, out = set(), []
    for it in items:  # active wins
        if it["name"] in seen:
            continue
        seen.add(it["name"]); out.append(it)
    common.save_json(INDEX(), {"built": common.iso(), "count": len(out), "skills": out})
    return out

def _tok(s):
    return [w for w in re.findall(r"[a-z0-9à-ÿ]+", s.lower()) if len(w) > 2]

def search(q, n=10):
    idx = (common.load_json(INDEX(), None) or {}).get("skills") or build_index()
    qt = _tok(q)
    N = len(idx) or 1
    df = {}
    docs = []
    for it in idx:
        toks = _tok(it["name"].replace("-", " ") + " " + it["description"])
        docs.append(toks)
        for t in set(toks):
            df[t] = df.get(t, 0) + 1
    scored = []
    for it, toks in zip(idx, docs):
        s = 0.0
        for t in qt:
            tf = sum(1 for x in toks if x.startswith(t))
            if tf:
                s += (1 + math.log(tf)) * math.log(1 + N / (1 + df.get(t, 0)))
            if t in it["name"]:
                s += 2
        if s:
            scored.append((round(s, 2), it))
    scored.sort(key=lambda x: -x[0])
    return scored[:n]

def _log_change(action, target):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "target": target,
                        "by": "core.skills"})
    try:
        subprocess.run(["git", "-C", str(common.root()), "add", "-A"], capture_output=True, timeout=30)
        subprocess.run(["git", "-C", str(common.root()), "commit", "-qm", f"skills: {action} {target}"],
                       capture_output=True, timeout=30)
    except Exception:
        pass

def activate(name):
    src, dst = LIB() / name, ACTIVE() / name
    if dst.exists():
        return "déjà actif"
    if not src.exists():
        raise SystemExit(f"skill inconnu: {name}")
    shutil.copytree(src, dst)
    _log_change("activate", name); build_index()
    return f"activé : {name} (disponible au prochain tour ; sinon /skills ou nouvelle session)"

def deactivate(name):
    dst = ACTIVE() / name
    if not dst.exists():
        return "pas actif"
    if not (LIB() / name).exists():
        shutil.copytree(dst, LIB() / name)
    shutil.rmtree(dst)
    _log_change("deactivate", name); build_index()
    return f"désactivé : {name} (reste dans skills-library)"

def new(name, desc):
    name = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-")
    d = ACTIVE() / name; d.mkdir(parents=True, exist_ok=True)
    (d / "SKILL.md").write_text(f"---\nname: {name}\ndescription: {desc}\n---\n# {name}\n\n## Quand\n\n## Étapes\n1. \n\n## Pièges connus\n", encoding="utf-8")
    _log_change("new", name); build_index()
    return str(d)

if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        print(__doc__); sys.exit(0)
    if a[0] == "index":
        print(f"{len(build_index())} skills indexés")
    elif a[0] == "search":
        n = 10
        if "-n" in a:
            i = a.index("-n"); n = int(a[i + 1]); del a[i:i + 2]
        for s, it in search(" ".join(a[1:]), n):
            print(f"{s:6} [{it['where']}] {it['name']} — {it['description'][:140]}")
    elif a[0] == "activate":
        print(activate(a[1]))
    elif a[0] == "deactivate":
        print(deactivate(a[1]))
    elif a[0] == "show":
        for base in (ACTIVE(), LIB()):
            f = base / a[1] / "SKILL.md"
            if f.exists():
                print(f.read_text(encoding="utf-8")[:6000]); break
    elif a[0] == "new":
        print(new(a[1], " ".join(a[2:])))
