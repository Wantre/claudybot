"""Connecteurs réels de Claude (2.17.0).

- Catalogue : la page publique https://claude.com/marketplace/connectors-plugins embarque tout l'annuaire officiel
  (nom, résumé, icône, adresse MCP, catégories, popularité, lien « Ajouter dans Claude »). Gardé 24 h sur le PC.
- Compte : `claude mcp list` donne les connecteurs claude.ai du compte et ceux ajoutés à Claude Code, avec leur état.
- Icônes (2.20.0) : celle du catalogue officiel, où qu'elle soit hébergée, sinon celle du site du connecteur. Elles passent par le
  relais de sortie (adresses publiques en HTTPS seulement), sont reconnues à leur contenu et relayées par ce serveur.
- Chaque connecteur peut être coupé pour ClaudyBot (ses outils sont alors retirés des tours lancés par l'app).
Aucun jeton n'est lu ni renvoyé : les connexions se font sur claude.ai ou par le flux OAuth existant."""
import hashlib, html, json, os, pathlib, re, threading, time, urllib.parse, urllib.request
from core import common
from remote.server import logs, netguard

PAGE = "https://claude.com/marketplace/connectors-plugins"
DETAIL = "https://claude.com/marketplace/connectors/{slug}"
MANAGE = "https://claude.ai/customize/connectors"
ICON_MAX, ICON_REV, ICON_RETRY = 1_500_000, "2", 86400
ICON_EXT = {"image/svg+xml": "svg", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/x-icon": "ico"}
# hébergeurs partagés : leur propre logo ne dit rien du connecteur
SHARED = {"run.app", "vercel.app", "workers.dev", "pages.dev", "onrender.com", "herokuapp.com", "azurewebsites.net", "azurecontainerapps.io",
          "amazonaws.com", "cloudfront.net", "fly.dev", "netlify.app", "github.io", "railway.app", "googleapis.com", "composio.dev",
          "supabase.co", "ngrok.app", "ngrok.io", "web.app", "firebaseapp.com", "appspot.com", "replit.app", "deno.dev", "modal.run", "hf.space"}
UA = "Mozilla/5.0 (compatible; ClaudyBot)"
TTL, ACC_TTL = 86400, 300
CATS = {"productivity": "Productivité", "communication": "Communication", "creative": "Création", "development": "Développement",
        "code": "Code", "data": "Données", "data-analytics": "Données et analyse", "education": "Éducation", "finance": "Finance",
        "financial-services": "Services financiers", "health": "Santé", "healthcare": "Santé", "life-sciences": "Sciences du vivant",
        "marketing": "Marketing", "sales": "Ventes", "sales-and-marketing": "Ventes et marketing", "commerce": "Commerce",
        "shopping": "Achats", "travel": "Voyage", "lifestyle": "Vie quotidienne", "entertainment": "Divertissement",
        "legal": "Juridique", "security": "Sécurité", "design": "Design", "analytics": "Analyse", "media": "Médias",
        "customer-support": "Support client", "human-resources": "Ressources humaines", "science": "Science", "news": "Actualité"}
SLUG = re.compile(r"^[a-z0-9][a-z0-9._-]{0,90}$")
_lock = threading.Lock()
_mem = {}


def _dir():
    d = common.state("catalog"); d.mkdir(parents=True, exist_ok=True)
    return d


def _get(url, limit=8_000_000, timeout=30):
    test = os.environ.get("CBR_CATALOG_DIR")   # banc de test : pages locales à la place d'internet
    if test:
        name = "page.html" if url == PAGE else ("detail.html" if "/marketplace/connectors/" in url else "icon.svg")
        return (pathlib.Path(test) / name).read_bytes(), "image/svg+xml" if name.endswith("svg") else "text/html"
    rq = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "fr,en;q=0.8"})
    with urllib.request.urlopen(rq, timeout=timeout) as r:
        data = r.read(limit + 1)
        if len(data) > limit:
            raise ValueError("réponse trop grosse")
        return data, r.headers.get("Content-Type", "")


def _flight(text):
    """Les données de la page (format Next.js) mises bout à bout."""
    out = []
    for m in re.findall(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)', text):
        try:
            out.append(json.loads(m))
        except ValueError:
            pass
    return "".join(out)


