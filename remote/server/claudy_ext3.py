"""Routes 2.21 : mises à jour, empreinte, synchro et sauvegardes entre PC. Montées par claudy_ext2.get/post.
Les routes /api/peer/* ne répondent qu'à un PC appairé (relais authentifié)."""
import re, sys, threading, urllib.parse
from core import common
from remote.server import auth, logs, newproject


def _bad(J, e):
    J({"error": str(e).strip("'\"")}, 400)
    return True


def stop_all(why, quiet=False):
    """Arrêt global de ce PC : fenêtres reprises, tours de Claude interrompus, navigateurs des agents fermés.
    Seuls nos propres processus sont arrêtés ; le terminal de Monsieur et ses programmes ne sont pas touchés."""
    from remote.server import runs, browser, desktop, phone
    lent = desktop.stop(why, quiet=quiet)["stopped"]
    phone.stop(why)
    turns = sum(1 for r in list(runs.RUNS.values()) if not r.done and runs.cancel(r.id))
    closed = 0
    for s in browser.sessions():
        try:
            browser.act(s["key"], "close", human=True)
            closed += 1
        except Exception as e:
            logs.exc("arrêt global", e)
    from remote.server import resume, autopilot
    resume.pause_all("tout a été arrêté")
    missions = autopilot.stop_all(why)
    auth.audit("stop-all", why=why, turns=turns, browsers=closed, desktop=lent, missions=missions)
    return {"turns": turns, "browsers": closed, "desktop": lent, "missions": missions}


def _peers(h, q, login, path):
    """Réponses des autres PC quand la demande porte sur tous (?all=1) et vient de l'application, pas d'un pair."""
    srv = sys.modules[type(h).__module__]
    if not q.get("all") or getattr(h, "proxied_req", False):
        return srv, {}
    return srv, srv.peer_gather(path, login)


def _all_artifacts(h, q, login, mine):
    from remote.server import artifacts
    srv, others = _peers(h, q, login, "/api/artifacts" + ("?session=" + urllib.parse.quote(q["session"]) if q.get("session") else ""))
    me = srv.me_name()
    seen = {}
    for pc, items in [(me, mine)] + [(n, d.get("artifacts") or []) for n, d in others.items()]:
        for a in items:
            a = {**a, "pc": pc}
            if pc != me and a.get("viewable"):   # sa page est relayée par ce PC (l'application ne parle qu'à lui), avec une adresse signée ici
                a["url"] = artifacts.link(a["id"], pc)
            key = a.get("claude_url") or pc + a["id"]
            old = seen.get(key)
            if not old or (a["viewable"], a.get("updated") or "") > (old["viewable"], old.get("updated") or ""):
                seen[key] = a
    return {"artifacts": sorted(seen.values(), key=lambda a: a.get("updated") or "", reverse=True), "gallery": "https://claude.ai/code/artifacts", "pcs": [me, *others]}


def _all_cloud(h, q, login, mine):
    srv, others = _peers(h, q, login, "/api/cloud")
    me = srv.me_name()
    sess, mirr = {}, {}
    for pc, d in [(me, mine)] + list(others.items()):
        for x in d.get("sessions") or []:
            sess.setdefault(x["id"], {**x, "pc": pc})
        for x in d.get("mirrored") or []:
            mirr.setdefault(x["url"], {**x, "pc": pc})
    return {**mine, "pc": me, "sessions": sorted(sess.values(), key=lambda x: x.get("updated") or "", reverse=True),
            "mirrored": sorted(mirr.values(), key=lambda x: x.get("updated") or 0, reverse=True)[:80]}


def _all_carnet(h, q, login, mine):
    srv, others = _peers(h, q, login, "/api/carnet" + ("?q=" + urllib.parse.quote(q["q"]) if q.get("q") else ""))
    me = srv.me_name()
    rows = [{**e, "pc": pc} for pc, items in [(me, mine)] + [(n, d.get("entries") or []) for n, d in others.items()] for e in items]
    return {"entries": sorted(rows, key=lambda e: e.get("created") or "", reverse=True), "pc": me, "pcs": [me, *others]}


