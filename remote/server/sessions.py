"""Read Claude Code sessions from ~/.claude/projects/*/*.jsonl (read-only)."""
import json, os, pathlib, datetime, re, hashlib, threading, time
from core import common, redact
from remote.server import liveimgs, plans

_cache = {}

def claude_home() -> pathlib.Path:
    return pathlib.Path(os.environ.get("CLAUDE_CONFIG_DIR") or (pathlib.Path.home() / ".claude"))

def _text_of(content):
    if isinstance(content, str):
        return content
    out = []
    for b in content or []:
        if isinstance(b, dict) and b.get("type") == "text":
            out.append(b.get("text", ""))
    return "\n".join(out)

def unquoted(txt):
    """Un message qui répond à un passage commence par la citation : on garde ce qui a été écrit ensuite."""
    if not txt.startswith("> ↩ "):
        return txt
    lines = txt.split("\n")
    while lines and (lines[0].startswith(">") or not lines[0].strip()):
        lines.pop(0)
    return "\n".join(lines) or txt

# Aperçu de chaque conversation : seules les lignes ajoutées depuis la dernière fois sont relues, et le résultat est gardé
# sur le disque. Sans cela, la première ouverture après un redémarrage relisait des centaines de mégaoctets.
_saved = {"data": None, "dirty": False, "at": 0.0}
_lock = threading.Lock()


def _disk():
    if _saved["data"] is None:
        try:
            _saved["data"] = common.load_json(common.state("sessions-meta.json"), {}) or {}
        except Exception:
            _saved["data"] = {}
    return _saved["data"]


def _flush(force=False):
    if _saved["dirty"] and (force or time.time() - _saved["at"] > 20):
        _saved.update(dirty=False, at=time.time())
        try:
            common.save_json(common.state("sessions-meta.json"), {k: v for k, v in list(_cache.items()) if os.path.exists(k)})
        except OSError:
            pass


def _line(c, d):
    t = d.get("type")
    if t == "summary" and d.get("summary"):
        c["title"] = d["summary"]
    elif t in ("custom-title", "ai-title") and (d.get("customTitle") or d.get("title") or d.get("aiTitle")):
        c["title"] = d.get("customTitle") or d.get("title") or d.get("aiTitle")
    if t in ("user", "assistant") and not d.get("isSidechain") and not d.get("isMeta") and not d.get("isCompactSummary"):
        c["cwd"] = d.get("cwd") or c["cwd"]
        c["ts"] = d.get("timestamp") or c["ts"]
        txt = _text_of((d.get("message") or {}).get("content"))
        if t == "user":
            txt = unquoted(user_text(txt))
        if txt.strip() and not txt.startswith("<"):
            c["n"] += 1
            c["last"] = {"role": t, "text": txt[:240]}
            if t == "user" and c["first"] is None:
                c["first"] = txt[:120]


def _read(f, st):
    key = str(f)
    c = _cache.get(key) or _disk().get(key)
    if c and c.get("size") == st.st_size and c.get("mtime") == st.st_mtime:
        _cache[key] = c
        return c
    with open(f, "rb") as h:
        head = hashlib.sha1(h.read(400)).hexdigest()
        if c:   # le fichier a seulement grandi ? même début, et la même fin à l'endroit où l'on s'était arrêté
            h.seek(max(0, c["pos"] - 200))
            if c["head"] != head and c["pos"] >= 400 or st.st_size < c["pos"] or hashlib.sha1(h.read(min(200, c["pos"]))).hexdigest() != c["tail"]:
                c = None
        c = dict(c) if c else {"pos": 0, "title": None, "first": None, "last": None, "cwd": None, "ts": None, "n": 0}
        h.seek(c["pos"])
        for raw in h:
            try:
                d = json.loads(raw.decode("utf-8", "replace"))
            except Exception:
                if not raw.endswith(b"\n"):
                    break   # ligne en cours d'écriture : relue la prochaine fois
                d = None
            c["pos"] += len(raw)
            if isinstance(d, dict):
                _line(c, d)
        h.seek(max(0, c["pos"] - 200))
        c.update(size=st.st_size, mtime=st.st_mtime, head=head, tail=hashlib.sha1(h.read(min(200, c["pos"]))).hexdigest())
    _cache[key] = c
    _saved["dirty"] = True
    return c


