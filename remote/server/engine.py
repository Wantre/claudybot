"""ClaudyBot Remote — engine features beyond plain chat (all stdlib, all read-only unless stated).
files (read-only browse), uploads (attachments), slash-commands, cross-session search, titles/summaries,
tasks / routines / memory, usage & budget, feedback -> router self-tuning, lessons -> agent memory."""
import base64, collections, datetime, json, os, pathlib, re, secrets, subprocess, time
from core import common, redact, budget, tasks, routines, memory, learn, router, runner as core_runner
from remote.server import sessions

# ---------------------------------------------------------------- files (read-only)
DENY = re.compile(r"(^|[\\/])(\.env(\..*)?|\.git|node_modules|__pycache__|\.venv|id_[a-z0-9]+|.*\.(pem|key|pfx|p12|kdbx|sqlite|db)"
                  r"|\.credentials\.json|credentials.*|secrets?\..*|.*token.*\.json|coffre\.(bin|avant|tmp))$", re.I)
MAX_TEXT = 400_000

def safe_path(base, rel=""):
    b = pathlib.Path(base).resolve()
    p = (b / (rel or "")).resolve()
    if p != b and b not in p.parents:
        return None
    if any(DENY.search(part) for part in p.relative_to(b).parts):
        return None
    return p

def list_dir(base, rel=""):
    p = safe_path(base, rel)
    if not p or not p.is_dir():
        return None
    out = []
    for c in sorted(p.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower()))[:500]:
        if DENY.search(c.name):
            continue
        try:
            st = c.stat()
        except OSError:
            continue
        out.append({"name": c.name, "dir": c.is_dir(), "size": None if c.is_dir() else st.st_size,
                    "mtime": datetime.datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec="seconds")})
    rel = p.relative_to(pathlib.Path(base).resolve()).as_posix()
    return {"path": "" if rel == "." else rel, "entries": out}

def read_file(base, rel):
    p = safe_path(base, rel)
    if not p or not p.is_file():
        return None
    data = p.read_bytes()[:MAX_TEXT + 1]
    try:
        txt = data[:MAX_TEXT].decode("utf-8")
        return {"path": rel, "size": p.stat().st_size, "text": redact.redact(txt), "truncated": len(data) > MAX_TEXT}
    except UnicodeDecodeError:
        if p.stat().st_size <= 3_000_000 and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf"):
            return {"path": rel, "size": p.stat().st_size, "base64": base64.b64encode(p.read_bytes()).decode(), "binary": True}
        return {"path": rel, "size": p.stat().st_size, "binary": True}

def git_status(cwd):
    try:
        cp = subprocess.run(["git", "-C", cwd, "-c", "core.quotepath=off", "status", "--porcelain=v1", "-b"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if cp.returncode:
            return None
        lines = cp.stdout.splitlines()
        return {"branch": lines[0][3:] if lines else "", "changes": lines[1:200]}
    except Exception:
        return None

# ---------------------------------------------------------------- uploads (attachments)
MAX_UPLOAD = 15 * 1024 * 1024
def uploads_dir():
    d = common.state("remote-uploads"); d.mkdir(parents=True, exist_ok=True); return d

def save_upload(name, b64):
    name = re.sub(r"[^\w.\- ]+", "_", os.path.basename(name or "fichier"))[:120] or "fichier"
    raw = base64.b64decode(b64 or "", validate=False)
    if not raw or len(raw) > MAX_UPLOAD:
        return None
    uid = secrets.token_hex(8); d = uploads_dir() / uid; d.mkdir()
    (d / name).write_bytes(raw)
    _gc_uploads()
    return {"id": uid, "name": name, "size": len(raw)}

def upload_path(uid):
    if not re.fullmatch(r"[0-9a-f]{16}", uid or ""):
        return None
    d = uploads_dir() / uid
    fs = list(d.iterdir()) if d.is_dir() else []
    return fs[0] if fs else None

def replace_upload(uid, b64):
    """Image annotée (2.28) : elle prend la place de l'originale, qui est gardée à part pour le retour arrière."""
    f = upload_path(uid)
    if not f:
        return None
    raw = base64.b64decode(b64 or "", validate=False)
    kind = "png" if raw[:8] == b"\x89PNG\r\n\x1a\n" else "jpg" if raw[:3] == b"\xff\xd8\xff" else None
    if not raw or len(raw) > MAX_UPLOAD or kind != f.suffix.lower().lstrip(".").replace("jpeg", "jpg"):
        return None   # seulement une image du même format : le nom du fichier reste vrai
    keep = common.state("remote-uploads-orig") / uid
    if not keep.exists():
        keep.mkdir(parents=True)
        (keep / f.name).write_bytes(f.read_bytes())
    f.write_bytes(raw)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "image-annotee", "target": str(f), "undo": f"recopier {keep / f.name} sur ce fichier"})
    return {"id": uid, "name": f.name, "size": len(raw)}

