"""Client MCP minimal de ClaudyBot : tester un connecteur pour de vrai depuis le téléphone (lister ses outils, en appeler un)
et connecter un MCP HTTP par OAuth (découverte, enregistrement dynamique, PKCE) sans passer par le navigateur du PC.
Les jetons vont au coffre Windows (DPAPI / Gestionnaire d'identification) ; la config de claude n'en garde qu'une référence
${CBR_MCP_...} fournie au lancement d'un tour (extensions.secret_env)."""
import base64, hashlib, json, os, pathlib, queue, re, secrets, subprocess, threading, time, urllib.parse, urllib.request
from core import common, redact

NOWIN = 0x08000000 if os.name == "nt" else 0
UA = "ClaudyBot-MCP/1.0"
PROTO = "2025-06-18"

# ------------------------------------------------------------------ configuration réelle (non masquée), secrets résolus
def raw_spec(name, cwd=None):
    home = pathlib.Path.home()
    cj = common.load_json(home / ".claude.json", {}) or {}
    found = None
    if cwd:
        pj = common.load_json(pathlib.Path(cwd) / ".mcp.json", {}) or {}
        found = (pj.get("mcpServers") or {}).get(name) or ((cj.get("projects") or {}).get(cwd, {}).get("mcpServers") or {}).get(name)
    found = found or (cj.get("mcpServers") or {}).get(name)
    if not found:
        raise KeyError("connecteur introuvable dans la configuration de Claude Code")
    from remote.server import extensions
    env = extensions.secret_env()
    sub = lambda v: re.sub(r"\$\{(CBR_MCP_[A-Z0-9_]+)\}", lambda m: env.get(m.group(1), ""), v) if isinstance(v, str) else v
    s = json.loads(json.dumps(found))
    for g in ("env", "headers"):
        if isinstance(s.get(g), dict):
            s[g] = {k: sub(v) for k, v in s[g].items()}
    if s.get("url"): s["url"] = sub(s["url"])
    return s

# ------------------------------------------------------------------ transports
class Http:
    def __init__(self, url, headers=None, timeout=30):
        self.url, self.h, self.timeout, self.sid, self.n = url, dict(headers or {}), timeout, None, 0
    def rpc(self, method, params=None, notify=False):
        body = {"jsonrpc": "2.0", "method": method, **({"params": params} if params is not None else {})}
        if not notify:
            self.n += 1; body["id"] = self.n
        hd = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "User-Agent": UA, "MCP-Protocol-Version": PROTO, **self.h}
        if self.sid: hd["Mcp-Session-Id"] = self.sid
        rq = urllib.request.Request(self.url, data=json.dumps(body).encode(), headers=hd, method="POST")
        try:
            with urllib.request.urlopen(rq, timeout=self.timeout) as r:
                self.sid = r.headers.get("Mcp-Session-Id") or self.sid
                if notify:
                    return None
                raw = r.read(4_000_000).decode("utf-8", "replace"); ct = r.headers.get("Content-Type", "")
        except urllib.error.HTTPError as e:
            if e.code == 401:
                raise PermissionError("authentification requise : connectez ce MCP (OAuth) ou ajoutez son jeton")
            raise RuntimeError(f"HTTP {e.code} : {e.read(300).decode('utf-8', 'replace')}")
        msgs = [json.loads(l[5:].strip()) for l in raw.splitlines() if l.startswith("data:") and l[5:].strip()] if "event-stream" in ct else [json.loads(raw)]
        for m in msgs:
            if isinstance(m, dict) and m.get("id") == body["id"]:
                if "error" in m:
                    raise RuntimeError(m["error"].get("message") or "erreur MCP")
                return m.get("result")
        raise RuntimeError("réponse MCP vide")
    def close(self):
        pass

