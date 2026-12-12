"""Pages publiques (2.33) : mettre en ligne, chez un hébergeur gratuit, une page ou un petit site fait par Claude.

Deux hébergeurs :
- github   : GitHub Pages, dans un dépôt à part du compte déjà connecté sur ce PC (outil « gh », aucun jeton lu ici). Durable.
             Chaque publication remplace l'historique du dépôt : une page retirée n'y reste pas.
- brewpage : brewpage.app, sans compte. Adresse non listée, modifiable et retirable, 30 jours au plus.

Rien ne part sans l'accord de Monsieur (réglage), ni sans un contrôle : une clé ou un mot de passe trouvé dans un fichier arrête tout,
une donnée personnelle (adresse, téléphone, dossier du PC) est signalée avant l'accord."""
import base64, html, json, os, pathlib, re, secrets, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request
from core import common, redact, vault
from remote.server import artifacts, logs, share

ID = re.compile(r"^p[0-9a-f]{12}$")
MODES = ("ask", "auto", "off")
HOSTS = ("github", "brewpage")
NAMES = {"github": "GitHub Pages", "brewpage": "BrewPage"}
MARK = ".claudybot-pages"
DAYS = 30                                        # BrewPage sans compte : 30 jours au plus
LIMITS = {"github": (300, 20 * 2**20, 100 * 2**20), "brewpage": (200, 5 * 2**20, 20 * 2**20)}   # fichiers, taille d'un fichier, total
SKIP = {"node_modules", "__pycache__", "venv", ".venv"}
TEXT = {".html", ".htm", ".md", ".css", ".js", ".mjs", ".json", ".csv", ".txt", ".svg"}
SURE = redact.SECRET_KINDS - {"assigned_secret", "card", "iban"}      # formes sans ambiguïté : jamais publiées
KINDS = {"private_key": "une clé privée", "anthropic_key": "une clé Anthropic", "openai_key": "une clé OpenAI", "stripe_key": "une clé Stripe", "github_token": "un jeton GitHub",
         "slack_token": "un jeton Slack", "aws_key": "une clé AWS", "google_key": "une clé Google", "discord_token": "un jeton Discord", "jwt": "un jeton de session",
         "assigned_secret": "ce qui ressemble à un mot de passe ou à une clé", "iban": "un IBAN", "card": "ce qui ressemble à un numéro de carte", "email": "une adresse e-mail",
         "phone_fr": "un numéro de téléphone", "phone_e164": "un numéro de téléphone", "street_address": "une adresse postale", "stripe_acct": "un compte Stripe",
         "dossier": "un dossier personnel de ce PC", "reseau": "une adresse de votre réseau privé"}
MINE = [("dossier", re.compile(r"(?i)[a-z]:[\\/]+users[\\/]+(?!public\b|default\b|nom\b|name\b|user\b|you\b)[\w.\- ]{2,40}[\\/]|/home/[\w.-]{2,40}/")),
        ("reseau", re.compile(r"(?i)\b[\w-]+\.[\w-]+\.ts\.net\b|\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b|\b192\.168\.\d{1,3}\.\d{1,3}\b"))]
_lock = threading.RLock()
_busy = threading.Lock()                         # une mise en ligne à la fois


class PublishError(RuntimeError):
    """Échec dont le message est destiné à Monsieur."""


def _file():
    return common.state("pages-publiques.json")


def _load():
    d = common.load_json(_file(), None) or {}
    return {"mode": d.get("mode") if d.get("mode") in MODES else "ask", "host": d.get("host") if d.get("host") in HOSTS else "", "pages": d.get("pages") or {}}


def _keep(d):
    common.save_json(_file(), d)


def _log(action, p, by):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "page-publique-" + action, "target": p["id"], "title": p["title"], "host": p["host"], "url": p.get("url"),
                                                         "by": by, "undo": "Pages publiées : retirer" if action != "retiree" else "publier de nouveau"})