def _gc_uploads(days=7):
    lim = time.time() - days * 86400
    from remote.server import resume
    for d in (common.state("remote-uploads-orig").iterdir() if common.state("remote-uploads-orig").is_dir() else []):
        if not (uploads_dir() / d.name).exists():   # l'image n'existe plus : son original non plus
            for f in d.iterdir():
                f.unlink()
            d.rmdir()
    kept = resume.waiting_files()   # un message en attente les enverra plus tard
    for d in uploads_dir().iterdir():
        if d.name in kept:
            continue
        try:
            if d.stat().st_mtime < lim:
                for f in d.iterdir():
                    f.unlink()
                d.rmdir()
        except OSError:
            pass

# ---------------------------------------------------------------- slash commands
BUILTIN = [("compact", "Résumer et compacter le contexte"), ("context", "Voir l'usage du contexte"), ("cost", "Coût de la session"),
           ("review", "Revue de code"), ("init", "Créer CLAUDE.md"), ("memory", "Mémoire du projet"), ("agents", "Sous-agents"),
           ("mcp", "Serveurs MCP"), ("security-review", "Revue de sécurité")]
def _md_desc(f):
    try:
        t = f.read_text(encoding="utf-8", errors="replace")[:3000]
    except OSError:
        return ""
    m = re.search(r"^description:\s*(.+)$", t, re.M)
    return (m.group(1).strip().strip('"') if m else next((l.strip("# ").strip() for l in t.splitlines() if l.strip() and l.strip() != "---"), ""))[:160]

def commands(cwd=None):
    out = [{"name": n, "description": d, "source": "claude"} for n, d in BUILTIN]
    bases = [(sessions.claude_home(), "utilisateur")]
    if cwd:
        bases.insert(0, (pathlib.Path(cwd) / ".claude", "projet"))
    seen = {c["name"] for c in out}
    for base, src in bases:
        for f in sorted((base / "commands").rglob("*.md")) if (base / "commands").is_dir() else []:
            n = f.relative_to(base / "commands").with_suffix("").as_posix().replace("/", ":")
            if n not in seen:
                seen.add(n); out.append({"name": n, "description": _md_desc(f), "source": src})
        for f in sorted((base / "skills").glob("*/SKILL.md")) if (base / "skills").is_dir() else []:
            n = f.parent.name
            if n not in seen:
                seen.add(n); out.append({"name": n, "description": _md_desc(f), "source": src + " (skill)"})
    return out

# ---------------------------------------------------------------- titles / summaries overlay (never edits Claude's files)
META = lambda: common.state("remote-meta.json")
def meta_all():
    return common.load_json(META(), {}) or {}

def meta_set(sid, **kw):
    m = meta_all(); cur = m.get(sid, {}); cur.update({k: v for k, v in kw.items() if v is not None}); cur["updated"] = common.iso()
    m[sid] = cur; common.save_json(META(), m); return cur

