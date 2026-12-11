"""Routes 2.21 : mises à jour, empreinte, synchro et sauvegardes entre PC. Montées par claudy_ext2.get/post.
Les routes /api/peer/* ne répondent qu'à un PC appairé (relais authentifié)."""
import re, threading
from core import common
from remote.server import auth, logs


def _bad(J, e):
    J({"error": str(e).strip("'\"")}, 400)
    return True


def stop_all(why, quiet=False):
    """Arrêt global de ce PC : fenêtres reprises, tours de Claude interrompus, navigateurs des agents fermés.
    Seuls nos propres processus sont arrêtés ; le terminal de Monsieur et ses programmes ne sont pas touchés."""
    from remote.server import runs, browser, desktop
    lent = desktop.stop(why, quiet=quiet)["stopped"]
    turns = sum(1 for r in list(runs.RUNS.values()) if not r.done and runs.cancel(r.id))
    closed = 0
    for s in browser.sessions():
        try:
            browser.act(s["key"], "close", human=True)
            closed += 1
        except Exception as e:
            logs.exc("arrêt global", e)
    auth.audit("stop-all", why=why, turns=turns, browsers=closed, desktop=lent)
    return {"turns": turns, "browsers": closed, "desktop": lent}


def get(h, p, q, login, J):
    if p == "/api/update":
        from remote.server import updater
        return J(updater.status()) or True
    if p == "/api/update/apk":
        from remote.server import updater
        try:
            f = updater.apk()
        except ValueError as e:
            return _bad(J, e)
        data = f.read_bytes()
        h.send_response(200)
        for k, v in {"Content-Type": "application/vnd.android.package-archive", "Content-Length": str(len(data)),
                     "Content-Disposition": 'attachment; filename="ClaudyBot.apk"', "Cache-Control": "no-store", **h.cors()}.items():
            h.send_header(k, v)
        h.end_headers()
        h.wfile.write(data)
        return True
    if p == "/api/bio":
        from remote.server import biometric
        return J({"keys": biometric.listing(login)}) or True
    if p == "/api/pcsync":
        from remote.server import pcsync
        return J(pcsync.status()) or True
    if p == "/api/guest":
        from remote.server import guest
        return J({"links": guest.listing(q.get("session"))}) or True
    if p == "/api/mail":
        from remote.server import mailwatch
        return J(mailwatch.status()) or True
    if p == "/api/safebox":
        from remote.server import safebox
        return J(safebox.status()) or True
    if p in ("/api/desktop", "/api/desktop/windows", "/api/desktop/frame"):
        from remote.server import desktop
        try:
            if p == "/api/desktop":
                return J(desktop.public()) or True
            if p == "/api/desktop/windows":
                return J({"windows": desktop.windows()}) or True
            data = desktop.frame(q.get("w"))
        except (ValueError, OSError) as e:
            return _bad(J, e)
        h.send_response(200)
        for k, v in {"Content-Type": "image/jpeg", "Content-Length": str(len(data)), "Cache-Control": "no-store", **h.cors()}.items():
            h.send_header(k, v)
        h.end_headers()
        h.wfile.write(data)
        return True
    if p in ("/api/peer/sync/manifest", "/api/peer/sync/file"):
        from remote.server import pcsync
        if not h.proxied_req:
            return J({"error": "réservé aux PC appairés"}, 403) or True
        try:
            return J(pcsync.manifest() if p.endswith("manifest") else pcsync.read_file(q.get("cat"), q.get("rel"))) or True
        except (ValueError, OSError) as e:
            return _bad(J, e)
    return False