# ------------------------------------------------------------------ ce qui part
def _html(data, title):
    """Une page a toujours un titre (onglet, partage)."""
    s = data.decode("utf-8", "replace")
    if not re.search(r"<title[\s>]", s[:20000], re.I):
        t = f"<title>{html.escape(title)}</title>"
        s, n = re.subn(r"(<head[^>]*>)", lambda m: m.group(1) + t, s, count=1, flags=re.I)
        if not n:
            s = re.sub(r"(<html[^>]*>)", lambda m: m.group(1) + "<head>" + t + "</head>", s, count=1, flags=re.I) if re.search(r"<html[\s>]", s, re.I) else t + s
    return s.encode("utf-8")


def _bundle_artifact(aid):
    a = artifacts.one(aid) if artifacts._index()["items"].get(aid) else None
    data, ctype = artifacts.serve(aid, "")
    if "html" not in ctype:
        raise PublishError("Cet artefact n'est pas une page.")
    if not a:                                    # aperçu gardé (2.20)
        from remote.server import pages
        title = pages.get(aid)["title"]
        return title, {"index.html": _html(data, title)}, []
    root, entry, files = artifacts._dir(aid) / "files", artifacts._index()["items"][aid]["entry"], {}
    for f in root.rglob("*"):
        if f.is_file():
            files[f.relative_to(root).as_posix()] = f.read_bytes()
    page = _html(data, a["title"])
    if "/" in entry:
        files[entry] = page
        files.setdefault("index.html", f'<!doctype html><meta charset="utf-8"><title>{html.escape(a["title"])}</title><meta http-equiv="refresh" content="0;url={html.escape(urllib.parse.quote(entry))}">'.encode())
    else:
        if entry.lower().endswith((".html", ".htm")) and entry != "index.html":
            files[entry] = page
        files["index.html"] = page
    return a["title"], files, []


def _bundle_path(path, cwd):
    """Un fichier ou un dossier du projet en cours (site déjà construit)."""
    if not cwd:
        raise PublishError("Aucun dossier de travail : donnez un artefact.")
    root = pathlib.Path(cwd).resolve()
    x = pathlib.Path(str(path))
    x = (x if x.is_absolute() else root / x).resolve()
    if root not in [x, *x.parents] or not x.exists():
        raise PublishError(f"Fichier ou dossier hors du projet, ou absent : {path}")
    if x.is_file():
        if x.suffix.lower() in (".md", ".svg"):
            raise PublishError("Pour un document Markdown ou un dessin : faites-en d'abord un artefact, puis publiez-le.")
        if x.suffix.lower() not in (".html", ".htm"):
            raise PublishError("Donnez une page HTML, ou un dossier qui contient index.html.")
        return x.stem, {"index.html": _html(x.read_bytes(), x.stem)}, []
    if not (x / "index.html").is_file():
        raise PublishError("Ce dossier n'a pas de page index.html à sa racine (construisez d'abord le site).")
    files, skipped = {}, []
    for f in sorted(x.rglob("*")):
        rel = f.relative_to(x)
        if not f.is_file() or any(q in SKIP or q.startswith(".") for q in rel.parts):
            continue
        name = artifacts._safe_name(rel.as_posix())
        if not name or root not in f.resolve().parents:   # type inconnu, nom de fichier de secrets, ou lien vers l'extérieur du projet
            skipped.append(rel.as_posix())
            continue
        files[name] = f.read_bytes()
        if len(files) > LIMITS["github"][0]:
            raise PublishError(f"Trop de fichiers : {LIMITS['github'][0]} au plus.")
    files["index.html"] = _html(files["index.html"], x.name)
    return x.name, files, skipped


def _check(files):
    """(interdits, douteux, signalés) : [{file, what}], sans jamais montrer la valeur trouvée."""
    no, doubt, warn, seen = [], [], [], set()
    for name, data in files.items():
        if os.path.splitext(name)[1].lower() not in TEXT:
            continue
        s = data.decode("utf-8", "replace")
        for kind in {k for k, _, _ in redact.find(s)} | {k for k, rx in MINE if rx.search(s)}:
            if (name, KINDS.get(kind, kind)) in seen:
                continue
            seen.add((name, KINDS.get(kind, kind)))
            (no if kind in SURE else doubt if kind in redact.SECRET_KINDS else warn).append({"file": name, "what": KINDS.get(kind, kind)})
    return no, doubt, warn