def apply_meta(items, key="id"):
    m = meta_all()
    for s in items:
        o = m.get(s.get(key))
        if o:
            if o.get("title"): s["title"] = o["title"]
            if o.get("summary"): s["summary"] = o["summary"]
            if o.get("pinned"): s["pinned"] = True
            if o.get("tags"): s["tags"] = o["tags"]
    return items

def summarize(sid, timeout=180):
    """One cheap Haiku call on the transcript (separate, non-resumed -> the conversation itself is untouched)."""
    h = sessions.history(sid, 400)
    if not h:
        return None
    lines = [f"{i['role']}: {i['text'][:600]}" for i in h["items"] if i["kind"] == "text"]
    tx = "\n".join(lines)[-14000:]
    prompt = ("Voici une conversation Claude Code. Réponds UNIQUEMENT en JSON sur une ligne : "
              '{"title": "titre court en français (max 60 caractères)", "summary": "résumé en 2-3 phrases", "tags": ["3 mots-clés max"]}\n\n' + tx)
    cmd = [*core_runner.claude_argv(), "-p", prompt, "--output-format", "json", "--model", "haiku", "--max-turns", "1",
           "--permission-mode", "dontAsk", "--strict-mcp-config"]   # résumer ne demande aucun connecteur
    try:
        cp = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                            cwd=str(common.root()), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = json.loads(cp.stdout or "{}")
        budget.record(out.get("total_cost_usd") or 0, "remote-summary")
        res = out.get("result") or ""
        j = json.loads(re.search(r"\{.*\}", res, re.S).group(0))
    except Exception as e:
        return {"error": f"résumé impossible : {type(e).__name__}"}
    return meta_set(sid, title=redact.redact(str(j.get("title", "")))[:80] or None,
                    summary=redact.redact(str(j.get("summary", "")))[:600] or None,
                    tags=[redact.redact(str(t))[:24] for t in (j.get("tags") or [])][:3] or None)

# ---------------------------------------------------------------- cross-session full-text search
def search_all(q, limit=40, project=None):
    words = [w for w in re.findall(r"\w+", (q or "").lower()) if len(w) > 1]
    if not words:
        return []
    hits = []
    base = sessions.claude_home() / "projects"
    for f in sorted(base.glob("*/*.jsonl"), key=lambda x: -x.stat().st_mtime)[:600]:
        if project and f.parent.name != project:
            continue
        best = None
        try:
            with open(f, encoding="utf-8", errors="replace") as h:
                for line in h:
                    low = line.lower()
                    if not all(w in low for w in words):
                        continue
                    try:
                        d = json.loads(line)
                    except Exception:
                        continue
                    if d.get("type") not in ("user", "assistant"):
                        continue
                    c = (d.get("message") or {}).get("content")
                    txt = c if isinstance(c, str) else " ".join(b.get("text", "") for b in (c or []) if isinstance(b, dict) and b.get("type") == "text")
                    tl = txt.lower()
                    if txt and all(w in tl for w in words):
                        i = tl.find(words[0]); best = (d.get("type"), txt[max(0, i - 80): i + 160], d.get("timestamp")); break
        except OSError:
            continue
        if best:
            hits.append({"session_id": f.stem, "project": f.parent.name, "role": best[0], "snippet": redact.redact(best[1]).replace("\n", " "),
                         "ts": best[2]})
            if len(hits) >= limit:
                break
    return hits

# ---------------------------------------------------------------- tasks / routines / memory
def tasks_list(all_=False):
    db = common.load_json(common.state("tasks.json"), {"tasks": []}) or {"tasks": []}
    return db["tasks"] if all_ else [t for t in db["tasks"] if t["status"] != "done"]

def task_action(b):
    a = b.get("action")
    if a == "add":
        return {"id": tasks.add(str(b.get("title", ""))[:200], b.get("agent"), b.get("tag"))}
    if a in ("start", "done", "block", "review", "todo"):
        st = {"start": "doing", "block": "blocked"}.get(a, a)
        tasks.set_status(b["id"], st, b.get("note")); return {"ok": True}
    raise ValueError("action inconnue")

