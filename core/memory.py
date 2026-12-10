"""Memory system (Grok Bot style): world / profile / behavior / workstreams / journal.

Files under memory/: profile.md, behavior.md, world.md, workstreams/<slug>.md, journal/YYYY-MM.md
One fact per line: "- (YYYY-MM-DD) fact". Secrets/PII are refused (core.redact).
CLI: python -m core.memory add <profile|behavior|world|journal|workstream:<slug>> "fait"
     python -m core.memory search "mots" | context | list
"""
import sys, re, datetime
from . import common, redact

TYPES = ("profile", "behavior", "world", "journal")

def _file(kind: str):
    m = common.p("memory")
    if kind.startswith("workstream:"):
        slug = re.sub(r"[^a-z0-9-]+", "-", kind.split(":", 1)[1].lower()).strip("-")
        return m / "workstreams" / f"{slug}.md"
    if kind == "journal":
        return m / "journal" / f"{datetime.date.today():%Y-%m}.md"
    if kind not in TYPES:
        raise SystemExit(f"type inconnu: {kind}")
    return m / f"{kind}.md"

def add(kind: str, fact: str) -> str:
    fact = " ".join(fact.split())
    if redact.find(fact):
        raise SystemExit("REFUSÉ : le fait contient un secret ou une donnée personnelle (adresse, mail, tél, carte, jeton).")
    f = _file(kind)
    f.parent.mkdir(parents=True, exist_ok=True)
    if not f.exists():
        f.write_text(f"# {kind}\n\n", encoding="utf-8")
    existing = f.read_text(encoding="utf-8")
    if fact.lower() in existing.lower():
        return "déjà connu"
    with open(f, "a", encoding="utf-8") as h:
        if not existing.endswith("\n"):
            h.write("\n")
        h.write(f"- ({datetime.date.today()}) {fact}\n")
    return f"ajouté à {f.relative_to(common.root())}"

def search(q: str, limit=20):
    words = [w for w in re.findall(r"\w+", q.lower()) if len(w) > 2]
    hits = []
    for f in common.p("memory").rglob("*.md"):
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.startswith("- "):
                s = sum(w in line.lower() for w in words)
                if s:
                    hits.append((s, f.relative_to(common.p("memory")).as_posix(), line))
    hits.sort(key=lambda h: -h[0])
    return hits[:limit]

def _facts(path, n):
    if not path.exists():
        return []
    return [l for l in path.read_text(encoding="utf-8").splitlines() if l.startswith("- ")][-n:]

def context(max_chars=3500) -> str:
    m = common.p("memory")
    parts = ["[MÉMOIRE ClaudyBot]"]
    parts += ["Profil :"] + _facts(m / "profile.md", 25)
    parts += ["Règles de comportement :"] + _facts(m / "behavior.md", 25)
    ws = sorted((m / "workstreams").glob("*.md"))
    if ws:
        parts.append("Chantiers (détail : memory/workstreams/<nom>.md) : " + ", ".join(w.stem for w in ws))
    txt = "\n".join(parts)
    return txt[:max_chars]

if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        print(__doc__); sys.exit(0)
    if a[0] == "add" and len(a) >= 3:
        print(add(a[1], " ".join(a[2:])))
    elif a[0] == "search":
        for s, f, l in search(" ".join(a[1:])):
            print(f"{f}: {l}")
    elif a[0] == "context":
        print(context())
    elif a[0] == "list":
        for f in sorted(common.p("memory").rglob("*.md")):
            print(f.relative_to(common.root()), len(_facts(f, 10**6)))
