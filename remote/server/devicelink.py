"""Tous les PC de Monsieur reliés : depuis le téléphone ou un autre PC, Claude agit sur un PC (comme OpenBot).
Actions : info (état du PC), exec (commande PowerShell, liste rouge du terminal), launch (ouvrir une app, un fichier ou une URL
dans la session Windows ouverte), read / write (fichier texte, sauvegarde avant écriture), mkproject (nouveau projet git),
claude (un tour Claude Code sur ce PC, réponse rendue), handoff (2.30 : une conversation arrive d'un autre PC et le tour y reprend).
Garde-fous :
- entre PC : seulement par le relais authentifié (identité Tailscale / jeton de relais) ;
- côté Claude (outils pc_*), chaque action qui change quelque chose demande l'accord de Monsieur sur le téléphone ;
- liste rouge (arrêt ou redémarrage, programmes protégés, droits admin, push, dossiers protégés) ; fichiers sensibles refusés ;
- chaque action est journalisée dans state/device-actions.jsonl (sans contenu de fichier), avec son retour arrière quand il existe."""
import json, os, pathlib, platform, re, shutil, socket, subprocess, threading, time
from core import common, redact

NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
MAX_READ = 400_000
ME = lambda: socket.gethostname()
# branché par server.py (pas de réimport du module principal, qui tourne en __main__)
H = {"me_name": ME, "pcs_status": lambda: [], "read_only": lambda c: False, "rcfg": lambda: {}, "version": "?", "port": 8791}
PEERS = lambda: {}
OPEN = None

def _log(**kw):
    common.append_jsonl(common.state("device-actions.jsonl"), {"ts": common.iso(), **kw})

def _ro(path):
    return H["read_only"](str(path))

def _deny(path):
    from remote.server import engine
    return any(engine.DENY.search(part) for part in pathlib.PurePath(str(path).replace("\\", "/")).parts)

def interactive():
    """Une session Windows est-elle ouverte (bureau) ? Sans elle, impossible d'afficher une app."""
    if os.name != "nt":
        return bool(os.environ.get("DISPLAY"))
    try:
        cp = subprocess.run(["tasklist", "/FI", "IMAGENAME eq explorer.exe", "/NH"], capture_output=True, text=True, errors="replace", timeout=10, creationflags=NOWIN)
        return "explorer.exe" in cp.stdout.lower()
    except Exception:
        return False

def info():
    from remote.server import runs
    d = {"pc": H["me_name"](), "host": ME(), "os": f"{platform.system()} {platform.release()}", "version": H["version"],
         "interactive": interactive(), "runs": sum(1 for r in runs.RUNS.values() if not r.done), "disks": []}
    try:
        from remote.server import storage
        d["disks"] = [{"letter": x.get("letter"), "free_gb": round(x["free"] / 1e9, 1), "total_gb": round(x["total"] / 1e9, 1)}
                      for x in storage.disks() if x.get("total")][:8]
    except Exception:
        pass
    try:
        cp = subprocess.run(["powershell", "-NoProfile", "-Command",
                             "$o=Get-CimInstance Win32_OperatingSystem; '{0}|{1}|{2}' -f $o.LastBootUpTime.ToString('o'), [math]::Round($o.FreePhysicalMemory/1MB,1), [math]::Round($o.TotalVisibleMemorySize/1MB,1)"],
                            capture_output=True, text=True, timeout=20, creationflags=NOWIN)
        boot, free, tot = cp.stdout.strip().split("|")
        d.update(boot=boot, ram_free_gb=float(free.replace(",", ".")), ram_total_gb=float(tot.replace(",", ".")))
    except Exception:
        pass
    return d

def exec_cmd(cmd, cwd=None, timeout=300):
    from remote.server import codespace
    c = codespace.check_cmd(cmd)   # liste rouge
    wd = cwd if cwd and os.path.isdir(cwd) else str(pathlib.Path.home())
    if _ro(wd) and re.search(r"(?i)\b(rm|del|rd|mv|move|ren|copy|cp|set-content|out-file|new-item|remove-item)\b|>", c):
        raise PermissionError(f"dossier en lecture seule ({common.protected_label()})")
    ev = threading.Event()
    j = codespace.run(c, wd, on_done=lambda _j: ev.set())
    ev.wait(max(5, min(int(timeout or 300), 1800)))
    pub = j.public(0)
    _log(action="exec", cmd=redact.redact(c)[:500], cwd=wd, rc=pub["rc"], done=pub["done"], job=j.id)
    lines = pub["lines"]
    out = "\n".join(lines)
    return {"rc": pub["rc"], "done": pub["done"], "job": j.id, "cwd": wd,
            "output": out[-60000:], "truncated": len(out) > 60000,
            "note": None if pub["done"] else "toujours en cours : la suite est visible dans le terminal de ce PC (job " + j.id + ")"}

