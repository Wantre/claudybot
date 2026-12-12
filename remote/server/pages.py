"""Artefacts et pages (2.20.0).

Un bloc HTML, SVG ou Markdown d'une réponse s'ouvre en aperçu ; Monsieur peut en faire une page gardée sur ce PC, avec ses
versions, ouverte sur le tailnet à l'adresse /page/<id>.

Le contenu vient d'une réponse de Claude : il n'est jamais traité comme une partie de l'application. Il est servi dans un bac à
sable (origine à part, aucune requête réseau, aucun accès aux cookies ni à l'API de ClaudyBot)."""
import html, re, secrets, shutil, threading, time
from core import common, redact

KINDS = ("html", "svg", "md")
MAX = 400_000
DRAFT_TTL = 86400
CSP = ("sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; "
       "font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'")
ID = re.compile(r"^[0-9a-f]{24}$")
_lock = threading.Lock()


def _dir(pid=None):
    d = common.state("pages")
    d.mkdir(parents=True, exist_ok=True)
    return d / pid if pid else d


def _meta(pid):
    if not ID.match(pid or ""):
        raise KeyError("page inconnue")
    m = common.load_json(_dir(pid) / "meta.json", None)
    if not m:
        raise KeyError("page inconnue")
    return m


def _save(m):
    common.save_json(_dir(m["id"]) / "meta.json", m)


def _log(action, pid, **kw):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "target": pid, "by": "remote.pages", **kw})


def _title(content, kind, title):
    t = " ".join(str(title or "").split())
    if not t and kind == "html":
        m = re.search(r"<title[^>]*>(.*?)</title>|<h1[^>]*>(.*?)</h1>", content, re.I | re.S)
        t = html.unescape(re.sub(r"<[^>]+>", "", next(g for g in m.groups() if g is not None))) if m else ""
    if not t and kind == "md":
        m = re.search(r"^#{1,3}\s+(.+)$", content, re.M)
        t = m.group(1) if m else ""
    return " ".join(t.split())[:90] or {"html": "Page", "svg": "Dessin", "md": "Document"}[kind]


def _check(content, kind):
    if kind not in KINDS:
        raise ValueError("type de page inconnu")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("page vide")
    if len(content) > MAX:
        raise ValueError("page trop grosse (400 000 caractères au plus)")
    return redact.redact(content)


def _sweep():
    """Les aperçus jamais gardés disparaissent après un jour."""
    for d in _dir().iterdir():
        m = common.load_json(d / "meta.json", None)
        if m and not m.get("saved") and time.time() - m.get("touched", 0) > DRAFT_TTL and ID.match(d.name):
            shutil.rmtree(d, ignore_errors=True)


def create(content, kind, title=None, session=None, save=False):
    content = _check(content, kind)
    with _lock:
        _sweep()
        for d in _dir().iterdir():   # le même aperçu rouvert ne crée pas de doublon
            m = common.load_json(d / "meta.json", None)
            if m and m["kind"] == kind and not m.get("saved") and (d / f"v{m['current']}.txt").read_text(encoding="utf-8") == content:
                break
        else:
            m = None
        if not m:
            m = {"id": secrets.token_hex(12), "kind": kind, "title": _title(content, kind, title), "created": common.iso(), "saved": False,
                 "session": session if re.fullmatch(r"[\w-]{1,80}", str(session or "")) else None, "current": 1,
                 "versions": [{"n": 1, "ts": common.iso(), "why": "première version", "chars": len(content)}]}
            _dir(m["id"]).mkdir()
            (_dir(m["id"]) / "v1.txt").write_text(content, encoding="utf-8")
        m.update(touched=time.time(), updated=common.iso())
        _save(m)
    return keep(m["id"]) if save else public(m)


def public(m, content=False):
    out = {k: m.get(k) for k in ("id", "kind", "title", "created", "updated", "saved", "session", "current", "versions")}
    out["url"] = f"/page/{m['id']}"
    if content:
        out["content"] = (_dir(m["id"]) / f"v{m['current']}.txt").read_text(encoding="utf-8")
    return out