def _fits(files, host):
    n, one, total = LIMITS[host]
    big = [k for k, v in files.items() if len(v) > one]
    if len(files) > n:
        return f"trop de fichiers ({len(files)}, {n} au plus)"
    if big:
        return f"fichier trop lourd : {big[0]} ({one // 2**20} Mo au plus)"
    if sum(map(len, files.values())) > total:
        return f"trop lourd ({total // 2**20} Mo au plus)"
    return None


def _bundle(src, cwd=None):
    if src.get("artifact"):
        aid = str(src["artifact"])
        if not artifacts.ID.match(aid):
            raise PublishError("Artefact inconnu.")
        try:
            return _bundle_artifact(aid)
        except KeyError:
            raise PublishError("Artefact inconnu, ou sans copie sur ce PC.")
    if src.get("path"):
        return _bundle_path(src["path"], cwd or src.get("cwd"))
    raise PublishError("Donnez un artefact, ou un fichier du projet.")


def check(src, cwd=None):
    """Ce que Monsieur voit avant de dire oui."""
    title, files, skipped = _bundle(src, cwd)
    no, doubt, warn = _check(files)
    old = next((p for p in _load()["pages"].values() if p.get("state") == "on" and p["src"] == _src(src, cwd)), None)
    return {"title": title, "files": len(files), "bytes": sum(map(len, files.values())), "blocked": no, "doubt": doubt, "warn": warn, "skipped": skipped,
            "mode": _load()["mode"], "pref": _load()["host"],
            "hosts": [{**h, "why": h.get("why") or _fits(files, h["id"])} for h in hosts()], "current": _public(old) if old else None}


# ------------------------------------------------------------------ hébergeurs
def _gh(path, method="GET", body=None, missing_ok=False):
    gh = share.gh_path()
    if not gh:
        raise PublishError("L'outil GitHub n'est pas installé sur ce PC.")
    args = [*([sys.executable, gh] if gh.endswith(".py") else [gh]), "api", "-X", method, path, *(["--input", "-"] if body is not None else [])]
    try:
        r = subprocess.run(args, input=json.dumps(body) if body is not None else None, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
                           creationflags=share.FLAGS, env={**os.environ, "GH_PROMPT_DISABLED": "1"})
    except (OSError, subprocess.TimeoutExpired):
        raise PublishError("GitHub ne répond pas. Réessayez.")
    if r.returncode:
        err = (r.stderr or "") + (r.stdout or "")
        if missing_ok and "404" in err:
            return None
        logs.log("warn", f"pages publiques, GitHub {method} {path.split('/')[-1]} : {redact.redact(err)[:200]}")
        raise PublishError("Connectez GitHub sur ce PC (écran Comptes)." if "auth login" in err or "HTTP 401" in err else "GitHub a refusé la publication. Réessayez dans une minute.")
    try:
        return json.loads(r.stdout) if (r.stdout or "").strip() else {}
    except ValueError:
        raise PublishError("Réponse de GitHub illisible.")


def _repo(create=True):
    """(compte/dépôt, adresse de base) du dépôt des pages, créé au besoin. Un dépôt du même nom que ClaudyBot n'a pas créé n'est jamais touché."""
    name = (common.config().get("remote", {}) or {}).get("pages_repo") or "claudybot-pages"
    user = _gh("user").get("login")
    repo = f"{user}/{name}"
    if not _gh(f"repos/{repo}", missing_ok=True):
        if not create:
            return repo, None
        _gh("user/repos", "POST", {"name": name, "description": "Web pages published with ClaudyBot", "private": False, "has_issues": False, "has_wiki": False, "has_projects": False, "auto_init": True})
        for _ in range(20):                      # le premier commit arrive un instant après
            if _gh(f"repos/{repo}/git/ref/heads/main", missing_ok=True):
                break
            time.sleep(0.5)
        _commit(repo, {MARK: b"Pages published with ClaudyBot. Files here are managed by the app.\n", ".nojekyll": b"", "README.md": b"# Pages\n\nWeb pages published with [ClaudyBot](https://github.com/Wantre/claudybot).\n",
                       "index.html": b'<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Pages</title>'}, [])
    elif not _gh(f"repos/{repo}/contents/{MARK}", missing_ok=True):
        raise PublishError(f"Un dépôt « {name} » existe déjà sur votre compte et ne vient pas de ClaudyBot : je n'y touche pas.")
    site = _gh(f"repos/{repo}/pages", missing_ok=True)
    if not site and create:
        site = _gh(f"repos/{repo}/pages", "POST", {"source": {"branch": "main", "path": "/"}})
    base = (site or {}).get("html_url") or f"https://{str(user).lower()}.github.io/{name}/"
    return repo, base.rstrip("/") + "/"


