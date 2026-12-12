"""Artefacts (2.24.0) : les pages que Claude a faites, retrouvées au même endroit.

Deux origines :
- « claude » : publiées sur claude.ai par l'outil Artifact de Claude Code. La publication est écrite dans la conversation du PC
  (titre, lien, fichiers) ; ClaudyBot la relit et garde une copie des fichiers restés sur ce PC. Rien n'est demandé à claude.ai.
- « claudybot » : publiées depuis une conversation ClaudyBot avec l'outil artifact_publish. Elles restent sur ce PC.

Le contenu n'est jamais traité comme une partie de l'application : il est servi dans un bac à sable (origine à part, aucun accès
aux cookies ni à l'API), avec ses seuls fichiers. Les fichiers qui ressemblent à des secrets ne sont jamais copiés."""
import hmac, html, json, os, pathlib, re, secrets, shutil, threading, time, urllib.parse
from core import common, redact
from remote.server import pages, sessions

ID = re.compile(r"^[0-9a-f]{24}$")
WEB = {".html", ".htm", ".md", ".css", ".js", ".mjs", ".json", ".csv", ".txt", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif",
       ".ico", ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".ogg", ".wav", ".m4a", ".mp4", ".webm", ".pdf", ".wasm", ".glb", ".gltf", ".bin"}
SECRET = re.compile(r"(?i)(^\.|credential|secret|\.env\b|password|passwd|id_rsa|id_ed25519|\.pem$|\.key$|\.jks$|\.keystore$|token)")
MAX_FILE, MAX_TOTAL, MAX_FILES, MAX_TEXT = 40 * 2**20, 200 * 2**20, 400, 16 * 2**20
CDN = "https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com https://cdn.tailwindcss.com https://code.jquery.com https://cdn.plot.ly"
MARKS = ('"Artifact"', "claude-artifacts__publish")
URL = re.compile(r"https://claude\.ai/(?:code/)?artifact/[\w-]{8,80}")
_lock = threading.RLock()
_scanned = 0.0


def _dir(aid=None):
    d = common.state("artifacts")
    d.mkdir(parents=True, exist_ok=True)
    return d / aid if aid else d


def _index():
    return common.load_json(_dir() / "index.json", None) or {"items": {}, "files": {}}


def _save(ix):
    common.save_json(_dir() / "index.json", ix)


# ------------------------------------------------------------------ copie des fichiers
def _safe_name(served):
    parts = [p for p in str(served or "").replace("\\", "/").split("/") if p not in ("", ".")]
    if not parts or any(p == ".." or ":" in p or SECRET.search(p) for p in parts) or len(parts) > 8:
        return None
    return "/".join(parts) if os.path.splitext(parts[-1])[1].lower() in WEB else None


def _resolve(local, bases):
    p = pathlib.Path(str(local))
    for c in ([p] if p.is_absolute() else [b / p for b in bases if b]):
        try:
            if c.is_file() and not SECRET.search(c.name) and c.suffix.lower() in WEB:
                return c
        except OSError:
            pass
    return None


def _entry_name(path):
    ext = pathlib.Path(str(path or "x.html")).suffix.lower()
    return "index.md" if ext == ".md" else "index.svg" if ext == ".svg" else "index.html"


def _snapshot(item, main, files, root, cwd):
    """Copie la page et ses fichiers dans le magasin. Un fichier disparu laisse la copie précédente en place."""
    base = _dir(item["id"]) / "files"
    bases = [pathlib.Path(x) for x in (root, os.path.dirname(str(main or "")) or None, cwd) if x]
    todo = {}
    if isinstance(files, str):
        try:
            files = json.loads(files)
        except Exception:
            files = None
    if isinstance(files, list):
        files = {(f.get("as") if isinstance(f, dict) else f): (f.get("path") if isinstance(f, dict) else f) for f in files}
    for served, local in list((files or {}).items())[:MAX_FILES]:
        name = _safe_name(served)
        src = _resolve(local or served, bases) if name else None
        if src:
            todo[name] = src
    src = _resolve(main, bases) if main else None
    if src:
        todo[_entry_name(main)] = src
    total, copied = 0, 0
    for name, src in todo.items():
        size = src.stat().st_size
        if size > MAX_FILE or total + size > MAX_TOTAL:
            continue
        dst = base / name
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
        total += size
        copied += 1
    names = sorted(str(f.relative_to(base)).replace("\\", "/") for f in base.rglob("*") if f.is_file()) if base.is_dir() else []
    item["entry"] = next((n for n in ("index.html", "index.md", "index.svg") if n in names), None)
    item["files"] = len(names)
    item["bytes"] = sum((base / n).stat().st_size for n in names)
    return copied