def _array(data, key, need):
    best = []
    for m in re.finditer('"%s":\\[' % key, data):
        try:
            v, _ = json.JSONDecoder().raw_decode(data, m.end() - 1)
        except ValueError:
            continue
        if len(v) > len(best) and v and all(need(x) for x in v[:3]):
            best = v
    return best


def parse_catalog(text):
    items = _array(_flight(text), "items", lambda x: isinstance(x, dict) and "slug" in x and "title" in x)
    out = []
    for x in items:
        if not SLUG.match(str(x.get("slug") or "")):
            continue
        out.append({"slug": x["slug"], "title": str(x.get("title") or x["slug"])[:80], "line": str(x.get("oneLiner") or "")[:200],
                    "icon": x.get("iconUrl") or "", "edge": bool(x.get("iconEdgeToEdge")), "url": x.get("serverUrl") or "",
                    "author": str(x.get("author") or "")[:60], "type": x.get("type") or "remote",
                    "cats": [c for c in (x.get("categories") or []) if isinstance(c, str)][:6],
                    "code": "claude-code" in (x.get("worksWith") or []), "verified": bool(x.get("verifiedTier")),
                    "directory": x.get("directoryUrl") if str(x.get("directoryUrl") or "").startswith("https://claude.ai/directory/") else "",
                    "pop": int(x.get("popularityScore") or 0), "added": str(x.get("addedAt") or "")[:10]})
    return out


def catalog(refresh=False):
    f = _dir() / "connectors.json"
    with _lock:
        d = _mem.get("cat") or common.load_json(f, None) or {"fetched": 0, "items": []}
        if d["items"] and not refresh and time.time() - d["fetched"] < TTL:
            _mem["cat"] = d
            return d
        try:
            raw, _ = _get(PAGE)
            items = parse_catalog(raw.decode("utf-8", "replace"))
            if len(items) < (1 if os.environ.get("CBR_CATALOG_DIR") else 50):
                raise ValueError("catalogue illisible (la page a changé)")
            d = {"fetched": time.time(), "items": items}
            common.save_json(f, d)
        except Exception as e:
            d = dict(d, error=f"{type(e).__name__}: {str(e)[:120]}")
            logs.exc("catalogue", e)
        _mem["cat"] = d
        return d


def _public_item(x, mine=None):
    a = (mine or {}).get(x["slug"])
    return {"slug": x["slug"], "title": x["title"], "line": x["line"], "author": x["author"], "type": x["type"], "verified": x["verified"],
            "code": x["code"], "cats": [CATS.get(c, c.replace("-", " ").capitalize()) for c in x["cats"]],
            "icon": _icon_ref(x["slug"]) if x["icon"] or _site_icons(x["url"]) else "", "edge": x["edge"], "url": x["url"],
            "directory": x["directory"], "mine": a and {"name": a["name"], "status": a["status"], "source": a["source"]}}


def search(q="", cat="", offset=0, limit=40, refresh=False):
    d = catalog(refresh)
    acc = account(background=True)
    mine = {a["slug"]: a for a in acc["connectors"] if a.get("slug")}
    items = d["items"]
    cats = {}
    for x in items:
        for c in x["cats"]:
            cats[c] = cats.get(c, 0) + 1
    if cat:
        items = [x for x in items if cat in x["cats"]]
    words = [w for w in _norm(q).split() if w]
    if words:
        def score(x):
            t, rest = _norm(x["title"]), _norm(f"{x['line']} {x['author']} {x['slug']} {' '.join(CATS.get(c, c) for c in x['cats'])}")
            if not all(w in t or w in rest for w in words):
                return None
            return (0 if t == " ".join(words) else 1 if t.startswith(words[0]) else 2 if all(w in t for w in words) else 3, -x["pop"])
        scored = [(score(x), x) for x in items]
        items = [x for s, x in sorted((p for p in scored if p[0] is not None), key=lambda p: p[0])]
    else:
        items = sorted(items, key=lambda x: -x["pop"])
    offset, limit = max(0, int(offset)), min(max(1, int(limit)), 100)
    return {"items": [_public_item(x, mine) for x in items[offset:offset + limit]], "total": len(items), "catalog": len(d["items"]),
            "fetched": d["fetched"], "error": d.get("error"),
            "categories": [{"id": c, "name": CATS.get(c, c.replace("-", " ").capitalize()), "n": n} for c, n in sorted(cats.items(), key=lambda p: -p[1])]}


