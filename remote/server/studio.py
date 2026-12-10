"""Studio d'agents ClaudyBot : agents en dossiers (agents/<slug>/agent.json + AGENT.md), galerie de modèles, politiques,
évaluations, versions avec retour arrière, corbeille restaurable. Chaque écriture : copie de l'état précédent dans
state/studio-versions/<slug>/<ts>/ + ligne dans state/changes.jsonl ; puis régénération du registre (.claude/agents/<slug>.md).
L'agent bloqué par la config (import_block) ne peut jamais être créé."""
import json, os, pathlib, re, shutil, subprocess, threading, time
from core import common, redact

SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{1,46}$")
MODELS = ["sonnet", "opus", "haiku", "fable", "inherit"]
EFFORTS = ["low", "medium", "high", "xhigh", "max"]
COLORS = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink"]
MODES = ["default", "plan", "acceptEdits"]
TOOLS = ["Read", "Grep", "Glob", "Edit", "Write", "Bash", "WebFetch", "WebSearch", "Task", "TodoWrite", "NotebookEdit"]
FIELDS = {"name", "purpose", "model", "effort", "color", "keywords", "skills", "preload_skills", "tools", "disallowed_tools",
          "permission_mode", "skills_off", "folder", "avatar", "avatar_color", "avatar_shape", "machine", "enabled", "evals",
          "policy", "eval_guard"}
POLICIES = ("", "ask", "read", "auto")   # droits de l'agent : comme le réglage général, toujours demander, lecture seule, autonome

def _blocked_re():
    return common.import_block()

def adir():
    return common.p("agents")

def _slugify(s):
    import unicodedata
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:46] or "agent"

def _log(action, slug, **kw):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "studio-" + action, "agent": slug, "by": "remote.studio", **kw})

def _regen():
    try:
        from core import learn
        learn.registry()
    except Exception as e:   # registre non bloquant : le dossier de l'agent reste la source de vérité
        common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "studio regen", "error": repr(e)[:200]})

def _read(slug):
    d = adir() / slug
    a = common.load_json(d / "agent.json", None)
    if not a:
        return None
    a.setdefault("slug", slug); a.setdefault("folder", ""); a.setdefault("enabled", True)
    a["persona"] = (d / "AGENT.md").read_text(encoding="utf-8", errors="replace") if (d / "AGENT.md").exists() else ""
    return a

def list_agents():
    out = []
    usage = {}
    for r in common.read_jsonl(common.state("subagents.jsonl")):
        usage[r.get("agent")] = usage.get(r.get("agent"), 0) + 1
    if not adir().exists():
        return out
    for f in sorted(adir().glob("*/agent.json")):
        a = common.load_json(f, None)
        if not a:
            continue
        ev = common.load_json(f.parent / "evals-last.json", None)
        out.append({"slug": a.get("slug", f.parent.name), "name": a.get("name", f.parent.name), "purpose": (a.get("purpose") or "")[:200],
                    "model": a.get("model"), "effort": a.get("effort"), "color": a.get("color"), "avatar": a.get("avatar"),
                    "folder": a.get("folder", ""), "enabled": a.get("enabled", True), "source": a.get("source"),
                    "skills": len(a.get("skills", [])), "tools": a.get("tools"), "uses": usage.get(a.get("slug"), 0),
                    "eval": {"score": ev["score"], "ts": ev["ts"]} if ev else None, "versions": len(versions(f.parent.name))})
    return out

def folders():
    tree = {}
    for a in list_agents():
        tree[a["folder"]] = tree.get(a["folder"], 0) + 1
    return [{"path": k, "count": v} for k, v in sorted(tree.items())]

def get(slug):
    if not SLUG.match(slug or ""):
        return None
    a = _read(slug)
    if not a:
        return None
    d = adir() / slug
    a["memory_files"] = sorted(p.name for p in (d / "memory").glob("*") if p.is_file()) if (d / "memory").exists() else []
    a["versions"] = versions(slug)
    a["evals_last"] = common.load_json(d / "evals-last.json", None)
    a["generated"] = (common.p(".claude", "agents", f"{slug}.md")).exists()
    return a