# ------------------------------------------------------------------ lecture des conversations
def _find(ix, url, slug):
    for a in ix["items"].values():
        if (url and a.get("claude_url") == url) or (slug and a.get("slug") == slug):
            return a
    return None


def _record(ix, use, text, result, ts, session):
    """Une publication réussie vue dans une conversation."""
    name, inp, cwd = use["name"], use["input"], use.get("cwd")
    res = result if isinstance(result, dict) else {}
    if name != "Artifact" and not res:
        try:
            res = json.loads(text)
        except Exception:
            res = {}
    m = URL.search(str(res.get("url") or "") or text or "")
    url = m.group(0) if m else None
    if not url or not (str(text or "").lstrip().startswith("Published") or res.get("url")):
        return
    slug = res.get("artifact_id") or res.get("slug")
    a = _find(ix, url, slug)
    if not a:
        aid = secrets.token_hex(12)
        a = ix["items"][aid] = {"id": aid, "source": "claude", "claude_url": url, "slug": slug, "created": ts, "versions": 0, "title": None}
    main = res.get("path") or inp.get("file_path")
    if name != "Artifact":
        files = inp.get("files")
        main = next((f.get("path") for f in files if isinstance(f, dict) and f.get("as") == "index.html"), None) if isinstance(files, list) else main
    if (ts or "") >= (a.get("updated") or ""):
        a.update(updated=ts, session=session, cwd=cwd, source_path=main, slug=slug or a.get("slug"))
        a["title"] = " ".join(str(res.get("title") or inp.get("title") or a.get("title") or "Artefact").split())[:120]
        a["description"] = " ".join(str(inp.get("description") or a.get("description") or "").split())[:300]
        a["icon"] = str(inp.get("icon") or a.get("icon") or "")[:20]
        a["versions"] = a.get("versions", 0) + 1
        _snapshot(a, main, inp.get("files"), inp.get("root"), cwd)


def _scan_file(ix, f):
    st = f.stat()
    seen = ix["files"].get(str(f)) or {"pos": 0, "uses": {}}
    if st.st_size == seen.get("size") and st.st_mtime == seen.get("mtime"):
        return False
    if st.st_size < seen["pos"]:
        seen = {"pos": 0, "uses": {}}
    uses = seen.get("uses") or {}
    with open(f, "rb") as h:
        h.seek(seen["pos"])
        pos = seen["pos"]
        for raw in h:
            if not raw.endswith(b"\n"):
                break
            pos += len(raw)
            if not uses and not any(k.encode() in raw for k in MARKS):
                continue
            if uses and not any(k.encode() in raw for k in MARKS) and not any(k.encode() in raw for k in uses):
                continue
            try:
                d = json.loads(raw)
            except Exception:
                continue
            c = (d.get("message") or {}).get("content")
            for b in c if isinstance(c, list) else []:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "tool_use":
                    n = b.get("name") or ""
                    inp = b.get("input") or {}
                    if (n == "Artifact" and inp.get("file_path") and inp.get("action") in (None, "publish")) or n.endswith(("claude-artifacts__publish_files", "claude-artifacts__publish_version")):
                        uses[b.get("id")] = {"name": n, "input": {k: v for k, v in inp.items() if k != "content"}, "cwd": d.get("cwd")}
                elif b.get("type") == "tool_result" and b.get("tool_use_id") in uses:
                    use = uses.pop(b["tool_use_id"])
                    if not b.get("is_error"):
                        x = b.get("content")
                        x = x if isinstance(x, str) else " ".join(z.get("text", "") for z in x or [] if isinstance(z, dict))
                        try:
                            _record(ix, use, x, d.get("toolUseResult"), d.get("timestamp"), f.stem)
                        except Exception as e:
                            from remote.server import logs
                            logs.exc("artefact", e)
    ix["files"][str(f)] = {"pos": pos, "size": st.st_size, "mtime": st.st_mtime, "uses": uses}
    return True