def routines_list():
    out = []
    for r in routines.load_all():
        r.pop("_file", None)
        out.append({k: r.get(k) for k in ("id", "name", "agent", "schedule", "enabled", "machine", "model", "effort", "kind")})
    last = {}
    for x in common.read_jsonl(common.state("runs.jsonl"))[-500:]:
        if x.get("label"):
            last[x["label"]] = x.get("ts")
    for r in out:
        r["last_run"] = last.get(r["id"])
    return out

def memory_view(q=None):
    if q:
        return {"hits": [{"file": f, "line": l} for _, f, l in memory.search(q, 40)]}
    out = {}
    for f in sorted(common.p("memory").rglob("*.md")):
        rel = f.relative_to(common.p("memory")).as_posix()
        out[rel] = [l for l in f.read_text(encoding="utf-8").splitlines() if l.startswith("- ")][-40:]
    return {"files": out}

def memory_add(kind, fact):
    return memory.add(kind, fact)   # refuses secrets / PII (SystemExit -> caught by server)

# ---------------------------------------------------------------- usage / budget
def usage(days=7):
    since = (common.now() - datetime.timedelta(days=days)).isoformat()
    rr = [x for x in common.read_jsonl(common.state("remote-runs.jsonl")) if x.get("ts", "") >= since]
    allu = [x for x in common.read_jsonl(common.state("usage.jsonl")) if x.get("ts", "") >= since]
    per_day = collections.defaultdict(float)
    for x in allu:
        per_day[x["ts"][:10]] += float(x.get("usd") or 0)
    return {"budget": budget.refresh(),
            "remote": {"turns": len(rr), "cost_usd": round(sum(float(x.get("cost") or 0) for x in rr), 4),
                       "by_model": collections.Counter(x.get("model") for x in rr).most_common(),
                       "by_class": collections.Counter(x.get("class") for x in rr if x.get("class")).most_common(),
                       "cancelled": sum(1 for x in rr if x.get("cancelled")), "avg_secs": round(sum(x.get("secs", 0) for x in rr) / len(rr), 1) if rr else 0},
            "per_day_usd": {k: round(v, 4) for k, v in sorted(per_day.items())},
            "router": learn.stats(), "note": "Coûts = estimations client (abonnement Claude), garde-fous et non facture."}

# ---------------------------------------------------------------- self-improvement
def feedback(run_meta, signal, note=None, sid=None):
    """👍/👎 on an Auto-routed turn -> state/feedback.jsonl, consumed by `learn tune` (daily sys-router-tune routine)."""
    if signal not in ("positive", "negative"):
        raise ValueError("signal = positive|negative")
    rec = {"ts": common.iso(), "session": sid, "class": run_meta.get("class") or "standard", "signal": signal,
           "model": run_meta.get("model"), "effort": run_meta.get("effort"), "source": "remote"}
    if note:
        rec["note"] = redact.redact(str(note))[:300]
    common.append_jsonl(common.state("feedback.jsonl"), rec)
    return rec

def lesson(agent, text):
    return learn.lesson(agent, text)

# ================================================================ shapes for the mobile app (remote/app)
def _family(model):
    m = (model or "").lower()
    return "opus" if "opus" in m else "haiku" if "haiku" in m else "sonnet"

