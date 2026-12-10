"""Accueil « Agents » de ClaudyBot (profil privé de Monsieur) : agents groupés en sections repliables, avatar, aperçu du dernier
message, conversations de chaque agent, et préparation d'une vraie session Claude Code avec l'agent (personnalité, skills,
dossier, historique). Lecture seule sur les conversations ; les seules écritures sont :
- agents/<slug>/agent.json (champ folder = section, avatar) via le studio (versionné, réversible) ;
- <projets ClaudyBot>/agents/<slug>/.claude/agents/<slug>.md : copie du sous-agent généré, dans le dossier de l'agent
  (jamais dans un projet de Monsieur) pour que `--agent <slug>` marche quel que soit le compte Claude actif ;
- state/agent-home.json : ordre des sections, agent mis en avant.
Lien conversation → agent : tours lancés avec cet agent (remote-runs.jsonl), dossier de l'agent (…/agents/<slug>,
…/imported/<slug>), et index state/agent-sessions.json (conversations rattachées à la main ou par l'import)."""
import os, pathlib, re, shutil, time
from core import common

SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{1,46}$")
DEFAULT_SECTION = "Agents"
# Sections proposées tant que Monsieur n'a pas rangé l'agent lui-même (champ folder du studio). Ordre = ordre d'affichage.
RULES = [("Trading", r"trad|quant|bourse|crypto|croupier|invest(?!ig)"),
         ("Navigator", r"argus|navigat|investig|sentinel|trajet|phone|appareil"),
         ("Web", r"web|design|site|landing"),
         ("Insta", r"insta|r[ée]?seau|rseaux|influen|scrap|vinted|outfit"),
         ("Création", r"studio|vid[ée]o|dj|music|mod|minecraft|ombre|psycho|meet"),
         ("Maison", r"gardien|maison|domotique|" + common.private("AGENT_HOME_WORDS", r"(?!)"))]
SHAPES = ["blob", "drop", "star", "round", "cloud", "leaf"]
PALETTE = ["#D97757", "#1FA58C", "#3B82F6", "#8B5CF6", "#E0A33A", "#E05D7A", "#4FB3D9", "#7C9A3D"]

def _cfg():
    return common.load_json(common.state("agent-home.json"), {}) or {}

def _save_cfg(c):
    common.save_json(common.state("agent-home.json"), c)

def _h(s):
    return sum((i + 1) * ord(ch) for i, ch in enumerate(s or ""))