def detail(slug):
    if not SLUG.match(slug or ""):
        raise ValueError("connecteur inconnu")
    x = next((i for i in catalog()["items"] if i["slug"] == slug), None)
    if not x:
        raise ValueError("connecteur inconnu")
    f = _dir() / f"d-{slug}.json"
    extra = common.load_json(f, None)
    if not extra or time.time() - extra.get("fetched", 0) > TTL * 3:
        try:
            text = _get(DETAIL.format(slug=slug))[0].decode("utf-8", "replace")
            data = _flight(text)
            tools = []
            for m in re.finditer(r'"tools":\[', data):
                try:
                    v, _ = json.JSONDecoder().raw_decode(data, m.end() - 1)
                except ValueError:
                    continue
                if v and all(isinstance(t, str) for t in v):
                    tools = [t[:80] for t in v][:200]
                    break
            desc = re.search(r'<meta name="description" content="([^"]*)"', text)
            extra = {"fetched": time.time(), "tools": tools, "description": html.unescape(desc.group(1))[:1200] if desc else ""}
            common.save_json(f, extra)
        except Exception as e:
            extra = extra or {"tools": [], "description": "", "error": type(e).__name__}
    mine = {a["slug"]: a for a in account(background=True)["connectors"] if a.get("slug")}
    return {**_public_item(x, mine), "description": extra.get("description") or x["line"], "tools": extra.get("tools") or [],
            "page": DETAIL.format(slug=slug), "manage": MANAGE}


def _icon_ref(slug):
    return f"/api/connectors/icon/{slug}?v={ICON_REV}"


def _site_key(target):
    return "site-" + hashlib.sha1(str(target).encode()).hexdigest()[:16]


def _site_icons(url):
    """Où chercher le logo sur le site du connecteur, quand le catalogue n'en donne pas (ou qu'il ne répond plus)."""
    u = urllib.parse.urlsplit(str(url or ""))
    host = (u.hostname or "").lower()
    if u.scheme != "https" or "." not in host or re.fullmatch(r"[\d.]+", host) or "{" in host:
        return []
    labels = host.split(".")
    domain = ".".join(labels[-3:] if len(labels) > 2 and labels[-2] in ("co", "com") and len(labels[-1]) == 2 else labels[-2:])
    if domain == "anthropic.com":                    # les connecteurs d'Anthropic : le logo de Claude
        domain, host = "claude.com", "claude.com"
    hosts = [host] if domain in SHARED else [domain, "www." + domain, host]
    return [f"https://{h}/{f}" for h in dict.fromkeys(hosts) for f in ("apple-touch-icon.png", "favicon.ico")]


def _kind(data):
    """Le type est lu dans le fichier : l'en-tête annoncé par un site ne suffit pas."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data[:4] == b"\x00\x00\x01\x00":
        return "image/x-icon"
    head = data[:4000].lstrip(b"\xef\xbb\xbf \r\n\t").lower()
    if head.startswith((b"<svg", b"<?xml", b"<!--", b"<!doctype svg")) and b"<svg" in head:
        return "image/svg+xml"
    return None


def _fit_svg(data):
    """Sans « viewBox », un SVG ne se réduit pas : seul son coin haut gauche apparaît (logos « zoomés »). On l'ajoute."""
    m = re.search(rb"<svg\b[^>]*>", data)
    if not m or re.search(rb"\sviewBox\s*=", m.group(0)):
        return data

    def size(k):
        v = re.search(rb"\s" + k + rb"""\s*=\s*["']\s*([0-9]*\.?[0-9]+)\s*(?:px)?\s*["']""", m.group(0))
        return v and v.group(1)
    w, h = size(b"width"), size(b"height")
    if not w or not h:
        return data
    return data[:m.start()] + b'<svg viewBox="0 0 ' + w + b" " + h + b'"' + m.group(0)[4:] + data[m.end():]


class _HttpsOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _public(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _public(url):
    u = urllib.parse.urlsplit(url)
    if u.scheme != "https" or not u.hostname or not netguard._addr(u.hostname, u.port or 443):
        raise ValueError("adresse d'icône refusée")


def _fetch_icon(url):
    if os.environ.get("CBR_CATALOG_DIR"):
        data = _get(url, ICON_MAX, 15)[0]
    else:
        _public(url)
        relay = netguard.proxy()["proxy"]["server"]  # chaque connexion y est revérifiée (redirections, DNS)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": relay, "https": relay}), _HttpsOnly())
        with opener.open(urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "image/*"}), timeout=8) as r:
            data = r.read(ICON_MAX + 1)
    if len(data) > ICON_MAX:
        raise ValueError("icône trop lourde")
    kind = _kind(data)
    if not kind:
        raise ValueError("ce n'est pas une image")
    return data, kind