def launch(target, args=""):
    from remote.server import codespace
    t = str(target or "").strip()
    if not t:
        raise ValueError("rien à ouvrir")
    codespace.check_cmd(t + " " + str(args or ""))
    if not interactive():
        raise RuntimeError("aucune session Windows ouverte sur ce PC : impossible d'afficher une application")
    ps = f"[Console]::OutputEncoding=[Text.Encoding]::UTF8;Start-Process -FilePath '{t.replace(chr(39), chr(39) * 2)}'" + (f" -ArgumentList '{str(args).replace(chr(39), chr(39) * 2)}'" if args else "")
    cp = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, creationflags=NOWIN)
    ok = cp.returncode == 0
    _log(action="launch", target=t[:300], args=str(args)[:200], ok=ok)
    return {"ok": ok, "error": None if ok else (cp.stderr or "").strip()[:300]}

def read(path, max_bytes=MAX_READ):
    p = pathlib.Path(str(path)).expanduser()
    if _deny(p):
        raise PermissionError("fichier protégé (secrets, clés, bases)")
    if not p.is_file():
        raise FileNotFoundError("fichier introuvable")
    b = p.read_bytes()[:max_bytes]
    _log(action="read", path=str(p), size=p.stat().st_size)
    return {"path": str(p), "size": p.stat().st_size, "truncated": p.stat().st_size > max_bytes, "text": b.decode("utf-8", "replace")}

def write(path, text, append=False):
    p = pathlib.Path(str(path)).expanduser()
    if _deny(p):
        raise PermissionError("fichier protégé (secrets, clés, bases)")
    if _ro(p):
        raise PermissionError(f"dossier en lecture seule ({common.protected_label()})")
    if not isinstance(text, str) or len(text) > 5_000_000:
        raise ValueError("contenu invalide ou trop gros")
    undo = f"supprimer {p}"
    if p.exists():
        bk = common.state("device-backups", time.strftime("%Y%m%d-%H%M%S"), p.name)
        bk.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(p, bk); undo = f"copier {bk} sur {p}"
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a" if append else "w", encoding="utf-8", newline="") as f:
        f.write(text)
    _log(action="write", path=str(p), bytes=len(text.encode()), append=bool(append), undo=undo)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "device-write", "target": str(p), "undo": undo})
    return {"ok": True, "path": str(p), "undo": undo}

def mkproject(name):
    import unicodedata
    slug = re.sub(r"[^a-z0-9-]+", "-", unicodedata.normalize("NFKD", str(name or "")).encode("ascii", "ignore").decode().lower()).strip("-")[:50]
    if not slug:
        raise ValueError("nom invalide")
    roots = [r for r in H["rcfg"]().get("project_roots", []) if os.path.isdir(r) and not _ro(r) and "e2e-test" not in r]
    base = pathlib.Path(roots[0]) if roots else common.p("projects")
    d = base / slug; i = 2
    while d.exists():
        d = base / f"{slug}-{i}"; i += 1
    d.mkdir(parents=True)
    (d / "README.md").write_text(f"# {name}\n\nProjet créé par ClaudyBot le {time.strftime('%d/%m/%Y')}.\n", encoding="utf-8")
    try:
        subprocess.run(["git", "init", "-q"], cwd=str(d), capture_output=True, timeout=30, creationflags=NOWIN)
    except Exception:
        pass
    _log(action="mkproject", path=str(d), undo=f"supprimer le dossier {d}")
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "device-mkproject", "target": str(d), "undo": f"supprimer le dossier {d}"})
    return {"ok": True, "cwd": str(d)}

def claude(message, cwd=None, port=None, login=None, wait=True):
    """Un tour Claude Code sur CE PC ; la conversation reste visible dans l'app."""
    from remote.server import runs, claudy_ext
    msg = str(message or "").strip()
    if not msg:
        raise ValueError("message vide")
    wd = cwd if cwd and os.path.isdir(cwd) else None
    if not wd:
        wd = mkproject("reparation-" + time.strftime("%Y%m%d-%H%M"))["cwd"] if not cwd else None
    if not wd:
        raise ValueError("dossier introuvable sur ce PC")
    if _ro(wd):
        raise PermissionError(f"dossier en lecture seule ({common.protected_label()})")
    ev = threading.Event()
    try:
        acct = claudy_ext.account_for("auto", msg, None, None)
    except Exception:
        acct = None
    run = runs.start(port or H["port"], msg, wd, None, "auto", None, None,
                     lambda r: ev.set(), login, False, (), "default", account=acct)
    _log(action="claude", cwd=wd, run=run.id, chars=len(msg))
    if not wait:
        return {"ok": True, "run": run.id, "cwd": wd}
    ev.wait(1500)
    last = next((e for e in reversed(run.events) if e.get("t") == "done"), None)
    return {"run": run.id, "cwd": wd, "session": run.session_id, "reply": ((last or {}).get("result") or (last or {}).get("error") or "toujours en cours")[:30000]}