def _carnet_get(h, p, q, login, J):
    """Notes dictées et réunions (2.33)."""
    from remote.server import carnet
    if p == "/api/carnet":
        return J(_all_carnet(h, q, login, carnet.listing(q.get("q")))) or True
    _, _, _, i, act = (p.split("/") + [""])[:5]
    try:
        if act != "export":
            return J(carnet.public(carnet.load(i))) or True
        auth.audit("carnet-export", login=login, id=i)
        d = carnet.export(i, str(q.get("lang") or "fr")[:2], q.get("transcript") != "0")
        if not q.get("dl"):
            return J(d) or True
        body = d["markdown"].encode()
        h.send_response(200)
        h.send_header("Content-Type", "text/markdown; charset=utf-8")
        h.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(d["name"]))
        h.send_header("Content-Length", str(len(body)))
        h.send_header("Cache-Control", "no-store")
        h.end_headers(); h.wfile.write(body)
        return True
    except KeyError as e:
        return J({"error": str(e).strip("'\"")}, 404) or True


def _public_get(h, q, login, J):
    """2.33 : les pages mises en ligne, tous PC réunis (?all=1), et l'état des hébergeurs de ce PC."""
    from remote.server import publics
    srv, others = _peers(h, q, login, "/api/public")
    me, mine = srv.me_name(), publics.listing()
    rows = [{**x, "pc": pc} for pc, items in [(me, mine["pages"])] + [(n, d.get("pages") or []) for n, d in others.items()] for x in items]
    return J({**mine, "hosts": publics.hosts(), "pages": sorted(rows, key=lambda x: x.get("updated") or "", reverse=True), "pc": me, "pcs": [me, *others]}) or True


def _public_post(p, b, login, J):
    from remote.server import publics
    _, _, _, i, act = (p.split("/") + [""])[:5]
    src = {k: b[k] for k in ("artifact",) if b.get(k)}   # l'application publie un artefact ; un fichier du projet passe par Claude, dans son dossier
    try:
        if i == "check":
            return J(publics.check(src)) or True
        if i == "settings":
            auth.audit("pages-publiques-reglage", login=login)
            return J(publics.settings(b)) or True
        if i == "publish":
            auth.audit("page-publique", login=login, id=b.get("artifact"), host=b.get("host"))
            return J(publics.publish(src, b.get("host"), title=b.get("title"), confirm=bool(b.get("confirm")))) or True
        if not publics.ID.match(i) or act not in ("update", "withdraw", "forget"):
            return J({"error": "action inconnue"}, 404) or True
        auth.audit("page-publique-" + act, login=login, id=i)
        return J(publics.update(i, bool(b.get("confirm"))) if act == "update" else publics.withdraw(i) if act == "withdraw" else publics.forget(i)) or True
    except publics.PublishError as e:
        return J({"error": str(e)}, 409) or True


def _carnet_post(p, b, login, J):
    from remote.server import carnet
    _, _, _, i, act = (p.split("/") + [""])[:5]
    try:
        if i == "suggest":
            return J(carnet.suggest(b)) or True
        if i == "note":
            auth.audit("carnet-note", login=login)
            return J(carnet.add(b)) or True
        if act == "segs":
            return J(carnet.segs(i, b)) or True
        if act == "ask":
            return J(carnet.ask(i, b.get("q"))) or True
        if act not in ("finish", "edit", "delete", "undelete", "task"):
            return J({"error": "action inconnue"}, 404) or True
        auth.audit("carnet-" + act, login=login, id=i)
        if act == "finish":
            return J(carnet.finish(i)) or True
        if act == "edit":
            return J(carnet.edit(i, b)) or True
        if act == "task":
            return J(carnet.task(i, b.get("n"))) or True
        return J(carnet.trash(i, act == "undelete")) or True
    except KeyError as e:
        return J({"error": str(e).strip("'\"")}, 404) or True
    except (ValueError, TypeError) as e:
        return J({"error": str(e)}, 400) or True