def icon(slug):
    """(octets, type) du logo, gardé sur le PC. « site-… » : connecteur du compte absent du catalogue."""
    if not SLUG.match(slug or ""):
        raise ValueError("icône inconnue")
    d = _dir() / "icons"; d.mkdir(exist_ok=True)
    for ct, e in ICON_EXT.items():
        f = d / f"{slug}.{e}"
        if f.exists():
            data = f.read_bytes()
            return (_fit_svg(data) if e == "svg" else data), ct
    miss = d / f"{slug}.none"
    if miss.exists() and time.time() - miss.stat().st_mtime < ICON_RETRY:
        raise ValueError("icône introuvable")
    if slug.startswith("site-"):
        rows = (common.load_json(_dir() / "account.json", None) or {}).get("rows") or []
        target = next((t for _, t, _s in rows if _site_key(t) == slug), None)
        if not target:
            raise ValueError("icône inconnue")
        urls = _site_icons(target)
    else:
        x = next((i for i in catalog()["items"] if i["slug"] == slug), None)
        if not x:
            raise ValueError("icône inconnue")
        urls = ([x["icon"]] if x["icon"] else []) + _site_icons(x["url"])
    for url in urls[:5]:
        try:
            data, ct = _fetch_icon(url)
        except Exception:
            continue
        (d / f"{slug}.{ICON_EXT[ct]}").write_bytes(data)
        miss.unlink(missing_ok=True)
        return (_fit_svg(data) if ct == "image/svg+xml" else data), ct
    miss.write_bytes(b"")
    raise ValueError("icône introuvable")


# ---------------------------------------------------------------- compte

def _norm(s):
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFD", str(s or "").lower()) if not unicodedata.combining(c))


def tool_prefix(name):
    p = re.sub(r"[^a-zA-Z0-9_-]", "_", name)
    if name.startswith("claude.ai "):
        p = re.sub(r"_+", "_", p).strip("_")
    return "mcp__" + p


def _url_key(u):
    p = urllib.parse.urlsplit(str(u or "").strip())
    return (p.netloc.lower(), p.path.rstrip("/"))


def match(label, url, items):
    """Rapproche un connecteur du compte de sa fiche au catalogue : adresse exacte, sinon même hôte et même nom."""
    key = _url_key(url) if str(url).startswith("http") else None
    name = _norm(re.sub(r"\s*\(\d+\)$", "", label))
    same = [x for x in items if key and x["url"] and _url_key(x["url"]) == key]
    if not same and key:   # même hôte : seulement s'il est seul, ou si les noms se ressemblent (hôtes partagés = mauvais logo)
        host = [x for x in items if x["url"] and _url_key(x["url"])[0] == key[0]]
        words = set(re.findall(r"[a-z0-9]{3,}", name))
        same = [x for x in host if words & set(re.findall(r"[a-z0-9]{3,}", f"{_norm(x['title'])} {x['slug']}"))] or (host if len(host) == 1 else [])
    if not same:
        same = [x for x in items if _norm(x["title"]) == name or x["slug"] == name.replace(" ", "-")]
    if not same:
        first = name.split(" - ")[0].strip()
        same = [x for x in items if _norm(x["title"]) == first or x["slug"] == first.replace(" ", "-")]
    same.sort(key=lambda x: (_norm(x["title"]) != name, -x["pop"]))
    return same[0] if same else None


def parse_list(out):
    rows = []
    for line in out.splitlines():
        m = re.match(r"^(?P<name>\S.*?): (?P<target>.+?)(?: \((?:HTTP|SSE)\))? - (?P<st>[✓✔✗✘!⚠⏸√×‼].*|Connected.*|Failed.*|Needs.*|Pending.*|Not checked.*)$", line.strip())   # √ × : consoles Windows
        if not m:
            continue
        st = m.group("st")
        status = "connected" if "Connected" in st and "Failed" not in st else "auth" if "auth" in st.lower() else "pending" if "Pending" in st or "Not checked" in st else "failed"
        rows.append((m.group("name"), m.group("target"), status))
    return rows