def listing():
    out = []
    for d in _dir().iterdir():
        m = common.load_json(d / "meta.json", None)
        if m and m.get("saved") and not m.get("deleted"):
            out.append(public(m))
    return sorted(out, key=lambda x: x["updated"] or "", reverse=True)


def get(pid):
    return public(_meta(pid), content=True)


def keep(pid, title=None):
    with _lock:
        m = _meta(pid)
        m.update(saved=True, updated=common.iso(), deleted=False)
        if title:
            m["title"] = " ".join(str(title).split())[:90] or m["title"]
        _save(m)
    _log("page-save", pid, title=m["title"], undo="Pages : supprimer")
    return public(m)


def _push(m, content, why):
    n = m["versions"][-1]["n"] + 1
    (_dir(m["id"]) / f"v{n}.txt").write_text(content, encoding="utf-8")
    m["versions"].append({"n": n, "ts": common.iso(), "why": why[:120], "chars": len(content)})
    for old in m["versions"][:-30]:
        (_dir(m["id"]) / f"v{old['n']}.txt").unlink(missing_ok=True)
    m["versions"] = m["versions"][-30:]
    m.update(current=n, updated=common.iso(), touched=time.time())


def update(pid, content, why=None):
    with _lock:
        m = _meta(pid)
        content = _check(content, m["kind"])
        before = m["current"]
        if content != (_dir(pid) / f"v{before}.txt").read_text(encoding="utf-8"):
            _push(m, content, " ".join(str(why or "modifiée").split()))
            _save(m)
            _log("page-update", pid, undo=f"Pages : revenir à la version {before}")
    return public(m, content=True)


def restore(pid, n):
    with _lock:
        m = _meta(pid)
        if int(n) not in [v["n"] for v in m["versions"]]:
            raise KeyError("version inconnue")
        before = m["current"]
        _push(m, (_dir(pid) / f"v{int(n)}.txt").read_text(encoding="utf-8"), f"retour à la version {int(n)}")
        _save(m)
    _log("page-restore", pid, version=int(n), undo=f"Pages : revenir à la version {before}")
    return public(m, content=True)


def delete(pid, undo=False):
    """Rien n'est effacé : la page sort de la liste et son adresse ne répond plus, jusqu'à « Annuler »."""
    with _lock:
        m = _meta(pid)
        m["deleted"] = not undo
        _save(m)
    _log("page-undelete" if undo else "page-delete", pid, undo="Pages : annuler la suppression")
    return public(m)


# ------------------------------------------------------------------ affichage
SHELL = ("<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
         "<title>{title}</title><style>{css}</style></head><body>{body}</body></html>")
# Tableaux : aucun mot coupé au milieu, défilement sur le côté et première colonne fixe sur un petit écran (2.33)
TABLE = (".t{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:0 0 1rem}.t table{border-collapse:collapse;overflow-wrap:break-word;word-break:normal}"
         ".t td,.t th{vertical-align:top;text-align:left;min-width:5.5rem}"
         "@media(max-width:700px){.t table{width:max-content;min-width:100%}.t td,.t th{max-width:15rem}"
         ".t tr>:first-child:not(:last-child){position:sticky;left:0;max-width:9rem;background:Canvas;z-index:1}}")
BASE = "html{color-scheme:light}body{margin:0;background:#fff;color:#1d1a17;font:16px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}"