def get(h, p, q, login, J):
    if p == "/api/carnet" or p.startswith("/api/carnet/"):
        return _carnet_get(h, p, q, login, J)
    if p == "/api/public":
        return _public_get(h, q, login, J)
    if p == "/api/cloud":
        from remote.server import cloud
        return J(_all_cloud(h, q, login, cloud.listing())) or True
    if p == "/api/awake":
        from remote.server import conv
        return J(conv.awake()) or True
    if p == "/api/conv":
        from remote.server import conv
        return J({"flags": conv.flags(), "sections": conv.sections()}) or True
    if p == "/api/conv/trash":
        from remote.server import conv
        return J({"sessions": conv.trashed()}) or True
    if p == "/api/conv/export":
        from remote.server import conv
        try:
            auth.audit("conv-export", login=login, session=q.get("id"))
            d = conv.export(q.get("id"))
            if not q.get("dl"):
                return J(d) or True
            body = d["markdown"].encode()   # fichier à enregistrer ou à partager (application Android)
            h.send_response(200)
            h.send_header("Content-Type", "text/markdown; charset=utf-8")
            h.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(d["name"]))
            h.send_header("Content-Length", str(len(body)))
            h.send_header("Cache-Control", "no-store")
            h.end_headers(); h.wfile.write(body)
            return True
        except KeyError as e:
            return J({"error": str(e).strip("'\"")}, 404) or True
    if p == "/api/artifacts":   # 2.24 : les artefacts de ce PC
        from remote.server import artifacts
        return J(_all_artifacts(h, q, login, artifacts.listing(q.get("session")))) or True
    if p == "/api/update":
        from remote.server import phones, updater
        return J({**updater.status(), "program": updater.program(), "phones": phones.listing()}) or True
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
    if p == "/api/phone":
        from remote.server import phone
        return J(phone.public()) or True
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


def _post224(h, p, b, login, J):
    if p == "/api/projects/new":
        r = newproject.create(b.get("name"), b.get("path"))   # refus : 400 (voir post)
        auth.audit("project-add", login=login, path=r["cwd"])
        return r
    """Cloud, conversations et veille (2.24)."""
    from remote.server import cloud, conv
    srv = sys.modules[type(h).__module__]
    if p == "/api/cloud/new":
        cwd = str(b.get("cwd") or "")
        if not srv.allowed_cwd(cwd):
            raise ValueError("dossier de projet non autorisé")
        auth.audit("cloud-new", login=login, cwd=cwd)
        return cloud.new(cwd, b.get("task"), b.get("cols") or 100, b.get("rows") or 30)
    if p == "/api/cloud/add":
        return cloud.add(b.get("link"), b.get("title"))
    if p == "/api/cloud/remove":
        return cloud.remove(b.get("id"))
    if p == "/api/cloud/send":
        auth.audit("cloud-send", login=login, session=b.get("id"), chars=len(str(b.get("message") or "")))
        return cloud.send(b.get("id"), b.get("message"))
    if p == "/api/conv":
        return conv.set_flags(b.get("ids"), prefs=b.get("prefs"), **{k: b.get(k) for k in conv.FLAGS})
    if p in ("/api/conv/trash", "/api/conv/restore"):
        sid = str(b.get("id") or "")
        auth.audit("conv-" + p.rsplit("/", 1)[1], login=login, session=sid)
        if p.endswith("restore"):
            return conv.restore(sid)
        h_ = srv.sessions.history(sid, 1)
        if h_ and srv.read_only(h_["session"]["cwd"]):
            raise ValueError("projet en lecture seule : cette conversation ne se déplace pas")
        if srv.runs.running_for(sid):
            raise ValueError("un tour est en cours dans cette conversation : arrêtez-le d'abord")
        return conv.trash(sid)
    if p == "/api/awake":
        auth.audit("awake", login=login, minutes=b.get("minutes"))
        return conv.awake(int(b.get("minutes") or 0))
    return None