def handoff(b, port=None, login=None):
    """2.30 : Claude d'un autre PC continue ICI sa conversation (même contexte, même identifiant). `check` : seulement vérifier que c'est possible.
    Arrive : la conversation (export), le dossier voulu sur ce PC, l'agent (et ses fichiers s'ils manquent), la consigne pour la suite."""
    from remote.server import convsync, agenthome
    d = b.get("export") or {}
    sid = str(d.get("id") or "")
    if not sid or not all(c.isalnum() or c in "-_" for c in sid):
        raise ValueError("conversation invalide")
    check, source, me = bool(b.get("check")), str(b.get("from") or "un autre PC")[:60], H["me_name"]()
    agent = b.get("agent") or None
    if agent and (not isinstance(agent, str) or not agenthome.SLUG.match(agent) or agenthome._blocked({"slug": agent})):
        raise ValueError("agent inconnu ici")
    if agent:
        if b.get("agent_files") and not check:
            convsync.agent_install(b["agent_files"], source)   # seulement les fichiers qui manquent ici
        wd = str(agenthome.agent_cwd(agent, create=not check))   # un agent reprend dans son dossier, comme la synchro des conversations
    else:
        wd = b.get("cwd") or d.get("cwd")
        if not wd or not os.path.isdir(wd):
            raise ValueError(f"dossier introuvable sur {me} : {wd or 'aucun dossier indiqué'} (donne le chemin de ce PC-là dans « cwd »)")
    if _ro(wd):
        raise PermissionError(f"dossier en lecture seule ({common.protected_label()})")
    if check:
        return {"ok": True, "pc": me, "cwd": wd}
    if not H.get("chat"):
        raise RuntimeError("reprise impossible sur ce PC")
    res = convsync.install_at(d, source, wd, agent)
    if res == "divergente":
        raise ValueError(f"cette conversation existe aussi sur {me} avec une suite différente : rien n'a été modifié")
    if res in ("ignorée", "vide"):
        raise ValueError("conversation illisible")
    msg = str(b.get("message") or "").strip() or "Continue là où tu en étais."
    body = {"message": msg, "session_id": sid, "agent": agent, "effort": b.get("effort") or None, "force": True,
            "mode": b.get("mode") if b.get("mode") in ("default", "acceptEdits", "plan") else "default"}
    got = H["chat"]({**body, "model": b.get("model") or "auto"}, login, port)
    if got.get("code") == 400 and "modèle" in str((got.get("data") or {}).get("error") or ""):   # le modèle d'ici n'existe pas là : Auto
        got = H["chat"]({**body, "model": "auto"}, login, port)
    if got.get("code") != 200 or not (got.get("data") or {}).get("run"):
        raise ValueError((got.get("data") or {}).get("error") or "le tour n'a pas pu repartir")
    _log(action="handoff", **{"from": source}, session=sid, cwd=wd, run=got["data"]["run"], install=res, agent=agent)
    return {"ok": True, "run": got["data"]["run"], "session": sid, "cwd": wd, "pc": me, "install": res}

def handle(b, port=None, login=None):
    act = b.get("act")
    if act == "info":
        return info()
    if act == "exec":
        return exec_cmd(b.get("cmd"), b.get("cwd"), b.get("timeout") or 300)
    if act == "launch":
        return launch(b.get("target"), b.get("args") or "")
    if act == "read":
        return read(b.get("path"))
    if act == "write":
        return write(b.get("path"), b.get("text"), bool(b.get("append")))
    if act == "mkproject":
        return mkproject(b.get("name"))
    if act == "claude":
        return claude(b.get("message"), b.get("cwd"), port, login, b.get("wait", True))
    if act == "update-hint":   # 2.31 : un autre PC a vu une nouvelle version : on vérifie nous-mêmes, sur GitHub
        from remote.server import updater
        updater.hinted()
        return {"ok": True}
    if act == "handoff":
        return handoff(b, port or H["port"], login)
    raise ValueError("action inconnue")

# ---- côté appelant : agir sur un PC (celui-ci ou un pair)
def on(pc, body, port=None, login=None):
    me = H["me_name"]()
    if not pc or pc in ("ici", me):
        try:
            return handle(body, port, login)
        except (ValueError, PermissionError, FileNotFoundError, RuntimeError, KeyError) as e:
            return {"error": str(e)}
    peer = PEERS().get(pc)
    if not peer:
        return {"error": f"PC inconnu : {pc} (connus : {', '.join([me, *PEERS().keys()])})"}
    from remote.server import pinsync
    hd = pinsync._hd()
    if login:
        hd["X-CBR-Login"] = login
    try:
        r, _ = OPEN(peer, "/api/peer/act", hd, data=json.dumps(body).encode(), method="POST", timeout=1800)
        return json.loads(r.read() or b"{}")
    except Exception as e:
        return {"error": f"{pc} injoignable : {type(e).__name__}"}

def pcs():
    return {"pcs": [{"name": x.get("name"), "self": x.get("self", False), "online": x.get("online"), "url": None} for x in H["pcs_status"]()]}