class Stdio:
    def __init__(self, command, args=None, env=None, cwd=None, timeout=30):
        self.timeout, self.n, self.q = timeout, 0, queue.Queue()
        self.p = subprocess.Popen([command, *(args or [])], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                  env=dict(os.environ, **(env or {})), cwd=cwd or str(common.root()), creationflags=NOWIN, shell=False)
        threading.Thread(target=self._pump, daemon=True).start()
    def _pump(self):
        for line in self.p.stdout:
            try:
                self.q.put(json.loads(line.decode("utf-8", "replace")))
            except ValueError:
                pass
        self.q.put(None)
    def rpc(self, method, params=None, notify=False):
        body = {"jsonrpc": "2.0", "method": method, **({"params": params} if params is not None else {})}
        if not notify:
            self.n += 1; body["id"] = self.n
        self.p.stdin.write((json.dumps(body) + "\n").encode()); self.p.stdin.flush()
        if notify:
            return None
        end = time.time() + self.timeout
        while time.time() < end:
            try:
                m = self.q.get(timeout=max(0.1, end - time.time()))
            except queue.Empty:
                break
            if m is None:
                raise RuntimeError("le serveur MCP s'est arrêté")
            if m.get("id") == body["id"]:
                if "error" in m:
                    raise RuntimeError(m["error"].get("message") or "erreur MCP")
                return m.get("result")
        raise TimeoutError("pas de réponse du serveur MCP")
    def close(self):
        try:
            self.p.stdin.close(); self.p.terminate(); self.p.wait(5)
        except Exception:
            try: self.p.kill()
            except Exception: pass

def _open(name, cwd=None, timeout=30):
    s = raw_spec(name, cwd)
    if s.get("url"):
        c = Http(s["url"], s.get("headers"), timeout)
    else:
        if not s.get("command"):
            raise ValueError("connecteur sans commande ni URL")
        cmd = s["command"]
        if os.name == "nt" and not re.search(r"\.(exe|com)$", cmd, re.I):
            import shutil
            cmd = shutil.which(cmd) or cmd
        c = Stdio(cmd, s.get("args"), s.get("env"), cwd, timeout)
    init = c.rpc("initialize", {"protocolVersion": PROTO, "capabilities": {}, "clientInfo": {"name": "ClaudyBot", "version": "2.16"}})
    c.rpc("notifications/initialized", notify=True)
    return c, init or {}

def tools(name, cwd=None):
    c, init = _open(name, cwd)
    try:
        r = c.rpc("tools/list", {}) or {}
        out = [{"name": t.get("name"), "title": t.get("title") or (t.get("annotations") or {}).get("title"), "description": (t.get("description") or "")[:600],
                "schema": t.get("inputSchema") or {}, "read_only": bool((t.get("annotations") or {}).get("readOnlyHint")),
                "destructive": bool((t.get("annotations") or {}).get("destructiveHint"))} for t in r.get("tools", [])]
        si = init.get("serverInfo") or {}
        return {"ok": True, "server": {"name": si.get("name"), "version": si.get("version")}, "tools": out}
    finally:
        c.close()

def call(name, tool, arguments=None, cwd=None):
    if not re.match(r"^[\w.:/-]{1,128}$", tool or ""):
        raise ValueError("nom d'outil invalide")
    c, _ = _open(name, cwd, timeout=60)
    try:
        t0 = time.time(); r = c.rpc("tools/call", {"name": tool, "arguments": arguments or {}}) or {}
        parts = []
        for x in r.get("content", []):
            if x.get("type") == "text": parts.append({"type": "text", "text": redact.redact(x.get("text") or "")[:20000]})
            elif x.get("type") == "image": parts.append({"type": "image", "mime": x.get("mimeType"), "size": len(x.get("data") or "")})
            else: parts.append({"type": x.get("type"), "text": redact.redact(json.dumps(x, ensure_ascii=False))[:2000]})
        common.append_jsonl(common.state("mcp-calls.jsonl"), {"ts": common.iso(), "server": name, "tool": tool, "ok": not r.get("isError"), "ms": int((time.time() - t0) * 1000)})
        return {"ok": not r.get("isError"), "content": parts, "ms": int((time.time() - t0) * 1000)}
    finally:
        c.close()

# ------------------------------------------------------------------ OAuth (MCP HTTP) depuis le téléphone
PENDING = {}
def _get_json(url, timeout=15):
    rq = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": UA})
    with urllib.request.urlopen(rq, timeout=timeout) as r:
        return json.loads(r.read(1_000_000))

