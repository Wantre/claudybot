"""Tailscale helpers: binary lookup, `tailscale status --json` -> device list (with ClaudyBot probes)."""
import json, os, shutil, subprocess, threading, time, urllib.request, urllib.error
from core import common

_cache = {"t": 0, "d": None}
PORTS = tuple(int(x) for x in (os.environ.get("CBR_PROBE_PORTS") or "8791,8792").split(","))

def tsbin():
    return shutil.which("tailscale") or next((p for p in (r"C:\Program Files\Tailscale\tailscale.exe", "/usr/bin/tailscale", "/usr/local/bin/tailscale") if os.path.exists(p)), "tailscale")

def status(max_age=5):
    """Parsed `tailscale status --json` (cached a few seconds). CBR_TS_JSON=<file> overrides it for tests."""
    if _cache["d"] and time.time() - _cache["t"] < max_age:
        return _cache["d"]
    f = os.environ.get("CBR_TS_JSON")
    if f:
        d = json.load(open(f, encoding="utf-8"))
    else:
        cp = subprocess.run([tsbin(), "status", "--json"], capture_output=True, text=True, timeout=8, encoding="utf-8", errors="replace",
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        d = json.loads(cp.stdout)
    _cache.update(t=time.time(), d=d)
    return d

def _ip4(ips):
    return next((i for i in ips or [] if "." in i), None)

def _hello(ip, port, timeout=1.5):
    t = time.time()
    try:
        r = urllib.request.urlopen(f"http://{ip}:{port}/api/hello", timeout=timeout)
        d = json.loads(r.read() or b"{}")
        if d.get("app") in ("claudybot-remote", "claudebot-remote"):
            return {"port": port, "url": f"http://{ip}:{port}/", "version": d.get("v"), "pc": d.get("pc"), "ms": round((time.time() - t) * 1000)}
    except Exception:
        pass
    return None

def devices(self_server=None):
    """[{name, dns, os, ips, ip4, online, last_seen, direct, relay, latency, mine, self, server:{...}|None}]
    `self_server` = {port, version, pc} of this very server (not probed over the network)."""
    d = status()
    me = d.get("Self") or {}
    uid = me.get("UserID")
    nodes = [(me, True)] + [(p, False) for p in (d.get("Peer") or {}).values()]
    out, th = [], []
    def probe(row, ip):
        for port in PORTS:
            h = _hello(ip, port)
            if h:
                row["server"] = h; row["latency"] = h["ms"]; return
    for n, is_self in nodes:
        ip4 = _ip4(n.get("TailscaleIPs"))
        row = {"name": n.get("HostName") or (n.get("DNSName") or "").split(".")[0], "dns": (n.get("DNSName") or "").rstrip("."), "os": n.get("OS"),
               "ips": n.get("TailscaleIPs") or [], "ip4": ip4, "online": bool(n.get("Online")) or is_self, "last_seen": n.get("LastSeen"),
               "direct": bool(n.get("CurAddr")), "relay": n.get("Relay") or None, "latency": None, "mine": n.get("UserID") == uid,
               "self": is_self, "server": None}
        if row["last_seen"] and row["last_seen"].startswith("0001"):
            row["last_seen"] = None
        if is_self and self_server:
            row["server"] = {**self_server, "ms": 0}; row["latency"] = 0
        elif ip4 and row["online"] and row["mine"] and (n.get("OS") or "").lower() not in ("android", "ios"):
            t = threading.Thread(target=probe, args=(row, ip4), daemon=True); t.start(); th.append(t)
        out.append(row)
    for t in th:
        t.join(4)
    return {"devices": out, "suffix": d.get("MagicDNSSuffix"),
            "health": d.get("Health") or [], "backend": d.get("BackendState")}