def _refresh_account():
    from core import redact
    from remote.server import extensions
    try:
        rc, out, err = extensions.claude("mcp", "list", timeout=120)
        rows = parse_list(out)
        if rc != 0 and not rows:
            raise RuntimeError((err or out or "claude mcp list a échoué").strip()[:160])
        d = {"fetched": time.time(), "rows": [[n, redact.redact(t)[:200], s] for n, t, s in rows], "error": None}
    except Exception as e:
        d = common.load_json(_dir() / "account.json", None) or {"fetched": 0, "rows": []}
        d["error"] = f"{type(e).__name__}: {str(e)[:160]}"
    common.save_json(_dir() / "account.json", d)
    return d


def _off():
    return set(common.load_json(common.state("connectors-off.json"), []) or [])


def account(fresh=False, background=False):
    """Connecteurs du compte et de Claude Code. background=True : rend la dernière liste et la rafraîchit à côté."""
    d = common.load_json(_dir() / "account.json", None)
    stale = not d or time.time() - d.get("fetched", 0) > ACC_TTL
    if fresh or (stale and not background):
        d = _refresh_account()
    elif stale and not _mem.get("refreshing"):
        _mem["refreshing"] = True

        def work():
            try:
                _refresh_account()
            finally:
                _mem["refreshing"] = False
        threading.Thread(target=work, daemon=True).start()
    d = d or {"fetched": 0, "rows": [], "error": None}
    items = (_mem.get("cat") or common.load_json(_dir() / "connectors.json", None) or {}).get("items") or []
    loading = False
    if not items and d["rows"]:   # les icônes viennent du catalogue : on le lit même si son écran n'a jamais été ouvert
        if not background:
            items = catalog()["items"]
        elif _mem.get("catloading") or time.time() - _mem.get("cattry", 0) > 60:
            loading = True
            if not _mem.get("catloading"):
                _mem.update(catloading=True, cattry=time.time())

                def warm():
                    try:
                        catalog()
                    finally:
                        _mem["catloading"] = False
                threading.Thread(target=warm, daemon=True).start()
    seen = common.load_json(common.state("connector-seen.json"), {}) or {}
    off, out = _off(), []
    for name, target, status in d["rows"]:
        source = "claude.ai" if name.startswith("claude.ai ") else "plugin" if name.startswith("plugin:") else "claude-code"
        label = name[len("claude.ai "):] if source == "claude.ai" else name.split(":")[-1]
        if (seen.get(name) or {}).get("status") == "needs-auth" and status == "connected":
            status = "reauth"
        x = match(label, target, items)
        if x and (x["icon"] or _site_icons(x["url"])):
            logo = _icon_ref(x["slug"])
        else:
            logo = _icon_ref(_site_key(target)) if _site_icons(target) else ""
        out.append({"name": name, "label": label, "source": source, "status": status, "enabled": name not in off,
                    "prefix": tool_prefix(name), "slug": x and x["slug"], "icon": logo,
                    "edge": bool(x and x["edge"]), "line": x["line"] if x else ""})
    return {"connectors": out, "fetched": d.get("fetched", 0), "error": d.get("error"), "refreshing": bool(_mem.get("refreshing")) or loading, "manage": MANAGE}


def toggle(name, on):
    acc = account(background=True)
    if not any(a["name"] == name for a in acc["connectors"]):
        raise ValueError("connecteur inconnu")
    off = _off()
    off.discard(name) if on else off.add(name)
    common.save_json(common.state("connectors-off.json"), sorted(off))
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "connecteur-" + ("actif" if on else "coupé"), "target": name,
                                                        "undo": "Extensions › Connecteurs : basculer l'interrupteur"})
    return account(background=True)


def disallowed_args():
    off = _off()
    return ["--disallowedTools", ",".join(sorted(tool_prefix(n) for n in off))] if off else []


def note_init(servers):
    """États vus au démarrage d'un tour (un connecteur peut demander une reconnexion alors que la liste le dit connecté)."""
    try:
        seen = common.load_json(common.state("connector-seen.json"), {}) or {}
        changed = False
        for s in servers or []:
            n, st = s.get("name"), s.get("status")
            if not n or n == "cbremote" or st == "pending":
                continue
            if (seen.get(n) or {}).get("status") != st:
                seen[n] = {"status": st, "ts": common.iso()}; changed = True
        if changed:
            common.save_json(common.state("connector-seen.json"), seen)
    except Exception as e:
        logs.exc("connecteurs", e)