def app_usage():
    """Usage card: 7 days of cost, month total vs budget, per model."""
    now = common.now(); today = now.date()
    allu = common.read_jsonl(common.state("usage.jsonl"))
    rr = common.read_jsonl(common.state("remote-runs.jsonl")) + [x for x in common.read_jsonl(common.state("runs.jsonl")) if x.get("model")]
    def day(x):
        try:
            return datetime.datetime.fromisoformat(x["ts"]).date()
        except Exception:
            return None
    days = [today - datetime.timedelta(days=i) for i in range(6, -1, -1)]
    per = collections.defaultdict(float)
    month = 0.0
    for x in allu:
        d = day(x)
        if not d:
            continue
        per[d] += float(x.get("usd") or 0)
        if d.year == today.year and d.month == today.month:
            month += float(x.get("usd") or 0)
    bym = collections.defaultdict(lambda: [0.0, 0])
    tokens = turns = 0
    for x in rr:
        d = day(x)
        if not d or d.year != today.year or d.month != today.month:
            continue
        f = _family(x.get("model")); bym[f][0] += float(x.get("cost") or x.get("usd") or 0); bym[f][1] += 1; turns += 1
        tokens += int(x.get("tokens") or 0)
    b = budget.refresh()
    cap = round(float(common.config().get("budget", {}).get("monthly_usd") or b.get("daily_cap", 5) * 30), 2)
    nm = (today.replace(day=1) + datetime.timedelta(days=32)).replace(day=1)
    jours = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."]
    return {"currency": "$", "today": round(per[today], 4), "month": round(month, 4), "budget": cap,
            "days": [round(per[d], 4) for d in days], "labels": [jours[d.weekday()] for d in days],
            "byModel": [{"id": k, "cost": round(v[0], 4), "turns": v[1]} for k, v in sorted(bym.items())] or [{"id": "sonnet", "cost": 0, "turns": 0}],
            "turns": turns, "tokens": (f"{tokens / 1e6:.1f} M".replace(".", ",") if tokens >= 1e5 else f"{tokens / 1e3:.0f} k" if tokens else "—"),
            "reset": f"1er {['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'][nm.month - 1]}",
            "mode": b.get("mode"), "week_usd": b.get("week_usd"), "weekly_cap": b.get("weekly_cap"),
            "note": "Estimations côté client (abonnement Claude) : garde-fous, pas une facture."}

def app_tasks():
    out = []
    for t in tasks_list(all_=True)[-80:]:
        st = {"doing": "doing", "done": "done"}.get(t["status"], "todo")
        out.append({"id": t["id"], "title": t["title"], "project": t.get("tag") or "ClaudyBot", "status": st,
                    "agent": t.get("agent"), "raw_status": t["status"], "due": t.get("due")})
    return out

def app_task_toggle(tid):
    t = next((x for x in tasks_list(all_=True) if x["id"].lower() == str(tid).lower()), None)
    if not t:
        raise ValueError("tâche introuvable")
    tasks.set_status(t["id"], "todo" if t["status"] == "done" else "done", "depuis le téléphone")
    return {"ok": True}

_DOW = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"]
def human_schedule(s):
    s = (s or "").strip()
    if s.startswith("@every"):
        return "Toutes les " + s.split(None, 1)[1].replace("m", " min").replace("h", " h")
    if s == "@trigger":
        return "Sur déclencheur"
    if s == "@daily":
        return "Chaque jour · 00:00"
    p = s.split()
    if len(p) == 5:
        mi, h, dom, mon, dow = p
        hm = f"{int(h):02d}:{int(mi):02d}" if h.isdigit() and mi.isdigit() else f"{h} h {mi}"
        if dow == "*" and dom == "*":
            return f"Chaque jour · {hm}" if h.isdigit() else f"Horaire {s}"
        if dow == "1-5":
            return f"En semaine · {hm}"
        if dow.isdigit():
            return f"{_DOW[int(dow) % 7].capitalize()} · {hm}"
    return f"Horaire {s}"

def _when(r):
    from remote.server import triggers
    t = triggers.label(r.get("trigger"))
    if r.get("schedule") == "@trigger":
        return t or "Sur déclencheur"
    return human_schedule(r.get("schedule")) + (f" · et {t[0].lower()}{t[1:]}" if t else "")

