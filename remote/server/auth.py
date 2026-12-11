"""Auth: Tailscale identity (allowlist) + PIN session + rate limiting + audit.
- Requests from 127.0.0.1 are trusted to carry `Tailscale-User-Login` (set by `tailscale serve`).
- Requests arriving directly on the Tailscale IP (100.64.0.0/10) are identified with `tailscale whois`; the header is ignored.
- Anything else is refused. PIN hash (PBKDF2-SHA256) lives in the vault (REMOTE_PIN_HASH), never in a file.
"""
import hashlib, hmac, ipaddress, json, os, secrets, subprocess, threading, time
from core import common, vault

TS_NET = ipaddress.ip_network("100.64.0.0/10")
TS6 = ipaddress.ip_network("fd7a:115c:a1e0::/48")
_lock = threading.Lock()
_sessions = {}          # sha256(token) -> {login, exp, ip}  (gardées sur disque : une mise à jour ne redemande plus le PIN)
_devices = {}           # IP tailnet de l'appareil -> {login, exp, by}  (appareil déverrouillé par le PIN sur un des PC de Monsieur)
_loaded = False
_fails = {}             # key -> [timestamps]
_whois_cache = {}

def audit(event, **kw):
    common.append_jsonl(common.state("remote-audit.jsonl"), {"ts": common.iso(), "event": event, **kw})

def cfg():
    return common.config().get("remote", {})