def _inline(s):
    codes = []
    s = re.sub(r"`([^`\n]+)`", lambda m: codes.append(m.group(1)) or f"\x00{len(codes) - 1}\x00", s)
    s = html.escape(s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"(?<![*\w])\*([^*\n]+)\*(?!\w)", r"<em>\1</em>", s)
    s = re.sub(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", r'<a href="\2" rel="noopener noreferrer">\1</a>', s)
    return re.sub(r"\x00(\d+)\x00", lambda m: f"<code>{html.escape(codes[int(m.group(1))])}</code>", s)


def markdown(src):
    lines, out, i, para = src.replace("\r", "").split("\n"), [], 0, []

    def flush():
        if para:
            out.append(f"<p>{_inline(' '.join(para))}</p>")
            para.clear()
    while i < len(lines):
        l = lines[i]
        if l.startswith("```"):
            flush()
            i += 1
            buf = []
            while i < len(lines) and not lines[i].startswith("```"):
                buf.append(lines[i])
                i += 1
            out.append(f"<pre><code>{html.escape(chr(10).join(buf))}</code></pre>")
            i += 1
            continue
        m = re.match(r"^(#{1,4})\s+(.*)", l)
        if m:
            flush()
            out.append(f"<h{len(m.group(1))}>{_inline(m.group(2))}</h{len(m.group(1))}>")
        elif re.match(r"^\s*([-*+]|\d+[.)])\s+", l):
            flush()
            tag, items = ("ol" if re.match(r"^\s*\d", l) else "ul"), []
            while i < len(lines) and re.match(r"^\s*([-*+]|\d+[.)])\s+", lines[i]):
                items.append("<li>" + _inline(re.sub(r"^\s*([-*+]|\d+[.)])\s+", "", lines[i])) + "</li>")
                i += 1
            out.append(f"<{tag}>{''.join(items)}</{tag}>")
            continue
        elif l.startswith("|") and i + 1 < len(lines) and re.match(r"^\|[\s:|-]+\|\s*$", lines[i + 1]):
            flush()
            cells = lambda r: [_inline(c.strip()) for c in r.strip()[1:-1].split("|")]
            head = cells(l)
            i += 2
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                rows.append(cells(lines[i]))
                i += 1
            out.append("<div class=\"t\"><table><tr>" + "".join(f"<th>{c}</th>" for c in head) + "</tr>"
                       + "".join("<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in rows) + "</table></div>")
            continue
        elif l.startswith(">"):
            flush()
            out.append(f"<blockquote>{_inline(l.lstrip('> '))}</blockquote>")
        elif re.match(r"^\s*(-{3,}|\*{3,})\s*$", l):
            flush()
            out.append("<hr>")
        elif not l.strip():
            flush()
        else:
            para.append(l)
        i += 1
    flush()
    return "\n".join(out)


def render(pid, version=None):
    m = _meta(pid)
    if m.get("deleted"):
        raise KeyError("page supprimée")
    n = int(version) if str(version or "").isdigit() else m["current"]
    f = _dir(pid) / f"v{n}.txt"
    if not f.exists():
        raise KeyError("version inconnue")
    src = f.read_text(encoding="utf-8")
    title = html.escape(m["title"])
    if m["kind"] == "html":
        if re.search(r"<html[\s>]|<!doctype html", src[:2000], re.I):
            return src.encode("utf-8")
        return SHELL.format(title=title, css=BASE + "body{padding:16px}", body=src).encode("utf-8")
    if m["kind"] == "svg":
        css = BASE + "body{display:grid;place-items:center;min-height:100vh}svg{max-width:100%;max-height:100vh;height:auto}"
        return SHELL.format(title=title, css=css, body=src).encode("utf-8")
    css = BASE + ("body{max-width:44rem;margin:0 auto;padding:1.25rem}h1,h2,h3{line-height:1.25}pre{background:#f4f1ec;padding:.8rem;border-radius:8px;overflow:auto}"
                  "code{font-family:ui-monospace,monospace;font-size:.9em}.t{overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #ddd6cc;padding:.35rem .6rem;text-align:left}"
                  "blockquote{margin:0;padding-left:1rem;border-left:3px solid #d8cfc2;color:#5b544c}" + TABLE)
    return SHELL.format(title=title, css=css, body=markdown(src)).encode("utf-8")