def _meta(f: pathlib.Path):
    st = f.stat()
    with _lock:
        c = _read(f, st)
    return {"id": f.stem, "project": f.parent.name, "cwd": c["cwd"], "title": c["title"] or (c["first"] or "(sans titre)").split("\n")[0][:90],
            "last": dict(c["last"]) if c["last"] else None, "updated": c["ts"] or datetime.datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(),
            "messages": c["n"]}

def list_sessions(project=None, q=None, limit=200):
    base = claude_home() / "projects"
    out = []
    if not base.exists():
        return out
    dirs = [base / project] if project else [d for d in base.iterdir() if d.is_dir()]
    for d in dirs:
        if not d.is_dir() or d.resolve().parent != base.resolve():
            continue
        for f in d.glob("*.jsonl"):
            try:
                m = _meta(f)
            except Exception:
                continue
            if q and q.lower() not in (m["title"] + " " + (m["last"] or {}).get("text", "") + " " + (m["cwd"] or "")).lower():
                continue
            out.append(m)
    out.sort(key=lambda m: m["updated"] or "", reverse=True)
    with _lock:
        _flush()
    return out[:limit]

def list_projects():
    by = {}
    for s in list_sessions(limit=100000):
        p = by.setdefault(s["project"], {"id": s["project"], "cwd": s["cwd"], "sessions": 0, "updated": s["updated"], "name": None})
        p["sessions"] += 1
        p["cwd"] = p["cwd"] or s["cwd"]
        if (s["updated"] or "") > (p["updated"] or ""):
            p["updated"] = s["updated"]
    for p in by.values():
        p["name"] = pathlib.PureWindowsPath(p["cwd"]).name if p["cwd"] and "\\" in p["cwd"] else pathlib.PurePosixPath(p["cwd"] or p["id"]).name
    return sorted(by.values(), key=lambda p: p["updated"] or "", reverse=True)

def find_file(session_id):
    if not session_id or not all(c.isalnum() or c in "-_" for c in session_id):
        return None
    for f in (claude_home() / "projects").glob(f"*/{session_id}.jsonl"):
        return f
    return None