def _whois(ip):
    """(login, node_hostname) of a tailnet IP, from WireGuard-authenticated `tailscale whois` (cached 5 min)."""
    hit = _whois_cache.get(ip)
    if hit and hit[2] > time.time():
        return hit[0], hit[1]
    login = node = None
    try:
        cp = subprocess.run([__import__("remote.server.tsnet", fromlist=["x"]).tsbin(), "whois", "--json", ip], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=5,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        d = json.loads(cp.stdout)
        login = (d.get("UserProfile") or {}).get("LoginName")
        n = d.get("Node") or {}
        node = ((n.get("Hostinfo") or {}).get("Hostname") or (n.get("Name") or "").split(".")[0] or None)
    except Exception:
        pass
    _whois_cache[ip] = (login, node, time.time() + 300)
    return login, node

def _whois_login(ip):
    return _whois(ip)[0]

def identity(remote_ip, headers):
    """Return (login, source) or (None, reason)."""
    try:
        ip = ipaddress.ip_address(remote_ip.split("%")[0])
    except ValueError:
        return None, "ip invalide"
    if ip.is_loopback:
        login = headers.get("Tailscale-User-Login")
        src = "tailscale-serve"
        if not login:
            # Navigateur local du PC (http://127.0.0.1:port) : pas de proxy Tailscale devant. Hôte strictement local, aucun en-tête de proxy ;
            # l'identité est le propriétaire déclaré (1er allowed_logins) et le PIN reste obligatoire. Désactivable : remote.allow_local=false.
            host = (headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
            via_proxy = any(h in headers for h in ("X-Forwarded-For", "Forwarded", "X-Real-Ip", "Via"))
            al = cfg().get("allowed_logins", [])
            if cfg().get("allow_local", True) and host in ("127.0.0.1", "localhost", "::1") and not via_proxy:
                if not al:
                    return "ce-pc", "local"   # Tailscale pas encore configuré : le propriétaire de ce PC, depuis ce PC seulement
                login, src = al[0], "local"
            else:
                return None, "en-tête Tailscale-User-Login absent"
    elif ip in TS_NET or ip in TS6:
        login = _whois_login(str(ip))
        if not login:
            return None, "tailscale whois sans résultat"
        src = "tailnet-direct"
    else:
        return None, "hors tailnet"
    allowed = [a.lower() for a in cfg().get("allowed_logins", [])]
    if not allowed:
        return None, "liste allowed_logins vide (config remote.allowed_logins)"
    if login.lower() not in allowed:
        return None, f"identité non autorisée"
    return login, src

def hash_pin(pin, salt=None, rounds=310000):
    salt = salt or secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, rounds)
    return f"pbkdf2${rounds}${salt.hex()}${dk.hex()}"

def _pin_file():
    return common.state("remote-pin.json")

def pin_stored():
    """Stored PIN hash. A file fallback (scrypt, user-only ACL) wins when it exists (vault unusable, e.g. over ssh); else the vault."""
    d = common.load_json(_pin_file(), {}) or {}
    if d.get("hash"):
        return d["hash"]
    try:
        return vault.get("REMOTE_PIN_HASH")
    except BaseException:
        return None

def pin_is_set():
    return bool(pin_stored())

def hash_pin_scrypt(pin, salt=None):
    salt = salt or secrets.token_bytes(16)
    dk = hashlib.scrypt(pin.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"

def set_pin(pin):
    """Store the PIN hash: vault first (PBKDF2); if the vault is unusable (Windows credential store over ssh) a scrypt file with a user-only ACL."""
    try:
        h = hash_pin(pin)
        vault.set_secret("REMOTE_PIN_HASH", h)
        if vault.get("REMOTE_PIN_HASH") == h:
            try:
                _pin_file().unlink()
            except OSError:
                pass
            return "vault"
    except BaseException:
        pass
    p = _pin_file()
    common.save_json(p, {"hash": hash_pin_scrypt(pin), "ts": common.iso()})
    if os.name == "nt":   # user-only ACL, no admin needed
        try:
            subprocess.run(["icacls", str(p), "/inheritance:r", "/grant:r", f"{os.environ.get('USERNAME', '')}:F"], capture_output=True, timeout=10,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except Exception:
            pass
    else:
        os.chmod(p, 0o600)
    return "file"

def clear_pin():
    """Tests / uninstall only (never exposed over the API)."""
    try:
        _pin_file().unlink()
    except OSError:
        pass
    try:
        vault.delete("REMOTE_PIN_HASH")
    except BaseException:
        pass

def check_pin(pin):
    stored = pin_stored()
    if not stored or not pin:
        return False
    try:
        kind, *rest = stored.split("$")
        if kind == "scrypt":
            test = hashlib.scrypt(pin.encode(), salt=bytes.fromhex(rest[0]), n=2 ** 14, r=8, p=1, dklen=32)
            return hmac.compare_digest(test.hex(), rest[1])
        rounds, salt, dk = rest
        test = hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt), int(rounds))
        return hmac.compare_digest(test.hex(), dk)
    except Exception:
        return False

_setup_lock = threading.Lock()

def setup_pin(pin, login_name, ip):
    """First-run PIN creation: only while NO PIN exists, once, rate limited, audited. Returns (ok, code, msg)."""
    key = f"setup|{ip}"
    with _setup_lock:
        if pin_is_set():
            audit("pin-setup-refused", login=login_name, ip=ip, why="déjà défini")
            return False, 409, "un PIN existe déjà"
        if rate_limited(key):
            return False, 429, "trop d'essais, réessayez dans 15 min"
        if not (isinstance(pin, str) and pin.isdigit() and 6 <= len(pin) <= 12):
            note_failure(key)
            return False, 400, "6 à 12 chiffres"
        where = set_pin(pin)
        audit("pin-created", login=login_name, ip=ip, store=where)
        return True, 200, where

def rate_limited(key):
    now = time.time()
    with _lock:
        lst = [t for t in _fails.get(key, []) if now - t < 900]
        _fails[key] = lst
        return len(lst) >= int(cfg().get("max_pin_failures", 5))

def note_failure(key):
    with _lock:
        _fails.setdefault(key, []).append(time.time())

def login(login_name, ip, pin):
    key = f"{login_name}|{ip}"
    if rate_limited(key):
        audit("pin-rate-limited", login=login_name, ip=ip)
        return None, 429
    if not check_pin(pin):
        note_failure(key)
        audit("pin-fail", login=login_name, ip=ip)
        time.sleep(0.4)
        return None, 401
    with _lock:
        _fails.pop(key, None)
    tok = new_session(login_name, ip)
    trust_device(ip, login_name, time.time() + ttl(), "pin")
    audit("login", login=login_name, ip=ip)
    return tok, 200

def ttl():
    return float(cfg().get("session_ttl_h", 72)) * 3600

def _th(tok):
    return hashlib.sha256((tok or "").encode()).hexdigest()

def _store():
    return common.state("remote-sessions.json")

def _load():
    global _loaded
    if _loaded:
        return
    _loaded = True
    d = common.load_json(_store(), {}) or {}
    now = time.time()
    _sessions.update({k: v for k, v in (d.get("sessions") or {}).items() if v.get("exp", 0) > now})
    _devices.update({k: v for k, v in (d.get("devices") or {}).items() if v.get("exp", 0) > now})

def _save():
    now = time.time()
    try:
        common.save_json(_store(), {"sessions": {k: v for k, v in _sessions.items() if v["exp"] > now},
                                    "devices": {k: v for k, v in _devices.items() if v["exp"] > now}})
    except OSError:
        pass

def new_session(login_name, ip, via="pin"):
    tok = secrets.token_urlsafe(32)
    with _lock:
        _load()
        _sessions[_th(tok)] = {"login": login_name, "exp": time.time() + ttl(), "ip": ip, "via": via}
        _save()
    return tok

def session(tok, login_name):
    if not tok:
        return None
    with _lock:
        _load()
        s = _sessions.get(_th(tok))
        if not s or s["exp"] < time.time() or s["login"] != login_name:
            return None
        return s

def logout(tok, ip=None):
    with _lock:
        _load()
        s = _sessions.pop(_th(tok), None)
        dev = ip or (s or {}).get("ip")
        if dev:
            _devices.pop(dev, None)
        _save()
    return dev

# ---- Appareil déverrouillé sur un PC = déverrouillé sur tous (même PIN partout, comme le veut Monsieur).
# Clé : l'IP tailnet de l'appareil (WireGuard, non falsifiable) + le même compte Tailscale ; durée = celle d'une session.
def trust_device(ip, login_name, exp, by):
    try:
        a = ipaddress.ip_address(str(ip).split("%")[0])
    except ValueError:
        return False
    if not (a in TS_NET or a in TS6):
        return False   # navigateur local ou relais : jamais partagé
    with _lock:
        _load()
        if exp <= time.time():
            _devices.pop(str(a), None)
        else:
            _devices[str(a)] = {"login": login_name, "exp": min(exp, time.time() + ttl()), "by": by}
        _save()
    return True

def device_ok(ip, login_name):
    with _lock:
        _load()
        d = _devices.get(str(ip).split("%")[0])
        return bool(d and d["exp"] > time.time() and d["login"].lower() == (login_name or "").lower())

def devices_for_sync():
    with _lock:
        _load()
        return {k: dict(v) for k, v in _devices.items() if v["exp"] > time.time()}

def proxy_ok(remote_ip, headers):
    """Peer-to-peer proxy (a request relayed by another of Monsieur's PCs, already PIN-authenticated there). Two ways:
    1. node identity, no secret at all: direct tailnet source whose `tailscale whois` node is in remote.peer_nodes
       AND whose user is allowed (WireGuard-authenticated, cannot be spoofed; the phone is never a peer node);
    2. shared token from the vault (REMOTE_PROXY_TOKEN) — for peers reached through `tailscale serve` (loopback)."""
    if not headers.get("X-CBR-Login"):
        return None
    try:
        ip = ipaddress.ip_address(remote_ip.split("%")[0])
    except ValueError:
        return None
    login = headers.get("X-CBR-Login", "")
    allowed = [a.lower() for a in cfg().get("allowed_logins", [])]
    if login.lower() not in allowed:
        return None
    nodes = [n.lower() for n in cfg().get("peer_nodes", [])]
    if nodes and (ip in TS_NET or ip in TS6):
        wl, node = _whois(str(ip))
        if wl and wl.lower() in allowed and node and node.lower() in nodes:
            return login
    tok = vault.get("REMOTE_PROXY_TOKEN")
    got = headers.get("X-CBR-Proxy-Token", "")
    if not tok or not got or not hmac.compare_digest(tok, got):
        return None
    if not (ip in TS_NET or ip in TS6 or ip.is_loopback):
        return None
    return login