def _commit(repo, files, gone, folder=""):
    """Un seul commit, sans parent : le dépôt ne garde pas l'historique des pages retirées."""
    for _ in range(4):                           # l'autre PC a publié entre-temps : on repart de son état, sans l'écraser
        if _commit_once(repo, files, gone, folder):
            return
    raise PublishError("Une autre page est en cours de publication. Réessayez dans une minute.")


def _commit_once(repo, files, gone, folder):
    head = _gh(f"repos/{repo}/git/ref/heads/main")["object"]["sha"]
    tree = _gh(f"repos/{repo}/git/commits/{head}")["tree"]["sha"]
    items = []
    for name, data in files.items():
        b = _gh(f"repos/{repo}/git/blobs", "POST", {"content": base64.b64encode(data).decode(), "encoding": "base64"})
        items.append({"path": folder + name, "mode": "100644", "type": "blob", "sha": b["sha"]})
    items += [{"path": folder + n, "mode": "100644", "type": "blob", "sha": None} for n in gone]
    new = _gh(f"repos/{repo}/git/trees", "POST", {"base_tree": tree, "tree": items})["sha"]
    c = _gh(f"repos/{repo}/git/commits", "POST", {"message": "Pages", "tree": new, "parents": []})["sha"]
    if _gh(f"repos/{repo}/git/ref/heads/main")["object"]["sha"] != head:
        return False
    _gh(f"repos/{repo}/git/refs/heads/main", "PATCH", {"sha": c, "force": True})
    return True


def _brew(method, path, files=None, token=None):
    """brewpage.app : envoi en plusieurs parties (files + paths), réponse JSON. Le jeton de propriétaire reste dans le coffre de Windows."""
    base = os.environ.get("CBR_BREWPAGE") or "https://brewpage.app"
    hd, data = {"User-Agent": "ClaudyBot/2.33", "Accept": "application/json"}, None
    if token:
        hd["X-Owner-Token"] = token
    if files is not None:
        edge = "----claudybot" + secrets.token_hex(12)
        out = []
        for name, content in files.items():
            out.append(f'--{edge}\r\nContent-Disposition: form-data; name="files"; filename="{urllib.parse.quote(name.split("/")[-1])}"\r\n'
                       f'Content-Type: {artifacts.MIME.get(os.path.splitext(name)[1].lower(), "application/octet-stream") if not name.endswith(".md") else "text/markdown"}\r\n\r\n'.encode() + content + b"\r\n")
            out.append(f'--{edge}\r\nContent-Disposition: form-data; name="paths"\r\n\r\n{name}\r\n'.encode())
        data = b"".join(out) + f"--{edge}--\r\n".encode()
        hd["Content-Type"] = f"multipart/form-data; boundary={edge}"
    try:
        with urllib.request.urlopen(urllib.request.Request(base + path, data=data, method=method, headers=hd), timeout=120) as r:
            raw = r.read()
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as e:
        if method == "DELETE" and e.code in (404, 410):
            return {}                            # déjà partie (expirée)
        why = ""
        try:
            why = str(json.loads(e.read()).get("message") or "")[:200]
        except Exception:
            pass
        logs.log("warn", f"pages publiques, BrewPage {method} : {e.code} {redact.redact(why)}")
        raise PublishError("BrewPage demande d'attendre un peu : réessayez dans quelques minutes." if e.code in (429, 503) else "Cette page a expiré chez BrewPage : publiez-la de nouveau." if e.code in (404, 410) else f"BrewPage a refusé la page ({e.code}).")
    except (OSError, ValueError):
        raise PublishError("BrewPage ne répond pas. Réessayez.")