def post(h, p, b, login, J):
    if p.startswith(("/api/cloud/", "/api/conv")) or p in ("/api/awake", "/api/projects/new"):
        try:
            out = _post224(h, p, b, login, J)
        except KeyError as e:
            return J({"error": str(e).strip("'\"")}, 404) or True
        except (ValueError, OSError) as e:
            return J({"error": str(e)}, 400) or True
        if out is not None:
            return J(out) or True
    if p.startswith("/api/carnet/"):
        return _carnet_post(p, b, login, J)
    if p.startswith("/api/public/"):
        return _public_post(p, b, login, J)
    if p in ("/api/enhance", "/api/note"):   # 2.26 : réécritures par un modèle rapide, sans outils
        from remote.server import polish
        try:
            out = polish.enhance(b.get("text"), b.get("session")) if p == "/api/enhance" else polish.note(b.get("text"))
        except ValueError as e:
            return J({"error": str(e)}, 400) or True
        auth.audit("polish", login=login, kind=p[5:], ok="text" in out)
        return J(out) or True
    if p == "/api/artifacts" or p.startswith("/api/artifacts/"):
        from remote.server import artifacts, pages
        try:
            if p == "/api/artifacts":
                auth.audit("artifact-add", login=login)
                return J(artifacts.add(b.get("title"), b.get("content"), b.get("kind"), b.get("url"), b.get("description"))) or True
            _, _, _, aid, act = (p.split("/") + [""])[:5]
            if act not in ("delete", "undelete") or not artifacts.ID.match(aid):
                return J({"error": "action inconnue"}, 404) or True
            auth.audit("artifact-" + act, login=login, id=aid)
            try:
                return J(artifacts.delete(aid, act == "undelete")) or True
            except KeyError:
                return J(pages.delete(aid, act == "undelete")) or True
        except KeyError as e:
            return J({"error": str(e).strip("'\"")}, 404) or True
        except ValueError as e:
            return J({"error": str(e)}, 400) or True
    if p == "/api/plan/artifact":   # 2.33 : la liste des tâches en page lisible, tenue à jour ensuite
        from remote.server import plans
        try:
            return J(plans.open_page(str(b.get("session") or ""), str(b.get("lang") or "fr")[:2])) or True
        except KeyError as e:
            return J({"error": str(e).strip("'\"")}, 404) or True
        except (ValueError, OSError) as e:
            return J({"error": str(e)}, 400) or True
    if p.startswith("/api/phone/"):   # 2.26 : contrôle du téléphone pendant un appel
        from remote.server import phone
        act = p.rsplit("/", 1)[1]
        if act == "next":
            return J(phone.next_command(b.get("token"), 20)) or True
        if act == "result":
            return J(phone.answer(b.get("token"), str(b.get("id") or ""), b.get("result"))) or True
        if act == "stop":
            auth.audit("phone-stop", login=login)
            return J(phone.stop("arrêté depuis l'application")) or True
        if act != "start":
            return False
        key = f"telephone|{login}|{h.ip()}"   # le PIN est redemandé, comme pour le bureau
        if auth.rate_limited(key):
            return J({"error": "trop d'essais, réessayez dans 15 min"}, 429) or True
        if not auth.check_pin(str(b.get("pin") or "")):
            auth.note_failure(key)
            auth.audit("phone-pin-fail", login=login, ip=h.ip())
            return J({"error": "PIN incorrect"}, 403) or True
        try:
            out = phone.start(b.get("minutes"), b.get("mode"), b.get("device"), login)
        except (ValueError, TypeError) as e:
            return _bad(J, e)
        auth.audit("phone-start", login=login)
        return J(out) or True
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