def scan(force=False, every=20):
    """Relit seulement ce qui a été ajouté aux conversations depuis la dernière fois."""
    global _scanned
    with _lock:
        if not force and time.time() - _scanned < every:
            return
        ix = _index()
        changed = False
        base = sessions.claude_home() / "projects"
        for f in sorted(base.glob("*/*.jsonl"), key=lambda p: p.stat().st_mtime) if base.is_dir() else []:
            try:
                changed |= _scan_file(ix, f)
            except OSError:
                pass
        if changed:
            _save(ix)
        _scanned = time.time()


# ------------------------------------------------------------------ publication depuis ClaudyBot
def publish(title=None, content=None, path=None, kind=None, files=None, description=None, cwd=None, session=None, aid=None):
    """Outil artifact_publish : une page écrite par Claude pendant un tour ClaudyBot. Les fichiers doivent être dans le dossier du tour."""
    root = pathlib.Path(cwd).resolve() if cwd else None

    def inside(p):
        x = pathlib.Path(str(p))
        x = (x if x.is_absolute() else (root / x if root else x)).resolve()
        if not root or root not in [x, *x.parents] or not x.is_file():
            raise ValueError(f"fichier hors du dossier de travail ou absent : {p}")
        if SECRET.search(x.name) or x.suffix.lower() not in WEB:
            raise ValueError(f"ce type de fichier ne peut pas être publié : {x.name}")
        return x
    main = inside(path) if path else None
    if not main:
        kind = kind if kind in pages.KINDS else "html"
        if not isinstance(content, str) or not content.strip():
            raise ValueError("donnez « path » (un fichier du projet) ou « content »")
        if len(content) > MAX_TEXT:
            raise ValueError("page trop grosse (16 Mo au plus)")
    extra = {}
    for f in (files or [])[:MAX_FILES]:
        x = inside(f)
        name = _safe_name(str(x.relative_to(main.parent if main and main.parent in x.parents else root)))
        if not name:
            raise ValueError(f"nom de fichier refusé : {f}")
        extra[name] = str(x)
    with _lock:
        ix = _index()
        a = ix["items"].get(aid) if aid else None
        if aid and (not a or a.get("source") != "claudybot"):
            raise ValueError("artefact inconnu : publiez-en un nouveau (sans « id »)")
        t = " ".join(str(title or "").split())[:120]
        if not a:   # même titre dans la même conversation : nouvelle version, pas un doublon
            a = next((x for x in ix["items"].values() if t and x.get("source") == "claudybot" and x.get("title") == t and x.get("session") == session and session), None)
        if not a:
            aid = secrets.token_hex(12)
            a = ix["items"][aid] = {"id": aid, "source": "claudybot", "created": common.iso(), "versions": 0}
        a.update(updated=common.iso(), session=session, cwd=cwd, deleted=False, versions=a.get("versions", 0) + 1,
                 title=t or a.get("title") or (main.stem if main else "Artefact"),
                 description=" ".join(str(description or a.get("description") or "").split())[:300])
        files_dir = _dir(a["id"]) / "files"
        if files_dir.is_dir():
            old = _dir(a["id"]) / f"v{a['versions'] - 1}"
            shutil.rmtree(old, ignore_errors=True)
            files_dir.rename(old)
            for stale in sorted(_dir(a["id"]).glob("v*"), key=lambda p: int(p.name[1:]))[:-5]:
                shutil.rmtree(stale, ignore_errors=True)
        files_dir.mkdir(parents=True, exist_ok=True)
        if main:
            _snapshot(a, str(main), extra, str(main.parent), cwd)
        else:
            (files_dir / f"index.{kind}").write_text(redact.redact(content), encoding="utf-8")
            _snapshot(a, None, extra, None, cwd)
        if not a.get("entry"):
            raise ValueError("la page n'a pas pu être copiée")
        _save(ix)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "artifact-publish", "target": a["id"], "title": a["title"],
                                                         "by": "remote.artifacts", "undo": "Artefacts : supprimer"})
    return public(a)