_gh_seen = {"t": 0, "v": None}


def hosts():
    """Les deux hébergeurs, avec ce qu'il faut savoir avant de choisir."""
    if time.time() - _gh_seen["t"] > 60:
        why, user = None, None
        try:
            user = _gh("user").get("login")
        except PublishError as e:
            why = str(e)
        _gh_seen.update(t=time.time(), v=(user, why))
    user, why = _gh_seen["v"]
    return [{"id": "github", "name": NAMES["github"], "account": user, "why": why, "days": None}, {"id": "brewpage", "name": NAMES["brewpage"], "account": None, "why": None, "days": DAYS}]


# ------------------------------------------------------------------ publier, mettre à jour, retirer
def _src(src, cwd=None):
    if src.get("artifact"):
        return {"artifact": src["artifact"]}
    x = pathlib.Path(str(src["path"]))
    c = cwd or src.get("cwd")
    return {"path": str(x if x.is_absolute() or not c else pathlib.Path(c) / x), "cwd": str(c or "")}


def _guard(files, host, confirm):
    no, doubt, _ = _check(files)
    if no:
        raise PublishError(f"Publication arrêtée : {no[0]['file']} contient {no[0]['what']}. Retirez-la d'abord.")
    if doubt and not confirm:
        raise PublishError(f"À vérifier avant de publier : {doubt[0]['file']} contient {doubt[0]['what']}.")
    why = _fits(files, host)
    if why:
        raise PublishError(f"{NAMES[host]} : {why}.")


def publish(src, host=None, cwd=None, title=None, confirm=False, by="Monsieur", session=None):
    """Met en ligne ; la même source déjà en ligne au même endroit est mise à jour, à la même adresse."""
    with _busy:
        return _publish(src, host, cwd, title, confirm, by, session)


def _publish(src, host, cwd, title, confirm, by, session):
    d = _load()
    if d["mode"] == "off":
        raise PublishError("La publication de pages est coupée (écran Pages publiées).")
    name, files, _ = _bundle(src, cwd)
    host = host if host in HOSTS else d["host"] or ("github" if not hosts()[0]["why"] else "brewpage")
    s = _src(src, cwd)
    old = next((p for p in d["pages"].values() if p["src"] == s and p["host"] == host and (p["state"] == "on" and not _expired(p) or p["state"] == "off" and p.get("folder"))), None)   # retirée de GitHub : elle revient à la même adresse
    title = " ".join(str(title or "").split())[:120] or (old or {}).get("title") or name
    _guard(files, host, confirm)
    p = old or {"id": "p" + secrets.token_hex(6), "host": host, "src": s, "created": common.iso(), "versions": 0}
    _put(p, files, title)
    p.update(title=title, updated=common.iso(), versions=p["versions"] + 1, state="on", names=sorted(files), bytes=sum(map(len, files.values())), withdrawn=None, by=by, session=session or p.get("session"))
    with _lock:
        d = _load()
        d["pages"][p["id"]] = p
        _keep(d)
    _log("mise-a-jour" if old else "publiee", p, by)
    if host == "github":
        threading.Thread(target=_wait_online, args=(p["id"],), daemon=True).start()
    return _public(p)


def _put(p, files, title):
    if p["host"] == "github":
        repo, base = _repo()
        if not p.get("folder"):
            slug = re.sub(r"[^a-z0-9]+", "-", _ascii(title).lower()).strip("-")[:40].strip("-") or "page"
            p["folder"] = f"{slug}-{secrets.token_hex(3)}/"
        _commit(repo, files, [n for n in p.get("names") or [] if n not in files], p["folder"])
        p.update(repo=repo, url=base + p["folder"], online=False)
        return
    vid = "PUBLIC_PAGE_" + p["id"].upper()
    if p.get("ref"):
        _brew("PUT", f"/api/sites/{p['ref']}?entry=index.html", files, vault.get(vid))
        return
    r = _brew("POST", f"/api/sites?ttl={DAYS}&entry=index.html", files)
    if not (r.get("link") and r.get("ownerToken") and r.get("id")) or not re.match(r"https?://", str(r["link"])):
        raise PublishError("Réponse de BrewPage incomplète : rien n'est gardé ici, la page expirera d'elle-même.")
    vault.set_secret(vid, r["ownerToken"])
    p.update(ref=f"{urllib.parse.quote(str(r.get('namespace') or 'private'))}/{urllib.parse.quote(str(r['id']))}", url=r["link"], expires=str(r.get("expiresAt") or "") or None, online=True)