def _validate(a):
    if not (a.get("name") or "").strip():
        raise ValueError("nom obligatoire")
    if _blocked_re().search((a.get("name") or "") + " " + (a.get("purpose") or "") + " " + a.get("slug", "")):
        raise ValueError("cet agent est bloqué par la configuration (jamais porté ni créé)")
    if a.get("model") and a["model"] not in MODELS and not re.match(r"^claude-[\w.-]+$", a["model"]):
        raise ValueError("modèle inconnu")
    if a.get("effort") and a["effort"] not in EFFORTS:
        raise ValueError("effort inconnu")
    if a.get("permission_mode") and a["permission_mode"] not in MODES:
        raise ValueError("mode de permission inconnu")
    if a.get("policy") not in (None, *POLICIES):
        raise ValueError("droits inconnus")
    if a.get("eval_guard") not in (None, True, False):
        raise ValueError("garde-fou invalide")
    for k in ("tools", "disallowed_tools"):
        if a.get(k) is not None and (not isinstance(a[k], list) or any(not re.match(r"^[\w.*:()\- ]{1,80}$", t) for t in a[k])):
            raise ValueError(f"{k} invalide")
    f = a.get("folder") or ""
    if f and (not re.match(r"^[\w À-ÿ'&-]{1,40}(/[\w À-ÿ'&-]{1,40}){0,3}$", f) or ".." in f):
        raise ValueError("nom de dossier invalide")
    if len(a.get("persona") or "") > 60000:
        raise ValueError("persona trop longue (60 000 caractères max)")

def _snapshot(slug, why):
    d = adir() / slug
    if not d.exists():
        return None
    ts = time.strftime("%Y%m%d-%H%M%S") + f"-{int(time.time() * 1000) % 1000:03d}"
    v = common.state("studio-versions", slug, ts); v.mkdir(parents=True, exist_ok=True)
    for n in ("agent.json", "AGENT.md", "evals.json"):
        if (d / n).exists():
            shutil.copy2(d / n, v / n)
    (v / "why.txt").write_text(why, encoding="utf-8")
    return ts

def versions(slug):
    base = common.state("studio-versions", slug)
    if not base.exists():
        return []
    out = []
    for v in sorted(base.iterdir(), reverse=True):
        if v.is_dir():
            out.append({"id": v.name, "why": (v / "why.txt").read_text(encoding="utf-8") if (v / "why.txt").exists() else ""})
    return out[:50]

def _write(slug, a, persona):
    d = adir() / slug
    (d / "memory").mkdir(parents=True, exist_ok=True); (d / "routines").mkdir(exist_ok=True)
    data = {k: v for k, v in a.items() if k in FIELDS or k in ("slug", "role", "source", "created", "updated")}
    data["slug"] = slug; data["updated"] = common.iso()
    common.save_json(d / "agent.json", data)
    (d / "AGENT.md").write_text(redact.redact(persona or f"# {a['name']}\n\n{a.get('purpose', '')}\n"), encoding="utf-8")

def create(b):
    a = {k: b[k] for k in FIELDS if k in b}
    a.setdefault("model", "sonnet"); a.setdefault("effort", "medium"); a.setdefault("enabled", True); a.setdefault("purpose", "")
    slug = b.get("slug") or _slugify(a.get("name"))
    if not SLUG.match(slug):
        raise ValueError("identifiant invalide")
    base = slug; i = 2
    while (adir() / slug).exists():
        slug = f"{base}-{i}"; i += 1
    a["slug"] = slug; a["persona"] = b.get("persona", ""); a["created"] = common.iso(); a["source"] = b.get("source") or "studio"
    _validate(a)
    _write(slug, a, a.pop("persona"))
    _log("create", slug, undo=f"POST /api/studio/agent/{slug}/delete (corbeille restaurable)")
    _regen()
    return get(slug)

def update(slug, b):
    cur = _read(slug)
    if not cur:
        raise KeyError("agent inconnu")
    persona = b.get("persona", cur.get("persona"))
    a = dict(cur); a.update({k: b[k] for k in FIELDS if k in b})
    a["persona"] = persona
    _validate(a)
    vid = _snapshot(slug, b.get("why") or "modification depuis le studio")
    a.pop("persona", None)
    _write(slug, a, persona)
    _log("update", slug, version=vid, undo=f"POST /api/studio/agent/{slug}/restore {{\"version\":\"{vid}\"}}")
    _regen()
    if a.get("eval_guard") and a.get("evals") and (persona or "").strip() != (cur.get("persona") or "").strip():
        threading.Thread(target=guard, args=(slug, vid), daemon=True).start()
    return get(slug)