def _post(url, data, form=True, timeout=20):
    body = urllib.parse.urlencode(data).encode() if form else json.dumps(data).encode()
    rq = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": "application/x-www-form-urlencoded" if form else "application/json", "Accept": "application/json", "User-Agent": UA})
    try:
        with urllib.request.urlopen(rq, timeout=timeout) as r:
            return json.loads(r.read(1_000_000))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"serveur d'autorisation : HTTP {e.code} {e.read(300).decode('utf-8', 'replace')}")

def discover(url):
    """Métadonnées du serveur d'autorisation d'un MCP HTTP (RFC 9728 puis RFC 8414)."""
    u = urllib.parse.urlparse(url); origin = f"{u.scheme}://{u.netloc}"
    meta_url = None
    try:   # 401 + WWW-Authenticate: Bearer resource_metadata="…"
        urllib.request.urlopen(urllib.request.Request(url, data=b'{"jsonrpc":"2.0","id":1,"method":"ping"}', method="POST",
                               headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "User-Agent": UA}), timeout=15).close()
    except urllib.error.HTTPError as e:
        m = re.search(r'resource_metadata="([^"]+)"', e.headers.get("WWW-Authenticate", "") or "")
        meta_url = m.group(1) if m else None
    except Exception:
        pass
    as_url = None
    for cand in [meta_url, origin + "/.well-known/oauth-protected-resource" + (u.path if u.path not in ("", "/") else ""), origin + "/.well-known/oauth-protected-resource"]:
        if not cand: continue
        try:
            pr = _get_json(cand); as_url = (pr.get("authorization_servers") or [None])[0]
            if as_url: break
        except Exception:
            continue
    as_url = (as_url or origin).rstrip("/")
    for cand in (as_url + "/.well-known/oauth-authorization-server", as_url + "/.well-known/openid-configuration"):
        try:
            md = _get_json(cand)
            if md.get("authorization_endpoint") and md.get("token_endpoint"):
                return md
        except Exception:
            continue
    raise RuntimeError("ce MCP n'annonce pas d'autorisation OAuth (ajoutez plutôt son jeton dans les en-têtes)")

def oauth_start(name, url, redirect_uri, scope="user"):
    from remote.server import extensions
    if not extensions.NAME.match(name or "") or not re.match(r"^https?://[\w.:%/?=&@-]+$", url or ""):
        raise ValueError("nom ou URL invalide")
    md = discover(url)
    client = {}
    if md.get("registration_endpoint"):
        client = _post(md["registration_endpoint"], {"client_name": "ClaudyBot", "redirect_uris": [redirect_uri], "grant_types": ["authorization_code", "refresh_token"],
                                                    "response_types": ["code"], "token_endpoint_auth_method": "none"}, form=False)
    if not client.get("client_id"):
        raise RuntimeError("enregistrement du client OAuth refusé par ce serveur")
    verifier = secrets.token_urlsafe(48); state = secrets.token_urlsafe(24)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    q = {"response_type": "code", "client_id": client["client_id"], "redirect_uri": redirect_uri, "state": state,
         "code_challenge": challenge, "code_challenge_method": "S256", "resource": url}
    if md.get("scopes_supported"): q["scope"] = " ".join(md["scopes_supported"])
    PENDING[state] = {"name": name, "url": url, "scope": scope, "redirect": redirect_uri, "verifier": verifier, "client": client, "md": md, "t": time.time()}
    for k in [k for k, v in PENDING.items() if time.time() - v["t"] > 900]:
        PENDING.pop(k, None)
    common.append_jsonl(common.state("mcp-oauth.jsonl"), {"ts": common.iso(), "name": name, "event": "start", "as": md.get("issuer") or md["authorization_endpoint"][:80]})
    return {"authorize_url": md["authorization_endpoint"] + ("&" if "?" in md["authorization_endpoint"] else "?") + urllib.parse.urlencode(q), "state": state}

def _var(name):
    return "CBR_MCP_" + re.sub(r"[^A-Z0-9]", "_", (name + "_OAUTH").upper())