def _ascii(s):
    import unicodedata
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()


def _wait_online(i, tries=40):
    """GitHub met quelques dizaines de secondes à servir une nouvelle page : on regarde jusqu'à ce qu'elle réponde."""
    for _ in range(tries):
        p = _load()["pages"].get(i)
        if not p or p["state"] != "on":
            return
        try:
            with urllib.request.urlopen(urllib.request.Request(p["url"], headers={"User-Agent": "ClaudyBot/2.33"}), timeout=15) as r:
                if r.status == 200:
                    with _lock:
                        d = _load()
                        if i in d["pages"]:
                            d["pages"][i]["online"] = True
                            _keep(d)
                    return
        except Exception:
            pass
        time.sleep(float(os.environ.get("CBR_PAGES_WAIT") or 6))


def _get(i):
    p = _load()["pages"].get(str(i or ""))
    if not p:
        raise PublishError("Page inconnue.")
    return p


def update(i, confirm=False, by="Monsieur"):
    p = _get(i)
    if p["state"] != "on":
        raise PublishError("Cette page a été retirée : publiez-la de nouveau.")
    return publish(p["src"], p["host"], title=p["title"], confirm=confirm, by=by)


def withdraw(i, by="Monsieur"):
    with _busy:
        return _withdraw(i, by)


def _withdraw(i, by):
    p = _get(i)
    if p["state"] != "on":
        return _public(p)
    if p["host"] == "github":
        _commit(p["repo"], {}, p["names"], p["folder"])
    elif not _expired(p):
        vid = "PUBLIC_PAGE_" + p["id"].upper()
        _brew("DELETE", f"/api/sites/{p['ref']}", token=vault.get(vid))
    if p["host"] == "brewpage":
        try:
            vault.delete("PUBLIC_PAGE_" + p["id"].upper())
        except Exception as e:
            logs.exc("pages publiques, coffre", e)
    with _lock:
        d = _load()
        d["pages"][i].update(state="off", withdrawn=common.iso(), online=False, names=[])
        _keep(d)
        p = d["pages"][i]
    _log("retiree", p, by)
    return _public(p)


def forget(i):
    """Sort de la liste une page déjà retirée ou expirée."""
    with _lock:
        d = _load()
        p = d["pages"].get(i)
        if p and (p["state"] != "on" or _expired(p)):
            d["pages"].pop(i)
            _keep(d)
    return {"ok": True}


def settings(b):
    with _lock:
        d = _load()
        if b.get("mode") in MODES:
            d["mode"] = b["mode"]
        if b.get("host") in (*HOSTS, ""):
            d["host"] = b["host"]
        _keep(d)
    return {"mode": d["mode"], "host": d["host"]}


def _expired(p):
    from remote.server import carnet
    t = carnet._epoch(p.get("expires"))
    return bool(t) and t < time.time()


def _public(p):
    out = {k: p.get(k) for k in ("id", "title", "host", "url", "created", "updated", "versions", "bytes", "expires", "online", "by", "session", "withdrawn") if p.get(k) is not None}
    out.update(hostName=NAMES[p["host"]], files=len(p.get("names") or []), state="expired" if p["state"] == "on" and _expired(p) else p["state"], artifact=p["src"].get("artifact"),
               path=pathlib.PureWindowsPath(p["src"]["path"]).name if p["src"].get("path") else None)
    return out


def listing():
    d = _load()
    return {"mode": d["mode"], "host": d["host"], "pages": sorted((_public(p) for p in d["pages"].values()), key=lambda p: p["updated"], reverse=True)}