def app_routines():
    last = {}
    for x in common.read_jsonl(common.state("runs.jsonl"))[-800:]:
        rid = x.get("routine") or x.get("label")
        if rid:
            last[rid] = {"ok": bool(x.get("ok", True)) and not x.get("error"), "at": x.get("ts"),
                         "note": (x.get("error") or "")[:80] or None}
    out = []
    for r in routines.load_all():
        desc = (r.get("description") or r.get("prompt") or "").strip().splitlines()
        m = r.get("model") or "haiku"
        out.append({"id": r["id"], "title": r.get("name") or r["id"], "desc": (desc[0] if desc else "")[:160],
                    "when": _when(r), "on": bool(r.get("enabled")), "last": last.get(r["id"]),
                    "model": m if m in ("haiku", "sonnet", "opus") else "haiku", "machine": r.get("machine", "any"),
                    "kind": r.get("kind", "claude"), "agent": r.get("agent"), "by": r.get("by"),
                    "by_agent": str(r.get("by") or "").startswith("agent:"), "created": r.get("created"), "updated": r.get("updated")})
    return out

def routine_run(rid):
    """Run a routine now, in the background (explicit request from Monsieur's phone). Same path as the scheduler."""
    from remote.server import scheduler
    res = scheduler.run_now(rid)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "routine-run", "target": rid, "source": "remote"})
    return res

# ---- memory as editable items (one fact = one line "- (date) fact")
SCOPE_OF = {"profile.md": "Profil", "behavior.md": "Règles", "world.md": "Préférences"}
KIND_OF = {"Profil": "profile", "Règles": "behavior", "Préférences": "world", "Projets": "workstream:projets"}
_LINE = re.compile(r"^- \((\d{4}-\d{2}-\d{2})\) (.*)$")

def _mem_files():
    return sorted(common.p("memory").rglob("*.md"))

def _mid(rel, text):
    import hashlib
    return hashlib.sha1(f"{rel}\n{text}".encode("utf-8")).hexdigest()[:12]

def memory_items():
    out = []
    base = common.p("memory")
    for f in _mem_files():
        rel = f.relative_to(base).as_posix()
        scope = SCOPE_OF.get(rel, "Projets")
        for line in f.read_text(encoding="utf-8").splitlines():
            m = _LINE.match(line) or (re.match(r"^- (.*)$", line) and None)
            if line.startswith("- "):
                date, text = (m.group(1), m.group(2)) if m else (None, line[2:])
                out.append({"id": _mid(rel, line), "scope": scope, "text": text, "updated": date, "file": rel})
    return out[::-1]

def _find_mem(mid):
    base = common.p("memory")
    for f in _mem_files():
        rel = f.relative_to(base).as_posix()
        lines = f.read_text(encoding="utf-8").splitlines()
        for i, line in enumerate(lines):
            if line.startswith("- ") and _mid(rel, line) == mid:
                return f, lines, i
    return None, None, None

def memory_delete(mid):
    f, lines, i = _find_mem(mid)
    if not f:
        raise ValueError("souvenir introuvable")
    gone = lines.pop(i)
    f.write_text("\n".join(lines) + "\n", encoding="utf-8")
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "memory-delete", "target": f.name,
                                                       "undo": gone})   # rollback: the removed line is kept in the journal
    return {"ok": True}

def memory_save(b):
    text = " ".join(str(b.get("text", "")).split())
    if not text:
        raise ValueError("texte vide")
    if redact.find(text):
        raise ValueError("REFUSÉ : secret ou donnée personnelle (adresse, mail, tél, carte, jeton).")
    if b.get("id"):
        f, lines, i = _find_mem(b["id"])
        if not f:
            raise ValueError("souvenir introuvable")
        old = lines[i]
        new_kind = KIND_OF.get(b.get("scope"))
        same_scope = SCOPE_OF.get(f.relative_to(common.p("memory")).as_posix(), "Projets") == b.get("scope") or not new_kind
        if same_scope:
            lines[i] = f"- ({datetime.date.today()}) {text}"
            f.write_text("\n".join(lines) + "\n", encoding="utf-8")
        else:
            lines.pop(i); f.write_text("\n".join(lines) + "\n", encoding="utf-8"); memory.add(new_kind, text)
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "memory-edit", "target": f.name, "undo": old})
        return {"ok": True}
    return {"ok": True, "result": memory.add(KIND_OF.get(b.get("scope"), "behavior"), text)}