def oauth_callback(state, code=None, error=None):
    from remote.server import accounts, extensions
    p = PENDING.pop(state or "", None)
    if not p or time.time() - p["t"] > 900:
        raise PermissionError("lien de connexion expiré ou déjà utilisé : recommencez depuis ClaudyBot")
    if error or not code:
        common.append_jsonl(common.state("mcp-oauth.jsonl"), {"ts": common.iso(), "name": p["name"], "event": "refused", "error": str(error)[:80]})
        raise PermissionError("connexion refusée sur la page du service")
    tok = _post(p["md"]["token_endpoint"], {"grant_type": "authorization_code", "code": code, "redirect_uri": p["redirect"], "client_id": p["client"]["client_id"],
                                           "code_verifier": p["verifier"], "resource": p["url"]})
    if not tok.get("access_token"):
        raise RuntimeError("le serveur n'a pas donné de jeton")
    var = _var(p["name"])
    accounts.secret_set("mcp", var, tok["access_token"])
    meta = {"token_endpoint": p["md"]["token_endpoint"], "client_id": p["client"]["client_id"], "resource": p["url"],
            "expires_at": time.time() + int(tok.get("expires_in") or 3600) - 60, "has_refresh": bool(tok.get("refresh_token"))}
    if tok.get("refresh_token"):
        accounts.secret_set("mcp", var + "_REFRESH", tok["refresh_token"])
    om = common.load_json(common.state("mcp-oauth.json"), {}) or {}; om[p["name"]] = meta; common.save_json(common.state("mcp-oauth.json"), om)
    idx = common.load_json(common.state("mcp-secret-refs.json"), {}) or {}
    idx[p["name"]] = sorted(set(idx.get(p["name"], [])) | {var}); common.save_json(common.state("mcp-secret-refs.json"), idx)
    spec = {"type": "http", "url": p["url"], "headers": {"Authorization": "Bearer ${" + var + "}"}}
    extensions.claude("mcp", "remove", "-s", p["scope"], p["name"], timeout=60)
    rc, out, err = extensions.claude("mcp", "add-json", "-s", p["scope"], p["name"], json.dumps(spec), timeout=60)
    extensions._log("mcp-oauth", p["name"], scope=p["scope"], ok=rc == 0, undo=f"POST /api/ext/mcp/{p['name']}/remove (portée {p['scope']}) : retire le connecteur et ses jetons du coffre")
    common.append_jsonl(common.state("mcp-oauth.jsonl"), {"ts": common.iso(), "name": p["name"], "event": "connected", "ok": rc == 0})
    return {"ok": rc == 0, "name": p["name"]}

def refresh_all():
    """Renouvelle les jetons OAuth proches de l'expiration (appelé avant chaque tour)."""
    om = common.load_json(common.state("mcp-oauth.json"), {}) or {}
    if not om:
        return
    from remote.server import accounts
    changed = False
    for name, m in om.items():
        if not m.get("has_refresh") or time.time() < m.get("expires_at", 0):
            continue
        var = _var(name); rt = accounts.secret_get("mcp", var + "_REFRESH")
        if not rt:
            continue
        try:
            tok = _post(m["token_endpoint"], {"grant_type": "refresh_token", "refresh_token": rt, "client_id": m["client_id"], "resource": m.get("resource", "")})
            accounts.secret_set("mcp", var, tok["access_token"])
            if tok.get("refresh_token"): accounts.secret_set("mcp", var + "_REFRESH", tok["refresh_token"])
            m["expires_at"] = time.time() + int(tok.get("expires_in") or 3600) - 60; changed = True
        except Exception as e:
            common.append_jsonl(common.state("mcp-oauth.jsonl"), {"ts": common.iso(), "name": name, "event": "refresh-failed", "why": type(e).__name__})
    if changed:
        common.save_json(common.state("mcp-oauth.json"), om)

def oauth_forget(name):
    from remote.server import accounts
    om = common.load_json(common.state("mcp-oauth.json"), {}) or {}
    if om.pop(name, None) is not None:
        common.save_json(common.state("mcp-oauth.json"), om)
        accounts.secret_del("mcp", _var(name) + "_REFRESH")
