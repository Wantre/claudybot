"""Relais de sortie des navigateurs sans fenêtre (2.17.0).

Le filtre de Playwright (route) ne voit ni les redirections ni les WebSockets : une page publique pouvait donc renvoyer le
navigateur vers ce PC, le tailnet ou la box. Ici, CHAQUE connexion passe par ce relais, qui résout le nom, refuse toute
adresse non publique, puis se connecte à l'adresse vérifiée (pas de seconde résolution)."""
import ipaddress, os, select, socket, threading
from urllib.parse import urlsplit

_lock = threading.Lock()
_port = None


def _addr(host, port):
    """Adresse vérifiée à joindre, ou None si la destination n'est pas publique."""
    if os.environ.get("CBR_BROWSER_ALLOW_LOCAL") == "1" and host == "127.0.0.1":   # banc de test seulement
        return host, port
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        return None
    for i in infos:
        ip = ipaddress.ip_address(i[4][0].split("%")[0])
        if not ip.is_global or ip.is_multicast or (ip.version == 4 and ip in ipaddress.ip_network("100.64.0.0/10")):
            return None
    return (infos[0][4][0], port) if infos else None


def _pipe(a, b):
    socks = [a, b]
    while True:
        r, _, x = select.select(socks, [], socks, 90)
        if x or not r:
            return
        for s in r:
            data = s.recv(65536)
            if not data:
                return
            (b if s is a else a).sendall(data)


def _serve(c):
    up = None
    try:
        c.settimeout(30)
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = c.recv(8192)
            if not chunk or len(head) > 65536:
                return
            head += chunk
        head, rest = head.split(b"\r\n\r\n", 1)
        lines = head.split(b"\r\n")
        method, target, version = lines[0].decode("latin-1").split(" ", 2)
        if method == "CONNECT":
            host, _, port = target.rpartition(":")
            dest = _addr(host.strip("[]"), int(port))
        else:
            u = urlsplit(target)
            dest = _addr(u.hostname or "", u.port or 80) if u.scheme == "http" else None
        if not dest:
            c.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return
        up = socket.create_connection(dest, timeout=20)
        if method == "CONNECT":
            c.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            if rest:
                up.sendall(rest)
        else:   # une seule requête par connexion : la suivante sera vérifiée à son tour
            path = (u.path or "/") + ("?" + u.query if u.query else "")
            upgrade = any(l.lower().startswith(b"upgrade:") for l in lines[1:])
            keep = [l for l in lines[1:] if not l.lower().startswith((b"proxy-", b"connection:", b"keep-alive:"))]
            keep.append(b"Connection: Upgrade" if upgrade else b"Connection: close")
            up.sendall(f"{method} {path} {version}".encode("latin-1") + b"\r\n" + b"\r\n".join(keep) + b"\r\n\r\n" + rest)
        c.settimeout(None)
        up.settimeout(None)
        _pipe(c, up)
    except (OSError, ValueError):
        pass
    finally:
        for s in (c, up):
            if s:
                try:
                    s.close()
                except OSError:
                    pass


def _accept(srv):
    while True:
        c, _ = srv.accept()
        threading.Thread(target=_serve, args=(c,), daemon=True).start()


def proxy():
    """Réglages Playwright : {"proxy": …, "args": …} ; démarre le relais au premier appel (boucle locale seulement)."""
    global _port
    with _lock:
        if not _port:
            srv = socket.socket()
            srv.bind(("127.0.0.1", 0))
            srv.listen(128)
            _port = srv.getsockname()[1]
            threading.Thread(target=_accept, args=(srv,), daemon=True, name="relais-sortie").start()
    return {"proxy": {"server": f"http://127.0.0.1:{_port}"},
            "args": ["--proxy-bypass-list=<-loopback>", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"]}
