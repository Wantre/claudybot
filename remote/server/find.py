"""Recherche globale (2.19) : conversations, fichiers des projets (noms, texte, documents Office), mémoire, skills, journaux.

Lecture seule, bornée dans le temps, mêmes interdits que l'explorateur de fichiers (secrets, .git...), extraits masqués."""
import os, pathlib, re, time, unicodedata
from core import common, redact
from remote.server import engine, extensions, logs, office, sessions

SKIP = {".git", ".hg", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", "out", "target", "appdata", ".gradle", ".next", "tools"}
TEXT = {".md", ".txt", ".py", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".html", ".css", ".ps1",
        ".sh", ".bat", ".java", ".kt", ".c", ".h", ".cpp", ".cs", ".go", ".rs", ".rb", ".php", ".sql", ".lua", ".csv", ".tsv", ".xml", ".log"}
KINDS = ("conversations", "sens", "fichiers", "memoire", "skills", "journaux")
PER_KIND = 25


def fold(s):
    return "".join(c for c in unicodedata.normalize("NFD", s.lower()) if not unicodedata.combining(c))


def words_of(q):
    return [w for w in re.findall(r"\w+", fold(q or "")) if len(w) > 1][:8]


def snippet(text, words, width=200):
    """Passage autour du premier mot trouvé, sur une seule ligne et sans secret."""
    low = fold(text[:400_000])
    i = max(0, low.find(words[0])) if len(low) == len(text[:400_000]) else max(0, text.lower().find(words[0]))
    cut = text[max(0, i - 70): i + width - 70]
    return " ".join(redact.redact(cut).split())


def _has(text, words):
    t = fold(text)
    return all(w in t for w in words)


def conversations(q, words):
    known = {s["id"]: s for s in engine.apply_meta(sessions.list_sessions(limit=2000))}
    out = []
    for h in engine.search_all(q, PER_KIND):
        s = known.get(h["session_id"]) or {}
        folder = re.split(r"[\\/]", (s.get("cwd") or "").rstrip("\\/"))[-1]
        out.append({"title": s.get("title") or "Conversation", "sub": folder, "snippet": h.get("snippet") or "",
                    "ts": h.get("ts"), "href": "#/chat/" + h["session_id"]})
    # les titres comptent aussi, même si le mot n'est pas dans les messages
    seen = {x["href"] for x in out}
    for s in known.values():
        if len(out) >= PER_KIND:
            break
        if "#/chat/" + s["id"] not in seen and _has(s.get("title") or "", words):
            folder = re.split(r"[\\/]", (s.get("cwd") or "").rstrip("\\/"))[-1]
            out.append({"title": s["title"], "sub": folder, "snippet": "", "ts": s.get("updated"), "href": "#/chat/" + s["id"]})
    return out, False


def meaning(q, words):
    """Recherche par le sens (2.24), si un modèle local est là."""
    from remote.server import semantic
    r = semantic.search(q, 12)
    return r["hits"], r["partial"]


def _roots(roots):
    home = pathlib.Path.home().resolve()
    seen = []
    for r in roots:
        try:
            p = pathlib.Path(r).resolve()
        except OSError:
            continue
        if not p.is_dir() or p == home or p == pathlib.Path(p.anchor) or p in home.parents:
            continue
        if any(p == s or s in p.parents for s in seen):
            continue
        seen = [s for s in seen if p not in s.parents] + [p]
    return seen


def files(q, words, roots, budget=6.0, max_files=8000):
    start, count, by_name, by_text = time.time(), 0, [], []
    partial = False
    for root in _roots(roots):
        for base, dirs, names in os.walk(root):
            rel_base = pathlib.Path(base).relative_to(root)
            dirs[:] = sorted(d for d in dirs if d.lower() not in SKIP and not d.startswith(".") and not engine.DENY.search(d)) if len(rel_base.parts) < 7 else []
            for n in names:
                if engine.DENY.search(n):
                    continue
                count += 1
                if count > max_files or time.time() - start > budget:
                    partial = True
                    break
                f = pathlib.Path(base, n)
                rel = (rel_base / n).as_posix()
                hit = {"title": n, "sub": f"{root.name} / {rel}", "cwd": str(root), "file": rel, "snippet": ""}
                if _has(n, words):
                    by_name.append(hit)
                    continue
                if len(by_text) >= PER_KIND:
                    continue
                try:
                    size, ext = f.stat().st_size, f.suffix.lower()
                    if ext in TEXT and size <= 300_000:
                        text = f.read_text(encoding="utf-8", errors="ignore")
                    elif office.kind_of(n) and size <= 5 * 1048576:
                        text = office.text(f)
                    else:
                        continue
                except OSError:
                    continue
                if _has(text, words):
                    by_text.append({**hit, "snippet": snippet(text, words)})
            if partial:
                break
        if partial:
            break
    return (by_name[:PER_KIND] + by_text)[:PER_KIND], partial


def _memory_files(roots):
    claude = sessions.claude_home()
    yield from ((f, "Mémoire de ClaudyBot", f.relative_to(common.p("memory")).as_posix()) for f in sorted(common.p("memory").rglob("*.md")))
    if (claude / "CLAUDE.md").is_file():
        yield claude / "CLAUDE.md", "Instructions personnelles", "CLAUDE.md"
    for f in sorted(claude.glob("projects/*/memory/*.md")):
        yield f, "Mémoire de projet", f.name
    for r in _roots(roots):
        if (r / "CLAUDE.md").is_file():
            yield r / "CLAUDE.md", "Instructions du projet " + r.name, "CLAUDE.md"


def memory(q, words, roots):
    out = []
    for f, where, name in _memory_files(roots):
        try:
            text = f.read_text(encoding="utf-8", errors="ignore")[:200_000]
        except OSError:
            continue
        for line in text.splitlines():
            if _has(line, words):
                out.append({"title": name, "sub": where, "snippet": snippet(line, words), "href": "#/memoire"})
                break
        if len(out) >= PER_KIND:
            return out, True
    return out, False


def skills(q, words):
    out = []
    for s in extensions.skills_list(limit=2000)["skills"]:
        if _has(s["name"] + " " + s["description"], words):
            out.append({"title": s["name"], "sub": "Actif" if s["where"] == "active" else "Bibliothèque", "snippet": s["description"], "href": "#/skills?q=" + s["name"]})
    return out[:PER_KIND], len(out) > PER_KIND


def journal(q, words):
    lines = [x for x in logs.tail(1500) if _has(x["msg"], words)]
    return [{"title": x["msg"].splitlines()[0][:90] if x["msg"] else "", "sub": "Serveur" if x["src"] == "server" else "Audit", "ts": x["ts"],
             "snippet": "", "level": x["level"], "href": "#/journaux"} for x in reversed(lines[-PER_KIND:])], len(lines) > PER_KIND


def search(q, roots, kinds=None):
    """{groups: [{kind, hits, partial}], words, ms}"""
    words = words_of(q)
    start = time.time()
    if not words:
        return {"groups": [], "words": [], "ms": 0}
    todo = [k for k in KINDS if not kinds or k in kinds]
    if "sens" in todo:
        from remote.server import semantic
        if not semantic.model():
            todo.remove("sens")   # pas de modèle sur ce PC : le groupe n'apparaît pas
    run = {"conversations": lambda: conversations(q, words), "sens": lambda: meaning(q, words), "fichiers": lambda: files(q, words, roots), "memoire": lambda: memory(q, words, roots),
           "skills": lambda: skills(q, words), "journaux": lambda: journal(q, words)}
    groups = []
    for k in todo:
        try:
            hits, partial = run[k]()
        except Exception as e:   # un domaine en panne ne doit pas cacher les autres
            logs.exc("recherche " + k, e)
            groups.append({"kind": k, "hits": [], "partial": False, "error": "recherche impossible ici"})
            continue
        groups.append({"kind": k, "hits": hits, "partial": partial})
    return {"groups": groups, "words": words, "ms": int((time.time() - start) * 1000)}