_hist = {}   # chemin -> {pos, size, items, shared} : lecture incrémentale (seules les lignes ajoutées sont relues)
SHARE_TOOLS = ("SendUserFile",)
# 2.29 : un fichier que Claude a lu, écrit ou cité dans cette conversation peut être affiché dans cette conversation (jamais un secret : engine.DENY)
FILE_TOOLS = ("Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "NotebookRead")
_MENTION = re.compile(r"(?<![\w:/\\.])(?:[A-Za-z]:[\\/]|/)(?:[^\s\"'<>|*?`()\[\]]+[\\/])*[^\s\"'<>|*?`()\[\]\\/]+\."
                      r"(?:png|jpe?g|gif|webp|avif|bmp|svg|pdf|mp4|webm|mov|mp3|wav|ogg|m4a|zip|7z|docx?|xlsx?|pptx?|csv|apk|html?|txt|md|json)\b", re.I)
_SHARED_MAX = 20000
IMG_MIMES = ("image/png", "image/jpeg", "image/gif", "image/webp")

ASK_TOOL = "mcp__cbremote__agent_ask"
AGENT_TOOLS = ("Agent", "Task")

def _agent_brief(inp):
    """Consigne d'un agent : souvent longue, gardée lisible (JSON entier) pour la carte du fil."""
    i = inp if isinstance(inp, dict) else {}
    return {k: redact.redact(str(i[k]))[:n] for k, n in (("description", 200), ("subagent_type", 80), ("model", 40), ("prompt", 700)) if i.get(k)}

def _tag(txt, name):
    m = re.search(rf"<{name}>(.*?)</{name}>", txt, re.S)
    return m.group(1).strip() if m else None

def _agent_end(txt, agents, ts):
    """2.31 : fin d'un agent en arrière-plan, notée par Claude Code dans le fil (« task-notification »)."""
    s = (txt or "").lstrip()
    tid = _tag(s, "tool-use-id") if s.startswith("<task-notification>") else None
    if not tid or tid not in agents:
        return None
    num = lambda n: int(_tag(s, n)) if (_tag(s, n) or "").isdigit() else None
    return {"role": "tool", "kind": "agent_end", "for": tid, "status": _tag(s, "status") or "completed", "text": redact.redact((_tag(s, "result") or _tag(s, "summary") or ""))[:6000],
            "tools": num("tool_uses"), "tokens": num("subagent_tokens"), "ms": num("duration_ms"), "ts": ts}

def agent_detail(session_id, tool_id, limit=200):
    """Étapes d'un agent, lues dans son propre journal (<session>/subagents/agent-….jsonl)."""
    f = find_file(session_id)
    if not f or not re.fullmatch(r"[A-Za-z0-9_-]{6,80}", tool_id or ""):
        return None
    for meta in (f.with_suffix("") / "subagents").glob("agent-*.meta.json"):
        try:
            m = json.loads(meta.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if m.get("toolUseId") != tool_id:
            continue
        log, steps, prompt, imgs, pos = meta.with_name(meta.name.replace(".meta.json", ".jsonl")), [], "", [], 0
        aid = log.stem[len("agent-"):]
        for raw in log.read_bytes().splitlines(keepends=True) if log.is_file() else []:
            off, pos = pos, pos + len(raw)
            try:
                d = json.loads(raw.decode("utf-8", "replace"))
            except ValueError:
                continue
            c = (d.get("message") or {}).get("content")
            if d.get("type") == "user" and not prompt and not d.get("isMeta"):
                prompt = c if isinstance(c, str) else _text_of(c)
            for bi, b in enumerate(c if d.get("type") == "user" and isinstance(c, list) else []):   # images qu'il a regardées (2.33)
                if isinstance(b, dict) and b.get("type") == "tool_result":
                    imgs += [{"ref": f"sub:{aid}:{off}.{bi}.{k}", "dims": liveimgs.dims(x)} for k, _, x in liveimgs.blocks(b.get("content"))]
            for b in c if d.get("type") == "assistant" and isinstance(c, list) else []:
                if b.get("type") == "tool_use":
                    i = b.get("input") if isinstance(b.get("input"), dict) else {}
                    v = next((i[k] for k in ("description", "command", "file_path", "pattern", "query", "url", "path") if isinstance(i.get(k), str) and i[k].strip()), "")
                    steps.append({"tool": b.get("name"), "text": redact.redact(v.strip().split("\n")[0])[:200]})
                elif b.get("type") == "text" and (b.get("text") or "").strip():
                    steps.append({"tool": None, "text": redact.redact(b["text"].strip())[:1500]})
        return {"name": m.get("agentType"), "desc": m.get("description"), "finished": bool(m.get("finished")), "stopped": bool(m.get("stoppedByUser")),
                "prompt": redact.redact(prompt)[:4000], "steps": steps[-limit:], "total": len(steps), "imgs": imgs[-40:]}
    return None

_REMINDER = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)
_INTERNAL = ("<task-notification>", "<local-command-", "<ci-monitor-event>", "<side-sessions-event>", "Caveat: The messages below")

def user_text(txt):
    """Ce que Monsieur a vraiment écrit : sans les rappels et messages ajoutés par Claude Code (« » = rien à montrer)."""
    s = _REMINDER.sub("", txt or "").strip()
    if s.startswith(_INTERNAL):
        return ""
    m = re.search(r"<command-name>\s*([^<]+?)\s*</command-name>", s)
    if m and s.startswith("<command-"):
        a = re.search(r"<command-args>(.*?)</command-args>", s, re.S)
        return (m.group(1) + " " + (a.group(1) if a else "")).strip()
    return s

def _remember(shared, path):
    """Chemin absolu rendu affichable dans la conversation (relatif : ignoré, on ne sait pas d'où il part)."""
    if isinstance(path, str) and path and os.path.isabs(path) and len(shared) < _SHARED_MAX:
        shared.add(os.path.normcase(os.path.abspath(path)))

def _parse_line(d, off, items, shared, asks=None, timg=None, agents=None):
    t = d.get("type")
    if t == "attachment" and not d.get("isSidechain"):   # 2.30 : message envoyé pendant le travail de Claude (« queued_command »)
        a = d.get("attachment") or {}
        if a.get("type") == "queued_command":
            p = a.get("prompt")
            end = _agent_end(p if isinstance(p, str) else _text_of(p), agents or (), d.get("timestamp"))
            if end:
                items.append(end)
            txt = user_text(p if isinstance(p, str) else "".join(x.get("text", "") for x in p or [] if isinstance(x, dict) and x.get("type") == "text"))
            if txt.strip():
                items.append({"role": "user", "kind": "text", "text": txt, "ts": d.get("timestamp"), "mid": True})
        return
    if t not in ("user", "assistant") or d.get("isSidechain") or d.get("isMeta"):
        return
    ts = d.get("timestamp")
    if d.get("isCompactSummary"):   # résumé de reprise écrit par Claude Code : jamais affiché comme un message de Monsieur
        items.append({"role": "system", "kind": "compact", "ts": ts})
        return
    c = (d.get("message") or {}).get("content")
    if isinstance(c, str):
        if t == "user":
            end = _agent_end(c, agents or (), ts)
            if end:
                items.append(end)
            c = user_text(c)
        if c.strip():
            items.append({"role": t, "kind": "text", "text": c, "ts": ts})
        return
    for bi, b in enumerate(c or []):
        if not isinstance(b, dict):
            continue
        bt = b.get("type")
        if bt == "text" and b.get("text", "").strip():
            txt = user_text(b["text"]) if t == "user" else b["text"]
            if txt:
                items.append({"role": t, "kind": "text", "text": txt, "ts": ts})
                if t == "assistant":   # fichiers cités dans la réponse : la conversation les affiche en cartes
                    for m in _MENTION.finditer(txt.replace("\\\\", "\\")):
                        _remember(shared, m.group(0))
        elif bt == "image" and t == "user" and (b.get("source") or {}).get("type") == "base64":
            items.append({"role": "user", "kind": "image", "ref": f"{off}.{bi}", "ts": ts,
                          "mime": (b.get("source") or {}).get("media_type") or "image/png", "dims": liveimgs.dims((b.get("source") or {}).get("data"))})
        elif bt == "thinking" and (b.get("thinking") or "").strip():
            items.append({"role": "assistant", "kind": "thinking", "text": b["thinking"][:6000], "ts": ts})
        elif bt == "tool_use":
            inp = b.get("input") or {}
            it = {"role": "assistant", "kind": "tool", "tool": b.get("name"), "text": json.dumps(_agent_brief(inp) if b.get("name") in AGENT_TOOLS else inp, ensure_ascii=False)[:1500], "ts": ts}
            if b.get("id"):
                it["id"] = b["id"]
            if agents is not None and b.get("name") in AGENT_TOOLS and b.get("id"):
                agents.add(b["id"])
            if b.get("name") in FILE_TOOLS and isinstance(inp, dict):
                _remember(shared, inp.get("file_path") or inp.get("notebook_path"))
            if b.get("name") in SHARE_TOOLS and isinstance(inp, dict):   # fichiers que Claude a envoyés à Monsieur : affichés en pièces jointes
                fl = [str(x) for x in (inp.get("files") or []) if isinstance(x, str)][:40]
                it["files"] = fl; it["caption"] = str(inp.get("caption") or "")[:500]
                for x in fl:
                    shared.add(os.path.normcase(os.path.abspath(x)))
            items.append(it)
            if asks is not None and b.get("name") == ASK_TOOL and b.get("id"):
                asks.add(b["id"])
        elif bt == "tool_result":
            rc = b.get("content")
            txt = rc if isinstance(rc, str) else _text_of(rc)
            if asks is not None and b.get("tool_use_id") in asks:
                try:
                    a = json.loads(txt)
                    if a.get("reply"):
                        items.append({"role": "assistant", "kind": "agent_reply", "name": str(a.get("agent") or "Agent")[:80],
                                      "text": str(a["reply"])[:30000], "conversation": a.get("conversation"), "ts": ts})
                except (ValueError, AttributeError):
                    pass
            it = {"role": "tool", "kind": "tool_result", "text": (txt or "")[:1500], "ts": ts}
            if agents is not None and b.get("tool_use_id") in agents:   # agent : lancé en arrière-plan, ou attendu et déjà rendu
                r = d.get("toolUseResult") if isinstance(d.get("toolUseResult"), dict) else {}
                it["agent"] = "launched" if r.get("isAsync") or (txt or "").startswith("Async agent launched") else "failed" if b.get("is_error") else "done"
                if it["agent"] != "launched":
                    it.update(text=redact.redact(txt or "")[:6000], ms=r.get("totalDurationMs"), tools=r.get("totalToolUseCount"), tokens=r.get("totalTokens"))
            if b.get("tool_use_id"):
                it["for"] = b["tool_use_id"]
            if isinstance(rc, list):   # images renvoyées à Claude (lecture d'une image, capture d'écran) : exactement celles qu'il a analysées
                refs = [f"{off}.{bi}.{k}" for k, x in enumerate(rc) if isinstance(x, dict) and x.get("type") == "image"
                        and (x.get("source") or {}).get("type") == "base64" and (x.get("source") or {}).get("media_type") in IMG_MIMES][:8]
                if refs:
                    it["imgs"] = refs
                    it["dims"] = [liveimgs.dims(x[2]) for x in liveimgs.blocks(rc)]
                    if timg is not None and b.get("tool_use_id") and len(timg) < _SHARED_MAX:
                        timg[b["tool_use_id"]] = refs
            items.append(it)

_load_locks, _load_guard = {}, threading.Lock()

def _load(f):
    """Une conversation n'est lue que par un fil à la fois (2.33) : dix images demandées ensemble après un redémarrage relisaient
    dix fois une conversation de plusieurs centaines de Mo, et les dernières n'arrivaient jamais."""
    k = str(f)
    with _load_guard:
        lk = _load_locks.setdefault(k, threading.Lock())
    with lk:
        return _load_one(f, k)

def _load_one(f, k):
    st = f.stat(); e = _hist.get(k)
    if not e or st.st_size < e["pos"]:
        e = {"pos": 0, "items": [], "shared": set(), "asks": set(), "timg": {}, "agents": set(), "plan": None, "plog": {}}
    if st.st_size > e["pos"]:
        with open(f, "rb") as h:
            h.seek(e["pos"])
            for raw in h:
                if not raw.endswith(b"\n"):   # seulement les lignes complètes (Claude peut être en train d'écrire)
                    break
                if raw.strip():
                    try:
                        d = json.loads(raw.decode("utf-8", "replace"))
                        _parse_line(d, e["pos"], e["items"], e["shared"], e["asks"], e["timg"], e["agents"])
                        if d.get("type") == "assistant" and not d.get("isSidechain"):
                            m = d.get("message") or {}
                            if str(m.get("model") or "").startswith("claude-"):
                                e["model"] = m["model"]   # modèle de la dernière réponse
                            e["plan"] = plans.from_message(e["plan"], m, d.get("timestamp"), e["plog"])   # 2.33 : liste des tâches
                    except Exception:
                        pass
                e["pos"] += len(raw)
    e["mtime"] = st.st_mtime
    with _load_guard:
        _hist[k] = e
        if len(_hist) > 40:
            _hist.pop(next(iter(_hist)))
    return e

def history(session_id, limit=400, after=None):
    """Messages d'une session. Indices absolus : base = index du premier élément renvoyé, total = nombre d'éléments en tout.
    after=N : seulement les éléments à partir de N (rafraîchissement en direct d'une conversation menée ailleurs)."""
    f = find_file(session_id)
    if not f:
        return None
    e = _load(f); allit = e["items"]; tot = len(allit)
    if after is not None and 0 <= after <= tot:
        base = after
    else:
        base = max(0, tot - limit)
    items = [dict(x) for x in allit[base:]]
    m = _meta(f)
    import time as _t
    return {"session": m, "items": items, "base": base, "total": tot, "active": _t.time() - e["mtime"] < 20, "model": e.get("model"), "plan": plans.public(e.get("plan"))}

def plan_of(session_id, cached=False, before=None):
    """Liste des tâches écrite par Claude dans cette conversation (dernier état), ou None. cached : seulement si elle est déjà lue.
    before : identifiant d'un appel d'outil ; s'il est déjà écrit dans la conversation, rend l'état d'avant lui (sinon il compterait deux fois)."""
    f = find_file(session_id)
    if not f:
        return None
    e = _hist.get(str(f)) if cached else _load(f)
    if e and before and before in e["plog"]:
        return e["plog"][before]
    return e.get("plan") if e else None

def wait_change(session_id, after, timeout=25.0):
    """Attente active : rend la main dès que la session a de nouveaux éléments après `after` (ou au bout du délai)."""
    import time as _t
    f = find_file(session_id)
    if not f:
        return
    t0 = _t.time()
    while _t.time() - t0 < timeout:
        try:
            if len(_load(f)["items"]) > after:
                return
        except OSError:
            return
        _t.sleep(0.7)

def shared_ok(session_id, path):
    """Le fichier a-t-il été envoyé à Monsieur par Claude dans cette session (outil SendUserFile) ?"""
    f = find_file(session_id)
    if not f or not path:
        return False
    return os.path.normcase(os.path.abspath(path)) in _load(f)["shared"]

def image_bytes(session_id, ref):
    """Image collée dans un message (bloc base64 du transcript) : (octets, type) ou None."""
    import base64, re as _re
    t = _re.fullmatch(r"tool:([\w-]{6,80})\.(\d{1,2})", ref or "")
    if t:   # image d'un résultat d'outil qui vient d'arriver : gardée en mémoire (2.33), sinon retrouvée dans la conversation
        got = liveimgs.get(t.group(1), int(t.group(2)))
        if got:
            return got
    f = find_file(session_id)
    if not f:
        return None
    a = _re.fullmatch(r"sub:([\w-]{4,80}):(\d+\.\d+\.\d+)", ref or "")
    if a:   # image vue par un agent de cette conversation (son propre journal)
        f, ref = f.with_suffix("") / "subagents" / f"agent-{a.group(1)}.jsonl", a.group(2)
        if not f.is_file():
            return None
    if t:
        refs = _load(f)["timg"].get(t.group(1)) or []
        k = int(t.group(2))
        if k >= len(refs):
            return None
        ref = refs[k]
    m = _re.fullmatch(r"(\d+)\.(\d+)(?:\.(\d+))?", ref or "")
    if not m:
        return None
    with open(f, "rb") as h:
        h.seek(int(m.group(1))); line = h.readline(64 * 1024 * 1024)
    try:
        d = json.loads(line.decode("utf-8", "replace"))
        b = ((d.get("message") or {}).get("content") or [])[int(m.group(2))]
        if m.group(3) is not None:   # image dans le résultat d'un outil
            if b.get("type") != "tool_result" or not isinstance(b.get("content"), list):
                return None
            b = b["content"][int(m.group(3))]
        src = b.get("source") or {}
        if b.get("type") != "image" or src.get("type") != "base64":
            return None
        mime = src.get("media_type") or "image/png"
        if mime not in IMG_MIMES:
            return None
        return base64.b64decode(src.get("data") or ""), mime
    except Exception:
        return None