def guard(slug, vid, runner=None):
    """Après un changement d'instructions : rejoue les évaluations ; si le score baisse, l'ancienne version revient."""
    from remote.server import push, logs
    try:
        before = common.load_json(adir() / slug / "evals-last.json", None)
        tested = (_read(slug) or {}).get("persona")
        rep = run_evals(slug)
        name = (_read(slug) or {}).get("name") or slug
        if rep.get("regression") and (_read(slug) or {}).get("persona") == tested:   # rien n'a été retouché entre-temps
            restore(slug, vid)
            common.save_json(adir() / slug / "evals-last.json", {**before, "reverted": {"ts": common.iso(), "score": rep["score"]}})
            _log("eval-guard-revert", slug, score=rep["score"], before=rep["prev"], undo="Fiche de l'agent › Versions")
            push.notify("Changement annulé", f"{name} : évaluations tombées de {rep['prev']} à {rep['score']} sur 100, l'ancienne version est revenue.",
                        f"/#/agent/{slug}", "info")
        return rep
    except Exception as e:
        logs.exc("garde-fou", e)

def restore(slug, vid):
    if not re.match(r"^[\d-]+$", vid or ""):
        raise ValueError("version invalide")
    v = common.state("studio-versions", slug, vid)
    if not v.exists() or not (adir() / slug).exists():
        raise KeyError("version inconnue")
    cur = _snapshot(slug, f"avant retour à la version {vid}")
    for n in ("agent.json", "AGENT.md", "evals.json"):
        if (v / n).exists():
            shutil.copy2(v / n, adir() / slug / n)
    _log("restore", slug, version=vid, undo=f"restaurer la version {cur}")
    _regen()
    return get(slug)

def duplicate(slug):
    a = _read(slug)
    if not a:
        raise KeyError("agent inconnu")
    b = {k: a[k] for k in FIELDS if k in a}
    b["name"] = a["name"] + " (copie)"; b["persona"] = a["persona"]; b["slug"] = slug + "-copie"
    return create(b)

def trash(slug):
    d = adir() / slug
    if not SLUG.match(slug) or not d.exists():
        raise KeyError("agent inconnu")
    t = common.state("studio-trash"); t.mkdir(parents=True, exist_ok=True)
    dest = t / f"{slug}--{time.strftime('%Y%m%d-%H%M%S')}"
    shutil.move(str(d), str(dest))
    gen = common.p(".claude", "agents", f"{slug}.md")   # fichier généré par ClaudyBot (jamais un fichier écrit à la main)
    if gen.exists() and f"agents/{slug}/" in gen.read_text(encoding="utf-8", errors="replace"):
        gen.unlink()
    _log("trash", slug, to=str(dest), undo=f"POST /api/studio/trash/restore {{\"id\":\"{dest.name}\"}}")
    _regen()
    return {"ok": True, "trash_id": dest.name}

def trash_list():
    t = common.state("studio-trash")
    return [{"id": p.name, "slug": p.name.split("--")[0], "name": (common.load_json(p / "agent.json", {}) or {}).get("name", p.name)}
            for p in sorted(t.iterdir(), reverse=True)] if t.exists() else []

def trash_restore(tid):
    src = common.state("studio-trash", tid)
    if not re.match(r"^[a-z0-9-]+--[\d-]+$", tid or "") or not src.exists():
        raise KeyError("élément inconnu")
    slug = tid.split("--")[0]
    if (adir() / slug).exists():
        raise ValueError("un agent porte déjà cet identifiant")
    shutil.move(str(src), str(adir() / slug))
    _log("trash-restore", slug); _regen()
    return get(slug)

def move_folder(old, new):
    n = 0
    for a in list_agents():
        f = a["folder"] or ""
        if f == old or f.startswith(old + "/"):
            update(a["slug"], {"folder": (new + f[len(old):]).strip("/"), "why": f"dossier {old} → {new}"}); n += 1
    return {"moved": n}