def avatar(a):
    """Avatar stable : forme + couleur tirées du slug (ou choisies dans le studio), ou emoji / image choisie."""
    av = a.get("avatar") or ""
    col = a.get("avatar_color") or (a.get("color") if str(a.get("color") or "").startswith("#") else None)
    h = _h(a.get("slug"))
    out = {"shape": a.get("avatar_shape") or SHAPES[h % len(SHAPES)], "color": col or PALETTE[(h // 7) % len(PALETTE)]}
    if av and len(av) <= 8:
        out["emoji"] = av
    return out

def guess_section(a):
    txt = f"{a.get('slug', '')} {a.get('name', '')}".lower()
    for name, rx in RULES:
        if re.search(rx, txt):
            return name
    return DEFAULT_SECTION

def agents_root():
    return common.p("agents")

def _agents():
    out = []
    if not agents_root().exists():
        return out
    for f in sorted(agents_root().glob("*/agent.json")):
        a = common.load_json(f, None)
        if not a:
            continue
        a.setdefault("slug", f.parent.name)
        a["purpose"] = a.get("purpose") or a.get("description") or ""
        out.append(a)
    return out

def _blocked(a):
    rx = common.import_block()
    return bool(rx.search(f"{a.get('slug', '')} {a.get('name', '')}"))

def agent_cwd(slug, create=False):
    """Dossier de travail de l'agent : imported/<slug> s'il existe (conversations importées), sinon agents/<slug>."""
    from remote.server.storage import path_for
    base = pathlib.Path(path_for("projects", ensure=create))
    for c in (base / "agents" / slug, base / "imported" / slug):
        if c.is_dir():
            return c
    c = base / "agents" / slug
    if create:
        c.mkdir(parents=True, exist_ok=True)
        rd = c / "README.md"
        if not rd.exists():
            rd.write_text(f"# {slug}\n\nDossier de travail de l'agent (créé par ClaudyBot). Ses conversations reprennent ici.\n", encoding="utf-8")
    return c

def _index():
    return common.load_json(common.state("agent-sessions.json"), {}) or {}

def link(session_id, slug):
    if not session_id or not SLUG.match(slug or ""):
        return
    d = _index()
    if d.get(session_id) != slug:
        d[session_id] = slug; common.save_json(common.state("agent-sessions.json"), d)

def _cwd_slug(cwd):
    parts = [x.lower() for x in pathlib.PurePath(str(cwd or "").replace("\\", "/")).parts]
    for i, x in enumerate(parts[:-1]):
        if x in ("agents", "imported") and SLUG.match(parts[i + 1]):
            return parts[i + 1]
    return None

def session_map(sessions_list):
    """session_id → slug de l'agent."""
    m = {}
    for s in sessions_list:
        sl = _cwd_slug(s.get("cwd"))
        if sl:
            m[s["id"]] = sl
    for r in common.read_jsonl(common.state("remote-runs.jsonl"))[-5000:]:
        if r.get("agent") and r.get("session"):
            m[r["session"]] = r["agent"]
    m.update(_index())
    return m

def session_agent(session_id, cwd=None):
    """Agent d'une conversation : {slug, name, avatar} ou None."""
    sl = _index().get(session_id) or _cwd_slug(cwd)
    if not sl:
        for r in reversed(common.read_jsonl(common.state("remote-runs.jsonl"))[-5000:]):
            if r.get("session") == session_id and r.get("agent"):
                sl = r["agent"]; break
    if not sl:
        return None
    a = next((x for x in _agents() if x["slug"] == sl), None)
    if not a or _blocked(a):
        return None
    return {"slug": sl, "name": a.get("name") or sl, "avatar": avatar(a)}

def home(sessions_list):
    c = _cfg(); smap = session_map(sessions_list)
    by_agent = {}
    for s in sessions_list:   # triées du plus récent au plus ancien
        sl = smap.get(s["id"])
        if sl:
            e = by_agent.setdefault(sl, {"count": 0, "last": None})
            e["count"] += 1
            if not e["last"]:
                e["last"] = {"session": s["id"], "title": s.get("title"), "updated": s.get("updated"), "role": (s.get("last") or {}).get("role"),
                             "text": ((s.get("last") or {}).get("text") or "").strip().replace("\n", " ")[:160]}
    sections = {}
    hero = None
    hero_slug = c.get("hero") or "j-a-r-v-i-s-agent"
    for a in _agents():
        if _blocked(a) or not a.get("enabled", True):
            continue
        conv = by_agent.get(a["slug"], {"count": 0, "last": None})
        item = {"slug": a["slug"], "name": a.get("name") or a["slug"], "purpose": a["purpose"][:200], "avatar": avatar(a),
                "section": a.get("folder") or guess_section(a), "guessed": not a.get("folder"), "model": a.get("model"),
                "source": a.get("source"), "conversations": conv["count"], "last": conv["last"]}
        if a["slug"] == hero_slug:
            hero = item; continue
        sections.setdefault(item["section"], []).append(item)
    order = c.get("order") or [n for n, _ in RULES] + [DEFAULT_SECTION]
    names = sorted(sections, key=lambda n: (order.index(n) if n in order else len(order), n.lower()))
    out = []
    for n in names:
        items = sorted(sections[n], key=lambda x: ((x["last"] or {}).get("updated") or "", x["name"].lower()), reverse=True)
        items.sort(key=lambda x: 0 if x["last"] else 1)   # stable : les agents avec conversation d'abord, plus récents en tête
        out.append({"name": n, "agents": items})
    return {"hero": hero, "sections": out, "order": order}

def agent_detail(slug, sessions_list):
    if not SLUG.match(slug or ""):
        return None
    a = next((x for x in _agents() if x["slug"] == slug), None)
    if not a or _blocked(a):
        return None
    smap = session_map(sessions_list)
    convs = [{"id": s["id"], "title": s.get("title"), "updated": s.get("updated"), "messages": s.get("messages"), "cwd": s.get("cwd"),
              "last": s.get("last")} for s in sessions_list if smap.get(s["id"]) == slug]
    from remote.server import convsync
    for c in convs:   # empreinte de fin de conversation : la synchro entre PC ne recopie que ce qui a changé
        try:
            c["sig"] = convsync.sig(c["id"])
        except OSError:
            pass
    persona = agents_root() / slug / "AGENT.md"
    ptxt = persona.read_text(encoding="utf-8", errors="replace") if persona.exists() else ""
    skills = agent_skills(a, ptxt)
    mem = [{k: v for k, v in m.items() if k != "_path"} for m in agent_memory(slug, [c.get("cwd") for c in convs])]
    return {"slug": slug, "name": a.get("name") or slug, "purpose": a["purpose"], "avatar": avatar(a),
            "section": a.get("folder") or guess_section(a), "model": a.get("model"), "effort": a.get("effort"), "source": a.get("source"),
            "skills": skills, "persona": ptxt[:60000], "persona_chars": len(ptxt), "memory": mem, "memory_files": len(mem),
            "cwd": str(agent_cwd(slug)), "conversations": convs}

# ------------------------------------------------------------------ skills et mémoire réels d'un agent
SKREF = [re.compile(r"(?:sand-workflow|skill)[:/ ]`?([a-z0-9][a-z0-9._-]{1,62})"), re.compile(r"\[([a-z0-9][a-z0-9._-]{2,62})\]\([a-z0-9-]+:")]

def _skill_where(n):
    for base, w in ((common.p(".claude", "skills"), "actif"), (common.p("skills-library"), "bibliothèque")):
        if (base / n / "SKILL.md").exists():
            return base / n, w
    return None, None

def agent_skills(a, persona=""):
    """Skills de l'agent : sa liste (studio) + ceux que ses instructions citent (fiches Grok Bot : [x](sand-workflow:x))."""
    names = list(dict.fromkeys([*(a.get("skills") or []), *(a.get("preload_skills") or [])]))
    cited = []
    for rx in SKREF:
        cited += rx.findall(persona or "")
    for n in dict.fromkeys(cited):
        if n not in names:
            names.append(n)
    off = set(a.get("skills_off") or [])
    names = [n for n in names if n not in off]
    out = []
    for n in names[:80]:
        d, w = _skill_where(n)
        desc = ""
        if d:
            try:
                t = (d / "SKILL.md").read_text(encoding="utf-8", errors="replace")[:3000]
                m = re.search(r"^description:\s*(.+)$", t, re.M); desc = (m.group(1).strip().strip('"') if m else "")[:200]
            except OSError:
                pass
        out.append({"name": n, "installed": bool(d), "where": w, "description": desc, "cited": n not in (a.get("skills") or []) and n not in (a.get("preload_skills") or [])})
    return out

def sync_agent_skills(slug, skills):
    """Copie les skills installés de l'agent dans agents/<slug>/.claude/skills (dossier passé en --add-dir : chargés pour de vrai).
    Ne supprime que les copies faites par ClaudyBot (marquées .cb-managed)."""
    dst = agents_root() / slug / ".claude" / "skills"
    want = {s["name"] for s in skills if s["installed"]}
    try:
        if dst.exists():
            for d in dst.iterdir():
                if d.is_dir() and d.name not in want and (d / ".cb-managed").exists():
                    shutil.rmtree(d, ignore_errors=True)
        for n in want:
            src, _ = _skill_where(n); t = dst / n
            if src and (not t.exists() or (t / ".cb-managed").exists() and (src / "SKILL.md").stat().st_mtime > (t / "SKILL.md").stat().st_mtime):
                if t.exists():
                    shutil.rmtree(t, ignore_errors=True)
                shutil.copytree(src, t); (t / ".cb-managed").write_text("copie ClaudyBot", encoding="utf-8")
    except OSError:
        pass

def _claude_mem_dir(cwd):
    from remote.server import sessions
    return sessions.claude_home() / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(cwd)) / "memory"

def agent_memory(slug, cwds=()):
    """Mémoire réelle de l'agent : notes importées + mémoire écrite par Claude dans les conversations de l'agent."""
    items, seen = [], set()
    bases = [("agent", agents_root() / slug / "memory")] + [("claude", _claude_mem_dir(c)) for c in dict.fromkeys([str(agent_cwd(slug)), *cwds]) if c]
    for kind, base in bases:
        if not base.exists():
            continue
        for f in sorted(base.rglob("*")):
            if not f.is_file() or f.suffix.lower() not in (".md", ".txt", ".json") or str(f) in seen:
                continue
            seen.add(str(f)); st = f.stat()
            items.append({"id": len(items), "name": f.name, "kind": kind, "rel": f.relative_to(base).as_posix(), "size": st.st_size,
                          "updated": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(st.st_mtime)), "_path": str(f)})
    return items

def set_skills(slug, add=(), remove=()):
    """Ajoute ou retire des skills d'un agent (studio : versionné). Retirer un skill cité par ses instructions le met en « off »."""
    from remote.server import studio
    cur = studio.get(slug) or {}
    sk = [x for x in (cur.get("skills") or [])]; off = [x for x in (cur.get("skills_off") or [])]
    for n in add or ():
        if not re.match(r"^[a-z0-9][a-z0-9._-]{0,63}$", n or ""):
            raise ValueError("nom de skill invalide")
        if n not in sk: sk.append(n)
        if n in off: off.remove(n)
    for n in remove or ():
        if n in sk: sk.remove(n)
        if n not in off: off.append(n)
    a = studio.update(slug, {"skills": sk, "skills_off": off, "why": "skills : " + ", ".join([f"+{x}" for x in add or ()] + [f"-{x}" for x in remove or ()])})
    pf = agents_root() / slug / "AGENT.md"
    sync_agent_skills(slug, agent_skills(a, pf.read_text(encoding="utf-8", errors="replace") if pf.exists() else ""))
    return a

def memory_read(slug, idx, cwds=()):
    it = next((x for x in agent_memory(slug, cwds) if x["id"] == int(idx)), None)
    if not it:
        return None
    return {"name": it["name"], "kind": it["kind"], "text": pathlib.Path(it["_path"]).read_text(encoding="utf-8", errors="replace")[:200_000]}

def picker():
    """Agents proposés dans le choix d'agent d'une conversation (tous les agents de Monsieur, sauf bloqués)."""
    out = []
    for a in _agents():
        if _blocked(a) or a.get("enabled") is False:
            continue
        out.append({"slug": a["slug"], "name": a.get("name") or a["slug"], "model": a.get("model"), "role": a.get("folder") or guess_section(a),
                    "purpose": (a.get("purpose") or "")[:140], "avatar": avatar(a)})
    return sorted(out, key=lambda x: (x["role"], x["name"].lower()))

def inline_args(slug):
    """Définition complète de l'agent passée à Claude (--agents <fichier>) : l'agent reprend n'importe quelle conversation,
    quel que soit son dossier, avec ses instructions et ses skills."""
    a = next((x for x in _agents() if x["slug"] == slug), None)
    if not a or _blocked(a):
        return []
    pf = agents_root() / slug / "AGENT.md"
    persona = pf.read_text(encoding="utf-8", errors="replace") if pf.exists() else (a.get("purpose") or "")
    sk = [x["name"] for x in agent_skills(a, persona) if x["installed"]]
    d = {"description": (a.get("purpose") or a.get("name") or slug)[:400],
         "prompt": persona + ("\n\nSkills à utiliser : " + ", ".join(sk) if sk else "")}
    if a.get("model") in ("opus", "sonnet", "haiku"):
        d["model"] = a["model"]
    f = common.state("agents-inline", f"{slug}.json")
    f.parent.mkdir(parents=True, exist_ok=True)
    import json
    f.write_text(json.dumps({slug: d}, ensure_ascii=False), encoding="utf-8")
    return ["--agents", str(f)]

def subagent_md(slug):
    """Le sous-agent Claude Code de cet agent (généré par le registre, ou fiche importée en secours)."""
    for f in (common.p(".claude", "agents", f"{slug}.md"), common.p("core", "claude-agents", f"{slug}.md")):
        if f.exists():
            return f
    return None

def prepare(slug, cwd):
    """Avant un tour avec un agent : rend `--agent <slug>` résolvable depuis le dossier du tour, sans toucher aux projets de
    Monsieur (copie seulement dans un dossier d'agent géré par ClaudyBot). Renvoie la liste des dossiers à ajouter (--add-dir)."""
    if not SLUG.match(slug or "") or not cwd:
        return []
    src = subagent_md(slug)
    if src and _cwd_slug(cwd) == slug:
        dst = pathlib.Path(cwd) / ".claude" / "agents" / f"{slug}.md"
        try:
            if not dst.exists() or dst.read_bytes() != src.read_bytes():
                dst.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(src, dst)
        except OSError:
            pass
    d = agents_root() / slug
    if d.is_dir():
        a = next((x for x in _agents() if x["slug"] == slug), {}) or {}
        pf = d / "AGENT.md"
        sync_agent_skills(slug, agent_skills(a, pf.read_text(encoding="utf-8", errors="replace") if pf.exists() else ""))
    return [str(d)] if d.is_dir() else []

def set_section(slug, section):
    """Range un agent dans une section (passe par le studio : version + retour arrière)."""
    from remote.server import studio
    section = (section or "").strip()[:40]
    return studio.update(slug, {"folder": section, "why": f"section « {section or 'aucune'} »"})

def set_order(order):
    if not isinstance(order, list) or any(not isinstance(x, str) or len(x) > 40 for x in order):
        raise ValueError("ordre invalide")
    c = _cfg(); c["order"] = order[:50]; _save_cfg(c)
    return {"order": c["order"]}

def set_hero(slug):
    if slug and not SLUG.match(slug):
        raise ValueError("agent invalide")
    c = _cfg(); c["hero"] = slug or ""; _save_cfg(c)
    return {"hero": c["hero"]}
