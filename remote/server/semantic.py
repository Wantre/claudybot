"""Recherche par le sens (2.24.0) : retrouver une conversation ou une note même sans les mêmes mots.

Utilise un modèle d'« embeddings » d'Ollama, s'il est déjà installé sur ce PC : tout reste local, ClaudyBot ne télécharge rien.
Les textes sont découpés en passages ; leurs vecteurs sont gardés dans state/semantic/ et refaits quand la conversation grandit."""
import array, base64, json, math, threading, time, urllib.request
from core import common, redact
from remote.server import logs, sessions

HOST = "http://127.0.0.1:11434"
PREFER = ("bge-m3", "mxbai-embed-large", "nomic-embed-text", "snowflake-arctic-embed", "all-minilm")
SIZE, PER_DOC, DOCS = 700, 30, 600
_lock = threading.Lock()
_state = {"thread": None, "done": 0, "total": 0}


def _post(path, body, timeout=60):
    rq = urllib.request.Request(HOST + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(rq, timeout=timeout) as r:
        return json.loads(r.read())


def model():
    """Le modèle d'embeddings présent, ou None (Ollama absent, arrêté, ou sans modèle de ce genre)."""
    forced = (common.config().get("remote") or {}).get("embed_model")
    try:
        with urllib.request.urlopen(HOST + "/api/tags", timeout=1.5) as r:
            names = [m.get("name", "") for m in json.loads(r.read()).get("models", [])]
    except Exception:
        return None
    for want in ([forced] if forced else PREFER):
        hit = next((n for n in names if n.split(":")[0] == want.split(":")[0]), None)
        if hit:
            return hit
    return None


def _embed(m, texts, kind):
    if m.startswith("nomic"):   # ce modèle attend un préfixe selon l'usage
        texts = [f"search_{kind}: {t}" for t in texts]
    out = _post("/api/embed", {"model": m, "input": texts, "truncate": True}, 120)["embeddings"]
    norm = []
    for v in out:
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        norm.append(array.array("f", [x / n for x in v]))
    return norm


def _chunks(text):
    words, cur, out = text.split(), "", []
    for w in words:
        if len(cur) + len(w) > SIZE and cur:
            out.append(cur)
            cur = ""
        cur += (" " if cur else "") + w
    if cur:
        out.append(cur)
    return out


def _spread(items, n):
    return items if len(items) <= n else [items[int(i * len(items) / n)] for i in range(n)]


def _documents():
    """(clé, signature, titre, sous-titre, lien, passages à indexer)"""
    for s in sessions.list_sessions(limit=DOCS):
        f = sessions.find_file(s["id"])
        if not f:
            continue

        def parts(s=s):
            h = sessions.history(s["id"], 400) or {"items": []}
            txt = [i["text"] for i in h["items"] if i.get("kind") == "text" and i.get("role") in ("user", "assistant")]
            return [s["title"]] + _spread(_chunks("\n".join(txt)), PER_DOC - 1)
        folder = (s.get("cwd") or "").replace("\\", "/").rstrip("/").split("/")[-1]
        yield "c-" + s["id"], f"{f.stat().st_size}", s["title"], folder, "#/chat/" + s["id"], parts
    mem = common.p("memory")
    for f in sorted(mem.rglob("*.md"))[:200] if mem.is_dir() else []:
        yield ("m-" + f.relative_to(mem).as_posix().replace("/", "~"), f"{f.stat().st_size}-{int(f.stat().st_mtime)}", f.name, "Mémoire de ClaudyBot",
               "#/memoire", lambda f=f: _chunks(f.read_text(encoding="utf-8", errors="ignore")[:60_000])[:PER_DOC])


def _dir():
    d = common.state("semantic")
    d.mkdir(parents=True, exist_ok=True)
    return d


def _file(key):
    return _dir() / (base64.urlsafe_b64encode(key.encode()).decode().rstrip("=")[:150] + ".json")


def _index(m):
    try:
        docs = list(_documents())
        _state.update(done=0, total=len(docs))
        for key, sig, title, sub, href, parts in docs:
            f = _file(key)
            old = common.load_json(f, None)
            if not old or old.get("sig") != sig or old.get("model") != m:
                texts = [redact.redact(t) for t in parts() if t and t.strip()]
                vecs = []
                for i in range(0, len(texts), 16):
                    vecs += _embed(m, texts[i:i + 16], "document")
                common.save_json(f, {"sig": sig, "model": m, "title": title, "sub": sub, "href": href,
                                     "chunks": [{"t": t[:260], "v": base64.b64encode(v.tobytes()).decode()} for t, v in zip(texts, vecs)]})
            _state["done"] += 1
    except Exception as e:
        logs.exc("recherche par le sens", e)
    finally:
        _state["thread"] = None


def refresh(m):
    with _lock:
        if not _state["thread"]:
            _state["thread"] = threading.Thread(target=_index, args=(m,), daemon=True)
            _state["thread"].start()
    return _state["thread"]


def search(q, limit=20, wait=12.0):
    """{available, hits, partial, done, total} — les passages les plus proches de la demande."""
    m = model()
    if not m:
        return {"available": False, "hits": [], "partial": False}
    t = refresh(m)
    if t:
        t.join(wait)
    qv = _embed(m, [q[:500]], "query")[0]
    best = []
    for f in _dir().glob("*.json"):
        d = common.load_json(f, None)
        if not d or d.get("model") != m:
            continue
        top = None
        for c in d.get("chunks", []):
            v = array.array("f", base64.b64decode(c["v"]))
            if len(v) != len(qv):
                break
            s = sum(a * b for a, b in zip(qv, v))
            if not top or s > top[0]:
                top = (s, c["t"])
        if top:
            best.append((top[0], {"title": d["title"], "sub": d["sub"], "href": d["href"], "snippet": " ".join(top[1].split())[:220], "score": round(top[0], 3)}))
    best.sort(key=lambda x: -x[0])
    return {"available": True, "hits": [h for _, h in best[:limit]], "partial": bool(_state["thread"]), "done": _state["done"], "total": _state["total"], "model": m}