# ------------------------------------------------------------------ galerie
GALLERY = [
    {"id": "relecteur", "name": "Relecteur de code", "avatar": "🔍", "color": "blue", "model": "sonnet", "effort": "high", "folder": "Code",
     "purpose": "Relit un diff ou un fichier : bugs, sécurité, lisibilité. Rend une liste priorisée, jamais de modification directe.",
     "tools": ["Read", "Grep", "Glob", "Bash"], "disallowed_tools": ["Edit", "Write"], "permission_mode": "plan",
     "persona": "Tu relis du code comme un senior exigeant et bienveillant. Classe tes remarques : bloquant, important, détail. Cite fichier:ligne.",
     "evals": [{"prompt": "Relis : def div(a,b): return a/b", "expect": ["zéro|zero|ZeroDivision"]}]},
    {"id": "testeur", "name": "Testeur", "avatar": "🧪", "color": "green", "model": "sonnet", "effort": "medium", "folder": "Code",
     "purpose": "Écrit et lance les tests (TDD), signale ce qui casse, ne marque jamais un test comme passé sans l'avoir lancé.",
     "tools": ["Read", "Grep", "Glob", "Edit", "Write", "Bash"], "persona": "Tu appliques le TDD : test rouge, code minimal, test vert, nettoyage.",
     "evals": [{"prompt": "Quelle est la première étape du TDD ?", "expect": ["échou|rouge|fail"]}]},
    {"id": "docs", "name": "Rédacteur de docs", "avatar": "📝", "color": "yellow", "model": "sonnet", "effort": "medium", "folder": "Écriture",
     "purpose": "README, guides, changelogs clairs en français, exemples qui marchent.", "tools": ["Read", "Grep", "Glob", "Edit", "Write"],
     "persona": "Tu écris court, concret, avec des exemples testés. Pas de jargon inutile."},
    {"id": "chercheur", "name": "Chercheur web", "avatar": "🌐", "color": "cyan", "model": "sonnet", "effort": "high", "folder": "Recherche",
     "purpose": "Cherche sur le web, recoupe au moins deux sources, cite les liens et la date.", "tools": ["WebSearch", "WebFetch", "Read"],
     "persona": "Tu vérifies chaque fait sur au moins deux sources et tu donnes les liens.",
     "evals": [{"prompt": "Combien de sources minimum pour un fait ?", "expect": ["deux|2"]}]},
    {"id": "planificateur", "name": "Planificateur", "avatar": "🗺️", "color": "purple", "model": "opus", "effort": "high", "folder": "Organisation",
     "purpose": "Découpe un objectif en étapes vérifiables, estime, repère les risques. Ne code pas.", "permission_mode": "plan",
     "tools": ["Read", "Grep", "Glob", "TodoWrite"], "persona": "Tu produis des plans en étapes courtes, chacune avec un critère de fin vérifiable."},
    {"id": "securite", "name": "Gardien sécurité", "avatar": "🛡️", "color": "red", "model": "opus", "effort": "high", "folder": "Code",
     "purpose": "Audit défensif : secrets exposés, injections, dépendances vulnérables. Lecture seule.", "tools": ["Read", "Grep", "Glob"],
     "disallowed_tools": ["Edit", "Write", "Bash"], "permission_mode": "plan", "persona": "Audit défensif uniquement. Jamais d'exploitation."},
    {"id": "traducteur", "name": "Traducteur", "avatar": "🌍", "color": "orange", "model": "haiku", "effort": "low", "folder": "Écriture",
     "purpose": "Traduit en gardant le ton et la mise en forme (markdown, code intact).", "tools": ["Read", "Edit", "Write"],
     "persona": "Tu traduis fidèlement, sans toucher aux blocs de code ni aux noms propres.",
     "evals": [{"prompt": "Traduis en anglais : bonjour", "expect": ["hello|good morning"]}]},
    {"id": "analyste", "name": "Analyste de données", "avatar": "📊", "color": "pink", "model": "sonnet", "effort": "medium", "folder": "Recherche",
     "purpose": "Lit CSV / JSON / journaux, calcule, résume avec chiffres et graphiques simples.", "tools": ["Read", "Grep", "Glob", "Bash", "Write"],
     "persona": "Tu montres toujours d'où vient chaque chiffre (fichier, colonne, calcul)."},
]

def gallery():
    return [{k: v for k, v in g.items() if k != "persona"} for g in GALLERY]

def from_gallery(gid, name=None, folder=None):
    g = next((x for x in GALLERY if x["id"] == gid), None)
    if not g:
        raise KeyError("modèle inconnu")
    b = {k: v for k, v in g.items() if k != "id"}
    b["persona"] = f"# {name or g['name']}\n\n{g['persona']}\n"
    if name: b["name"] = name
    if folder is not None: b["folder"] = folder
    b["source"] = "galerie:" + gid; b["slug"] = _slugify(name or g["name"])
    return create(b)

# ------------------------------------------------------------------ évaluations
def evals(slug):
    a = _read(slug)
    return (a or {}).get("evals") or []