def post(h, p, b, login, J):
    if p == "/api/stop-all":
        return J(stop_all("tout arrêter depuis l'application", quiet=True)) or True
    if p.startswith("/api/desktop/"):
        from remote.server import desktop
        act = p.rsplit("/", 1)[1]
        try:
            if act == "start":   # le PIN est redemandé : un téléphone laissé ouvert ne suffit pas
                key = f"bureau|{login}|{h.ip()}"
                if auth.rate_limited(key):
                    return J({"error": "trop d'essais, réessayez dans 15 min"}, 429) or True
                if not auth.check_pin(str(b.get("pin") or "")):
                    auth.note_failure(key)
                    auth.audit("desktop-pin-fail", login=login, ip=h.ip())
                    return J({"error": "PIN incorrect"}, 403) or True
                out = desktop.start(b.get("windows"), b.get("minutes"), b.get("mode"), login)
            elif act == "stop":
                out = desktop.stop("arrêté depuis l'application", quiet=True)
            elif act == "resume":
                out = desktop.resume()
            else:
                return False
        except (ValueError, TypeError, OSError) as e:
            return _bad(J, e)
        auth.audit("desktop-" + act, login=login)
        return J(out) or True
    if p.startswith("/api/update/"):
        from remote.server import updater
        act = p.rsplit("/", 1)[1]
        try:
            if act == "check":
                out = updater.check(True)
            elif act == "settings":
                out = updater.set_settings(b)
            elif act == "apply":
                out = updater.apply(str(b.get("version")), bool(b.get("force")))
            elif act == "rollback":
                out = updater.rollback(bool(b.get("force")))
            else:
                return False
        except (ValueError, OSError) as e:
            return _bad(J, e)
        auth.audit("update-" + act, login=login, version=b.get("version"))
        return J(out) or True
    if p == "/api/guest":
        from remote.server import guest
        try:
            out = guest.create(b.get("session"), b.get("hours"), login)
        except (ValueError, TypeError) as e:
            return _bad(J, e)
        host = h.headers.get("Host") or ""
        if host.rsplit(":", 1)[0].strip("[]") in ("127.0.0.1", "localhost", "::1") and (common.config().get("remote") or {}).get("proxy_protocol"):
            try:   # lien créé depuis le PC même : l'invité a besoin de son nom sur le tailnet
                from remote.server import tsnet
                host = (tsnet.status()["Self"]["DNSName"].rstrip(".") + ":8792") or host
            except Exception:
                pass
        if re.fullmatch(r"[A-Za-z0-9.\-]+(:\d{1,5})?|\[[0-9a-fA-F:]+\](:\d{1,5})?", host):
            out["url"] = ("https://" if h.headers.get("X-Forwarded-Proto") == "https" else "http://") + host + out["path"]
        return J(out) or True
    m = re.fullmatch(r"/api/guest/([0-9a-f]{12})/revoke", p)
    if m:
        from remote.server import guest
        return J({"ok": guest.revoke(m.group(1), login)}) or True
    if p in ("/api/mail", "/api/mail/forget"):
        from remote.server import mailwatch
        if h.proxied_req:
            return J({"error": "enregistrez la boîte depuis ClaudyBot ouvert sur ce PC-là"}, 403) or True
        if p == "/api/mail/forget":
            mailwatch.forget()
            auth.audit("mail-forget", login=login)
            return J({"ok": True}) or True
        key = f"mail|{login}|{h.ip()}"
        if auth.rate_limited(key):
            return J({"error": "trop d'essais : attendez un quart d'heure"}, 429) or True
        try:
            out = mailwatch.save(b.get("user"), b.get("password"), b.get("host"), b.get("port"))
        except (ValueError, TypeError) as e:
            auth.note_failure(key)
            return _bad(J, e)
        auth.audit("mail-account", login=login, host=out["host"])
        return J(out) or True
    if p == "/api/bio/enroll":
        from remote.server import biometric
        key = f"bio-enroll|{login}|{h.ip()}"
        if h.proxied_req:
            return J({"error": "à faire sur le PC auquel le téléphone est relié"}, 403) or True
        if auth.rate_limited(key):
            return J({"error": "trop d'essais, réessayez dans 15 min"}, 429) or True
        if not auth.check_pin(str(b.get("pin") or "")):
            auth.note_failure(key)
            return J({"error": "PIN incorrect"}, 401) or True
        try:
            rec = biometric.enroll(b.get("key"), b.get("name"), login)
        except ValueError as e:
            return _bad(J, e)
        _to_peers("/api/peer/bio", {"record": rec})
        return J({"id": rec["id"], "name": rec["name"]}) or True
    if p == "/api/bio/revoke":
        from remote.server import biometric
        n = biometric.revoke(str(b.get("id")), login)
        _to_peers("/api/peer/bio", {"revoke": str(b.get("id"))})
        return J({"removed": n}) or True
    if p.startswith("/api/pcsync/"):
        from remote.server import pcsync
        act = p.rsplit("/", 1)[1]
        try:
            if act == "plan":
                out = pcsync.pull(str(b.get("peer")), apply=False)
            elif act == "run":
                out = pcsync.both(str(b.get("peer")))
            elif act == "resolve":
                out = pcsync.resolve(str(b.get("peer")), str(b.get("cat")), str(b.get("rel")), b.get("keep"))
            else:
                return False
        except (ValueError, OSError) as e:
            return _bad(J, e)
        auth.audit("pcsync-" + act, login=login, peer=b.get("peer"))
        return J(out) or True
    if p.startswith("/api/safebox/"):
        from remote.server import safebox
        act = p.rsplit("/", 1)[1]
        try:
            if act == "secret":
                out = safebox.set_passphrase(b.get("passphrase"))
            elif act == "now":
                out = safebox.make()
            elif act == "restore":
                out = safebox.restore(b.get("name"), b.get("source") or "", b.get("passphrase"))
            else:
                return False
        except (ValueError, OSError) as e:
            return _bad(J, e)
        auth.audit("safebox-" + act, login=login, name=b.get("name"))   # jamais le mot de secours
        return J(out) or True
    return False


def peer_post(h, p, b, J):
    """Routes entre PC (l'appelant a déjà vérifié qu'il s'agit d'un relais authentifié)."""
    try:
        if p == "/api/peer/safebox":
            from remote.server import safebox
            return J(safebox.receive(b))
        if p == "/api/peer/sync/pull":
            from remote.server import pcsync
            return J(pcsync.pull_all())
        if p == "/api/peer/sync/put":
            from remote.server import pcsync
            return J(pcsync.put(str(b.get("cat")), str(b.get("rel")), b.get("data") or "", b.get("expected")))
        if p == "/api/peer/bio":
            from remote.server import biometric
            if b.get("record"):
                return J({"id": biometric.accept(b["record"])})
            return J({"removed": biometric.revoke(str(b.get("revoke")))})
    except (ValueError, OSError, KeyError, TypeError) as e:
        return J({"error": str(e)[:200]}, 400)
    return J({"error": "inconnu"}, 404)


PEER_POSTS = ("/api/peer/safebox", "/api/peer/sync/pull", "/api/peer/sync/put", "/api/peer/bio")


def _to_peers(path, body):
    """Recopie vers les autres PC, sans bloquer la réponse."""
    def go():
        import json
        from remote.server import pcsync, pinsync
        for name, peer in pcsync.PEERS().items():
            try:
                pcsync.OPEN(peer, path, pinsync._hd(), data=json.dumps(body).encode(), method="POST", timeout=10)
            except Exception as e:
                logs.log("warn", f"recopie vers {name} : {type(e).__name__}")
    threading.Thread(target=go, daemon=True).start()
