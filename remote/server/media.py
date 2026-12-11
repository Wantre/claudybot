"""Médias et fichiers : envoi brut (images, PDF, texte, tout fichier) avec authentification déjà vérifiée par le serveur,
et confinement strict : uniquement dans un projet connu / une racine autorisée, ou une pièce jointe envoyée depuis l'app.
Jamais : secrets (.env, clés, jetons, .credentials.json…), dossiers .git / node_modules, liens qui sortent de la racine.
HTML / SVG / JS ne sont jamais rendus par le navigateur (téléchargement forcé + CSP sandbox) ; l'application affiche un SVG seulement dans une balise <img>,
où aucun script ne s'exécute."""
import hashlib, mimetypes, os, pathlib, urllib.parse
from core import common
from remote.server import engine, sessions

MAX_RAW = 200 * 1024 * 1024
INLINE_OK = {"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "application/pdf",
             "text/plain", "text/markdown", "text/csv", "application/json", "audio/mpeg", "audio/ogg", "audio/wav", "video/mp4", "video/webm"}
EXTRA = {".md": "text/markdown", ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".log": "text/plain", ".py": "text/plain", ".js": "text/plain",
         ".ts": "text/plain", ".mjs": "text/plain", ".ps1": "text/plain", ".sh": "text/plain", ".yaml": "text/plain", ".yml": "text/plain",
         ".toml": "text/plain", ".java": "text/plain", ".c": "text/plain", ".cpp": "text/plain", ".cs": "text/plain", ".go": "text/plain",
         ".rs": "text/plain", ".css": "text/plain", ".jsonl": "text/plain", ".ini": "text/plain", ".bat": "text/plain"}

def roots():
    """Racines autorisées : projets connus (y compris lecture seule : on ne fait que lire), racines déclarées, dossier ClaudyBot."""
    out = [p["cwd"] for p in sessions.list_projects() if p.get("cwd")]
    out += list(common.config().get("remote", {}).get("project_roots", [])) + [str(common.root())]
    try:
        from remote.server import storage
        out += [l["path"] for l in storage.cfg().get("locations", []) if l.get("path")]
    except Exception:
        pass
    seen, res = set(), []
    for r in out:
        k = os.path.normcase(os.path.abspath(r))
        if k not in seen and os.path.isdir(r):
            seen.add(k); res.append(r)
    return res

def resolve(q, cwd=None):
    """-> pathlib.Path ou None. q: upload=<id> | (project|cwd)+file | path=<absolu dans une racine autorisée>."""
    if q.get("upload"):
        return engine.upload_path(q["upload"])
    if q.get("file") and cwd:
        return engine.safe_path(cwd, q["file"])
    p = q.get("path")
    if p and q.get("sid") and sessions.shared_ok(q["sid"], p):   # 2.15 : fichier envoyé à Monsieur par Claude dans cette conversation (2.29 : ou lu, écrit, cité)
        fp = pathlib.Path(os.path.abspath(p))
        try:
            real = fp.resolve()   # un lien ne doit pas mener à un fichier protégé
        except OSError:
            real = fp
        if fp.is_file() and not any(engine.DENY.search(part) for part in fp.parts[1:] + real.parts[1:]):
            return fp
    if p:
        ap = os.path.abspath(p)
        for r in roots():
            ra = os.path.abspath(r)
            if os.path.normcase(ap) == os.path.normcase(ra) or os.path.normcase(ap).startswith(os.path.normcase(ra.rstrip("\\/")) + os.sep):
                sp = engine.safe_path(ra, os.path.relpath(ap, ra))
                if sp:
                    return sp
    return None

def mime_of(path):
    ext = path.suffix.lower()
    return EXTRA.get(ext) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"

def send(h, path, download=False):
    """Envoie le fichier. h = handler HTTP. Gère ETag / 304 et Range (lecture vidéo/audio, gros PDF)."""
    if not path or not path.is_file():
        return h.send_json({"error": "fichier introuvable ou protégé"}, 404)
    st = path.stat()
    if st.st_size > MAX_RAW:
        return h.send_json({"error": "fichier trop gros pour l'aperçu (200 Mo max)"}, 413)
    mime = mime_of(path); etag = '"' + hashlib.sha1(f"{path}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:20] + '"'
    inline = (mime in INLINE_OK) and not download
    if mime.startswith("text/") or mime == "application/json":
        mime += "; charset=utf-8"
    if h.headers.get("If-None-Match") == etag:
        h.send_response(304); h.send_header("ETag", etag); h.end_headers(); return True
    start, end = 0, st.st_size - 1; rng = h.headers.get("Range") or ""
    partial = rng.startswith("bytes=") and "," not in rng
    if partial:
        a, _, b = rng[6:].partition("-")
        try:
            if a:
                start = int(a); end = int(b) if b else end
            else:
                start = max(0, st.st_size - int(b))
        except ValueError:
            partial = False; start, end = 0, st.st_size - 1
        if partial and (start > end or start >= st.st_size):
            h.send_response(416); h.send_header("Content-Range", f"bytes */{st.st_size}"); h.end_headers(); return True
        end = min(end, st.st_size - 1)
    n = end - start + 1
    h.send_response(206 if partial else 200)
    h.send_header("Content-Type", mime); h.send_header("Content-Length", str(n)); h.send_header("ETag", etag)
    h.send_header("Accept-Ranges", "bytes"); h.send_header("Cache-Control", "private, no-cache" if "remote-uploads" in str(path) else "private, max-age=600")   # une pièce jointe peut être annotée (2.28) : revalidée
    h.send_header("X-Content-Type-Options", "nosniff")
    if not mime.startswith("application/pdf"):   # le lecteur PDF du navigateur ne s'ouvre pas dans un document sandboxé
        h.send_header("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'")
    fn = urllib.parse.quote(path.name)
    h.send_header("Content-Disposition", f"{'inline' if inline else 'attachment'}; filename*=UTF-8''{fn}")
    if partial:
        h.send_header("Content-Range", f"bytes {start}-{end}/{st.st_size}")
    h.end_headers()
    with open(path, "rb") as f:
        f.seek(start); left = n
        while left > 0:
            chunk = f.read(min(262144, left))
            if not chunk:
                break
            try:
                h.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                break
            left -= len(chunk)
    return True

def save_into_project(cwd, rel_dir, name, raw):
    """Enregistre un fichier envoyé depuis le téléphone DANS un projet (dossier autorisé, jamais d'écrasement, jamais lecture seule)."""
    if not cwd or any(n and n.lower() in cwd.lower() for n in common.never_modify()):
        return None   # projet en lecture seule : jamais d'écriture
    d = engine.safe_path(cwd, rel_dir or "")
    if not d or not d.is_dir():
        return None
    import re
    base = re.sub(r"[^\w.\- ]+", "_", os.path.basename(name or "fichier"))[:120] or "fichier"
    stem, ext = os.path.splitext(base); t = d / base; i = 1
    while t.exists():
        t = d / f"{stem} ({i}){ext}"; i += 1
    if not engine.safe_path(cwd, os.path.relpath(t, cwd)):
        return None
    t.write_bytes(raw)
    return {"path": pathlib.Path(os.path.relpath(t, cwd)).as_posix(), "size": len(raw), "name": t.name}