def put(aid, title, content, session=None, cwd=None, revive=False):
    """Page tenue à jour en place (liste des tâches, 2.33) : pas une version de plus à chaque étape. Rend son identifiant, ou None
    si Monsieur l'a retirée (revive : il vient de la redemander)."""
    if not isinstance(content, str) or not content.strip() or len(content) > MAX_TEXT:
        raise ValueError("page vide ou trop grosse (16 Mo au plus)")
    with _lock:
        ix = _index()
        a = ix["items"].get(aid) if aid else None
        if a and a.get("deleted") and not revive:
            return None
        if not a:
            aid = secrets.token_hex(12)
            a = ix["items"][aid] = {"id": aid, "source": "claudybot", "created": common.iso(), "versions": 1}
        a.update(updated=common.iso(), session=session, cwd=cwd or a.get("cwd"), deleted=False, title=" ".join(str(title or "").split())[:120] or a.get("title") or "Plan", live=True)
        d = _dir(aid) / "files"
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / "index.html.tmp"
        tmp.write_text(content, encoding="utf-8")
        tmp.replace(d / "index.html")
        _snapshot(a, None, None, None, None)
        if not a.get("entry"):
            raise ValueError("la page n'a pas pu être copiée")
        _save(ix)
    return aid


def one(aid):
    a = _index()["items"].get(aid)
    if not a or a.get("deleted"):
        raise KeyError("artefact inconnu")
    return public(a)


def add(title, content, kind="html", url=None, description=None):
    """Un artefact ajouté à la main depuis l'application : fichier HTML, Markdown ou SVG téléchargé, et son lien claude.ai s'il en a un.
    Si le lien est déjà connu (publié depuis ce PC), la page fournie complète la copie qui manquait."""
    kind = kind if kind in pages.KINDS else "html"
    if not isinstance(content, str) or not content.strip() or len(content) > MAX_TEXT:
        raise ValueError("page vide ou trop grosse (16 Mo au plus)")
    m = URL.fullmatch(str(url or "").strip().split("?")[0]) if url else None
    if url and not m:
        raise ValueError("lien claude.ai non reconnu (il ressemble à https://claude.ai/artifact/…)")
    with _lock:
        ix = _index()
        a = _find(ix, m.group(0), None) if m else None
        if not a:
            aid = secrets.token_hex(12)
            a = ix["items"][aid] = {"id": aid, "source": "claude" if m else "import", "created": common.iso(), "claude_url": m.group(0) if m else None, "versions": 1}
        t = " ".join(str(title or "").split())[:120]
        a.update(updated=a.get("updated") or common.iso(), deleted=False, title=t or a.get("title") or pages._title(content, kind, None),
                 description=" ".join(str(description or a.get("description") or "").split())[:300])
        files = _dir(a["id"]) / "files"
        files.mkdir(parents=True, exist_ok=True)
        (files / f"index.{kind}").write_text(content, encoding="utf-8")
        _snapshot(a, None, None, None, None)
        _save(ix)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "artifact-add", "target": a["id"], "by": "remote.artifacts", "undo": "Artefacts : supprimer"})
    return public(a)


# ------------------------------------------------------------------ liste et affichage
# ------------------------------------------------------------------ adresses signées
# La page est isolée (bac à sable) : ses images et ses sons partent sans le cookie de session. L'adresse porte donc sa propre
# preuve, donnée seulement à l'application déverrouillée, et valable quelques heures.
def _key():
    f = _dir() / "adresses.key"
    try:
        return f.read_bytes()
    except OSError:
        f.parent.mkdir(parents=True, exist_ok=True)
        k = secrets.token_bytes(32)
        f.write_bytes(k)
        return k


def _sign(pc, aid, hour):
    return hmac.new(_key(), f"{pc}|{aid}|{hour}".encode(), "sha256").hexdigest()[:32]