# ------------------------------------------------------------------ outil de Claude
def for_claude(body, parent, wait_user, late_text="Pas de réponse de Monsieur : rien n'est publié."):
    """Outil page_publish. Publier, mettre à jour et retirer passent par la même carte d'accord que les autres actions sensibles."""
    op, who = body.get("op") or "publish", parent.meta.get("agent") or "Claude"
    d = _load()
    if op == "list":
        return {"pages": [p for p in listing()["pages"] if p["state"] == "on"], "mode": d["mode"]}
    if d["mode"] == "off":
        return {"error": "Monsieur a coupé la publication de pages publiques (écran Pages publiées). Publie un artefact privé à la place."}
    try:
        if op == "withdraw":
            return {"ok": True, "page": withdraw(body.get("id"), by=who)}   # retirer ne montre rien de plus au monde : fait tout de suite
        cwd, src = parent.meta.get("cwd"), {k: body[k] for k in ("artifact", "path") if body.get(k)}
        if op == "update":
            old = _get(body.get("id"))
            if old["state"] != "on":
                return {"error": "Cette page a été retirée : publie-la de nouveau (op publish)."}
            src, cwd, body = old["src"], None, {**body, "host": old["host"]}
        c = check(src, cwd)
        if c["blocked"]:
            return {"error": f"Publication impossible : {c['blocked'][0]['file']} contient {c['blocked'][0]['what']}. Retire-la du fichier, puis réessaie."}
        ok = [h for h in c["hosts"] if not h["why"]]
        if not ok:
            return {"error": "Aucun hébergeur disponible : " + " ; ".join(f"{h['name']} : {h['why']}" for h in c["hosts"])}
        want = body.get("host") if body.get("host") in [h["id"] for h in ok] else d["host"] if d["host"] in [h["id"] for h in ok] else ok[0]["id"]
        title = " ".join(str(body.get("title") or "").split())[:120] or c["title"]
        if d["mode"] != "auto" or c["doubt"] or c["warn"]:
            ok.sort(key=lambda h: h["id"] != want)
            label = {"github": "Publier sur GitHub Pages", "brewpage": f"Publier sans compte ({DAYS} jours)"}
            opts = [label[h["id"]] for h in (ok[:1] if op == "update" else ok)]
            left = f" {len(c['skipped'])} fichier{'s' if len(c['skipped']) > 1 else ''} ne partir{'ont' if len(c['skipped']) > 1 else 'a'} pas : {', '.join(c['skipped'][:3])}." if c["skipped"] else ""
            found = c["doubt"] + c["warn"]
            size = max(1, c["bytes"] / 1024)
            detail = (f"« {title} », {c['files']} fichier{'s' if c['files'] > 1 else ''}, {size:.0f} Ko. Toute personne qui a l'adresse pourra la voir." + left +
                      (f" L'adresse GitHub montre votre compte ({c['hosts'][0]['account']})." if any(h["id"] == "github" for h in ok) else ""))
            e = wait_user(parent, "ask", {"question": f"{who} veut {'mettre à jour une page publique' if op == 'update' or c['current'] else 'rendre une page publique'}", "detail": detail,
                                          "red": ("La page contient " + ", ".join(f"{x['what']} ({x['file']})" for x in found[:4])) if found else None, "plain": True, "options": [*opts, "Refuser"], "multi": False, "custom": False})
            ans = e["answer"] if e["decision"] == "answered" else None
            ans = ans if isinstance(ans, str) else (ans or [""])[0]
            if ans not in opts:
                return {"error": "Monsieur a refusé : rien n'est publié." if ans else late_text}
            want = next(k for k, v in label.items() if v == ans)
        p = publish(src, want, cwd, title, confirm=True, by=who, session=parent.session_id)
        return {"ok": True, "page": p, **({"non_envoyes": c["skipped"][:20]} if c["skipped"] else {}), "note": "Donne l'adresse à Monsieur telle quelle." + (" GitHub met jusqu'à deux minutes à l'afficher la première fois." if p["host"] == "github" else f" Elle expire dans {DAYS} jours.")}
    except PublishError as e:
        return {"error": str(e)}