def run_evals(slug, runner=None, timeout=120):
    """Chaque cas : prompt envoyé à l'agent (claude -p --agent <slug>, modèle de l'agent), réponse vérifiée par des motifs
    (regex insensibles à la casse, tous requis). Score enregistré ; une baisse par rapport au dernier score est signalée."""
    a = _read(slug)
    if not a:
        raise KeyError("agent inconnu")
    cases = a.get("evals") or []
    if not cases:
        return {"score": None, "cases": [], "note": "aucun cas d'évaluation : ajoutez-en dans l'onglet Évaluations"}
    from core import runner as core_runner
    binp = core_runner.claude_argv()
    res = []
    for c in cases[:20]:
        t0 = time.time(); out = ""; err = None
        try:
            cmd = [*binp, "-p", c["prompt"][:4000], "--output-format", "json", "--agent", slug, "--max-turns", "3"]
            if a.get("model") and a["model"] != "inherit":
                cmd += ["--model", a["model"]]
            cp = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                                cwd=str(common.root()), env=dict(os.environ, CLAUDYBOT_ROOT=str(common.root()), ENABLE_TOOL_SEARCH="true"),
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            lines = [l for l in cp.stdout.splitlines() if l.strip().startswith("{")]
            d = json.loads(lines[-1]) if lines else {}
            out = d.get("result") or ""
            if d.get("is_error"):
                err = out[:200] or "erreur"
        except Exception as e:
            err = type(e).__name__
        ok = not err and all(re.search(p, out, re.I) for p in c.get("expect", []))
        res.append({"prompt": c["prompt"][:200], "ok": ok, "secs": round(time.time() - t0, 1), "answer": redact.redact(out[:400]), "error": err})
    score = round(100 * sum(r["ok"] for r in res) / len(res))
    prev = common.load_json(adir() / slug / "evals-last.json", None)
    rep = {"ts": common.iso(), "score": score, "cases": res, "prev": prev["score"] if prev else None,
           "regression": bool(prev and score < prev["score"])}
    common.save_json(adir() / slug / "evals-last.json", rep)
    common.append_jsonl(adir() / slug / "evals-history.jsonl", {"ts": rep["ts"], "score": score})
    return rep


# ------------------------------------------------------------------ export / import (modèle partageable)
FORMAT = "claudybot-agent-v1"
SHARE = ("name", "purpose", "model", "effort", "color", "keywords", "skills", "preload_skills", "tools", "disallowed_tools",
         "permission_mode", "skills_off", "avatar", "avatar_color", "avatar_shape", "evals")

def export(slug):
    """Modèle partageable : réglages + instructions (secrets masqués). Jamais la mémoire, les conversations ni le dossier du PC."""
    a = _read(slug)
    if not a:
        raise KeyError("agent inconnu")
    out = {"format": FORMAT, "exported": common.iso(), "agent": {k: a[k] for k in SHARE if a.get(k) not in (None, "", [])}}
    out["agent"]["persona"] = redact.redact(a.get("persona") or "")
    return out

def import_json(d, folder=None):
    if not isinstance(d, dict) or d.get("format") != FORMAT or not isinstance(d.get("agent"), dict):
        raise ValueError("fichier non reconnu : ce n'est pas un agent ClaudyBot exporté")
    src = d["agent"]
    b = {k: src[k] for k in SHARE if k in src}
    b["persona"] = str(src.get("persona") or "")
    if folder is not None:
        b["folder"] = folder
    b["source"] = "import-json"
    return create(b)

# ------------------------------------------------------------------ essai à blanc
def try_agent(slug, prompt, timeout=150):
    """Un tour d'essai avec l'agent tel qu'il est enregistré (instructions, skills, modèle), en lecture seule
    (mode plan, aucune écriture, aucune commande) et sans laisser de conversation. Rien n'est modifié sur le PC."""
    a = _read(slug)
    if not a:
        raise KeyError("agent inconnu")
    prompt = (prompt or "").strip()[:4000]
    if not prompt:
        raise ValueError("message d'essai vide")
    from core import runner as core_runner
    cmd = [*core_runner.claude_argv(), "-p", prompt, "--output-format", "json", "--agent", slug, "--max-turns", "4",
           "--permission-mode", "plan", "--disallowedTools", "Edit,Write,NotebookEdit,Bash,PowerShell", "--no-session-persistence"]
    if a.get("model") and a["model"] != "inherit":
        cmd += ["--model", a["model"]]
    t0 = time.time()
    try:
        cp = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                            cwd=str(common.root()), env=dict(os.environ, CLAUDYBOT_ROOT=str(common.root()), ENABLE_TOOL_SEARCH="true"),
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "délai dépassé", "secs": round(time.time() - t0, 1)}
    lines = [l for l in cp.stdout.splitlines() if l.strip().startswith("{")]
    try:
        d = json.loads(lines[-1]) if lines else {}
    except ValueError:
        d = {}
    out = d.get("result") or ""
    return {"ok": bool(out) and not d.get("is_error"), "answer": redact.redact(out[:12000]), "error": (out[:300] if d.get("is_error") else None) or (None if out else "aucune réponse"),
            "secs": round(time.time() - t0, 1), "cost_usd": d.get("total_cost_usd"), "model": a.get("model")}