def link(aid, pc="", hours=24):
    hour = int(time.time() // 3600) + hours
    return ("/artifact/" + ("@" + urllib.parse.quote(pc) + "/" if pc else "") + f"{aid}~{hour}-{_sign(pc, aid, hour)}/")


def ticket_ok(ticket, aid, pc=""):
    hour, _, sig = str(ticket or "").partition("-")
    return hour.isdigit() and int(hour) >= time.time() // 3600 and hmac.compare_digest(sig, _sign(pc, aid, int(hour)))


def public(a):
    out = {k: a.get(k) for k in ("id", "source", "title", "description", "icon", "created", "updated", "session", "versions", "claude_url", "files", "bytes")}
    out["viewable"] = bool(a.get("entry"))
    out["project"] = pathlib.PureWindowsPath(a["cwd"]).name if a.get("cwd") else None
    out["url"] = link(a["id"]) if a.get("entry") else None
    return out


def listing(session=None):
    scan()
    out = [public(a) for a in _index()["items"].values() if not a.get("deleted")]
    for p in pages.listing():   # les aperçus gardés (2.20) sont aussi des artefacts
        out.append({"id": p["id"], "source": "page", "title": p["title"], "description": "", "icon": p["kind"], "created": p["created"], "updated": p["updated"],
                    "session": p["session"], "versions": len(p["versions"]), "claude_url": None, "viewable": True, "url": link(p["id"]), "project": None})
    if session:
        out = [x for x in out if x.get("session") == session]
    return sorted(out, key=lambda x: x.get("updated") or "", reverse=True)


def delete(aid, undo=False):
    """Rien n'est effacé : l'artefact sort de la liste (celui publié sur claude.ai y reste)."""
    with _lock:
        ix = _index()
        a = ix["items"].get(aid)
        if not a:
            raise KeyError("artefact inconnu")
        a["deleted"] = not undo
        _save(ix)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "artifact-undelete" if undo else "artifact-delete",
                                                         "target": aid, "by": "remote.artifacts", "undo": "Artefacts : annuler"})
    return {"ok": True}


def csp(base):
    """Bac à sable : la page ne voit que ses fichiers (et les mêmes bibliothèques publiques que sur claude.ai), sans requête vers l'extérieur."""
    return ("sandbox allow-scripts allow-popups; default-src 'none'; "
            f"script-src {base} 'unsafe-inline' {CDN}; style-src {base} 'unsafe-inline' {CDN} https://fonts.googleapis.com; "
            f"img-src {base} data: blob:; media-src {base} data: blob:; font-src {base} data: {CDN} https://fonts.gstatic.com; "
            f"connect-src {base} data: blob:; worker-src blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'")


MIME = {".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".md": "text/html; charset=utf-8",
        ".txt": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
        ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
        ".ttf": "font/ttf", ".otf": "font/otf", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4",
        ".mp4": "video/mp4", ".webm": "video/webm", ".pdf": "application/pdf", ".wasm": "application/wasm", ".glb": "model/gltf-binary"}


def serve(aid, rel):
    """(octets, type) d'un fichier de l'artefact ; KeyError s'il n'existe pas."""
    if not ID.match(aid or ""):
        raise KeyError("artefact inconnu")
    a = _index()["items"].get(aid)
    if not a and not rel:   # un aperçu gardé (2.20) s'ouvre par la même adresse
        return pages.render(aid, None), MIME[".html"]
    if not a or a.get("deleted") or not a.get("entry"):
        raise KeyError("artefact inconnu ou sans copie sur ce PC")
    name = _safe_name(rel) if rel else a["entry"]
    base = (_dir(aid) / "files").resolve()
    f = (base / name).resolve() if name else None
    if not f or base not in f.parents or not f.is_file():
        raise KeyError("fichier absent")
    data, ext = f.read_bytes(), f.suffix.lower()
    if name == a["entry"]:
        title = html.escape(a.get("title") or "Artefact")
        if ext == ".md":
            css = pages.BASE + "body{max-width:44rem;margin:0 auto;padding:1.25rem}pre{background:#f4f1ec;padding:.8rem;border-radius:8px;overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #ddd6cc;padding:.35rem .6rem}img{max-width:100%}" + pages.TABLE
            data = pages.SHELL.format(title=title, css=css, body=pages.markdown(data.decode("utf-8", "replace"))).encode()
        elif ext == ".svg":
            data = pages.SHELL.format(title=title, css=pages.BASE + "body{display:grid;place-items:center;min-height:100vh}svg{max-width:100%;max-height:100vh;height:auto}",
                                      body=data.decode("utf-8", "replace")).encode()
            return data, MIME[".html"]
        elif not re.search(rb"<html[\s>]|<!doctype html", data[:3000], re.I):   # un artefact claude.ai est un fragment : on l'habille comme là-bas
            data = (b"<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                    b"<style>:root{color-scheme:light dark}body{margin:0;font-family:system-ui,sans-serif}</style></head><body>" + data + b"</body></html>")
    return data, MIME.get(ext, "application/octet-stream")
