"""Conversations des agents synchronisées entre les PC de Monsieur (toutes les 5 min, ou à la demande).
Chaque PC va chercher chez ses pairs les conversations d'agents qu'il n'a pas, ou qui ont avancé là-bas, et les range dans le
dossier du même agent ici : on peut continuer la même conversation (même identifiant, même contexte) sur l'un ou l'autre PC.
Règles : seulement des conversations d'agents (jamais l'agent bloqué) ; une copie locale n'est complétée que si elle est le
début exact de celle du pair (sinon : « divergente », rien n'est touché) ; l'ancienne version est gardée dans
state/convsync/backup/ ; journal state/convsync.jsonl + changes.jsonl."""
import json, pathlib, re, threading, time, urllib.parse
from core import common
from remote.server import sessions, agenthome

PEERS = lambda: {}   # branchés par server.py
OPEN = None
MAX = 60_000_000
_last = {"ts": None, "report": None}
_lock = threading.Lock()

def _hd():
    from remote.server import pinsync
    return pinsync._hd()

def _uuids(lines):
    """Empreinte de chaque message : son uuid (Claude Code), sinon type + heure + contenu (sans le dossier, propre à chaque PC)."""
    import hashlib
    out = []
    for l in lines:
        try:
            o = json.loads(l)
        except ValueError:
            continue
        if o.get("uuid"):
            out.append(o["uuid"])
        elif o.get("type") in ("user", "assistant"):
            out.append(hashlib.sha1(json.dumps([o.get("type"), o.get("timestamp"), o.get("message")], sort_keys=True, ensure_ascii=False).encode()).hexdigest())
    return out

def sig(sid):
    """Empreinte courte de la fin d'une conversation (les derniers messages) : égale des deux côtés = rien à copier."""
    import hashlib
    f = sessions.find_file(sid)
    if not f:
        return None
    with open(f, "rb") as fh:
        fh.seek(max(0, f.stat().st_size - 65536)); tail = fh.read().decode("utf-8", "replace").splitlines()[1:]
    u = _uuids(tail)
    return hashlib.sha1("|".join(u[-5:]).encode()).hexdigest()[:16] if u else None

def export(sid):
    f = sessions.find_file(sid)
    if not f or f.stat().st_size > MAX:
        return None
    text = f.read_text(encoding="utf-8", errors="replace")
    cwd = None
    for l in text.splitlines():
        try:
            cwd = json.loads(l).get("cwd")
        except ValueError:
            continue
        if cwd:
            break
    slug = agenthome._cwd_slug(cwd) or (agenthome._index().get(sid) if hasattr(agenthome, "_index") else None)
    return {"id": sid, "slug": slug, "cwd": cwd, "jsonl": text, "mtime": f.stat().st_mtime}

def install(d, source):
    sid, slug = d.get("id"), d.get("slug")
    if not sid or not slug or not agenthome.SLUG.match(slug) or agenthome._blocked({"slug": slug}):
        return "ignorée"
    if not sessions.find_file(sid) and not all(c.isalnum() or c in "-_" for c in sid):
        return "ignorée"
    return _place(d, source, agenthome.agent_cwd(slug, create=True), slug)

def install_at(d, source, cwd, slug=None):
    """2.30 : une conversation de n'importe quel dossier qui change de PC (Claude y continue) : rangée dans `cwd`, le dossier de ce PC.
    Même prudence qu'une synchro : une copie ici n'est complétée que si elle est le début exact de l'arrivante, sinon « divergente »."""
    sid = str(d.get("id") or "")
    if not sid or not all(c.isalnum() or c in "-_" for c in sid) or not cwd:
        return "ignorée"
    return _place(d, source, pathlib.Path(cwd), slug, exact=True)

def _place(d, source, cwd, slug, exact=False):
    sid = d.get("id")
    new_lines = []
    for l in (d.get("jsonl") or "").splitlines():
        try:
            o = json.loads(l)
        except ValueError:
            continue
        if "cwd" in o:
            o["cwd"] = str(cwd)
        new_lines.append(json.dumps(o, ensure_ascii=False))
    if not new_lines:
        return "vide"
    f = sessions.find_file(sid)
    target = sessions.claude_home() / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(cwd)) / f"{sid}.jsonl"
    if exact and f and f != target:
        if target.exists():
            f = target
        else:   # déjà ici mais rangée dans un autre dossier : on la range là où le tour reprend (ancienne copie sauvegardée), puis on compare
            bk0 = common.state("convsync", "backup", time.strftime("%Y%m%d-%H%M%S"), f"{sid}.jsonl")
            bk0.parent.mkdir(parents=True, exist_ok=True); bk0.write_bytes(f.read_bytes())
            moved = []
            for l in f.read_text(encoding="utf-8", errors="replace").splitlines():
                try:
                    o = json.loads(l)
                except ValueError:
                    continue
                if "cwd" in o:
                    o["cwd"] = str(cwd)
                moved.append(json.dumps(o, ensure_ascii=False))
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp0 = target.with_name(target.name + ".claudy-tmp"); tmp0.write_text("\n".join(moved) + "\n", encoding="utf-8"); tmp0.replace(target)
            try:
                f.unlink()
            except OSError:
                pass
            common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "convsync-move", "id": sid, "from": str(f), "to": str(target),
                                "undo": f"recopier {bk0} sur {f}"})
            f = target
    if f:
        old = f.read_text(encoding="utf-8", errors="replace").splitlines()
        ou, nu = _uuids(old), _uuids(new_lines)
        if nu == ou:
            return "à jour"
        if len(nu) < len(ou) and ou[:len(nu)] == nu:
            return "plus avancée ici"
        if nu[:len(ou)] != ou:
            common.append_jsonl(common.state("convsync.jsonl"), {"ts": common.iso(), "id": sid, "slug": slug, "from": source, "result": "divergente"})
            return "divergente"
        bk = common.state("convsync", "backup", time.strftime("%Y%m%d-%H%M%S"), f"{sid}.jsonl")
        bk.parent.mkdir(parents=True, exist_ok=True); bk.write_bytes(f.read_bytes())
        dst, what = f, "complétée"
    else:
        dst = target; bk = None; what = "ajoutée"
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".claudy-tmp"); tmp.write_text("\n".join(new_lines) + "\n", encoding="utf-8"); tmp.replace(dst)
    if slug:
        agenthome.link(sid, slug)
    rec = {"ts": common.iso(), "id": sid, "slug": slug, "from": source, "result": what, "backup": str(bk) if bk else None}
    common.append_jsonl(common.state("convsync.jsonl"), rec)
    common.append_jsonl(common.state("changes.jsonl"), {**rec, "action": "convsync",
                        "undo": f"recopier {bk} sur {dst}" if bk else f"supprimer {dst}"})
    return what

import base64, re
SKIP = re.compile(r"(^|/)(\.git|__pycache__|node_modules|\.env(\..*)?|.*\.(pem|key|pfx|kdbx|sqlite|db))(/|$)", re.I)

def agent_export(slug):
    """Fichiers d'un agent (dossier + sous-agent Claude Code), pour un pair qui ne les a pas encore."""
    if not agenthome.SLUG.match(slug or "") or agenthome._blocked({"slug": slug}):
        return None
    base = agenthome.agents_root() / slug
    if not (base / "agent.json").exists():
        return None
    files, total = {}, 0
    for f in sorted(base.rglob("*")):
        rel = f.relative_to(base).as_posix()
        if not f.is_file() or SKIP.search(rel) or f.stat().st_size > 2_000_000:
            continue
        total += f.stat().st_size
        if total > 20_000_000:
            break
        files["agents/" + slug + "/" + rel] = base64.b64encode(f.read_bytes()).decode()
    sub = common.p("core", "claude-agents", f"{slug}.md")
    if sub.exists():
        files[f"core/claude-agents/{slug}.md"] = base64.b64encode(sub.read_bytes()).decode()
    return {"slug": slug, "files": files}

def agent_install(d, source):
    """Ajoute seulement les fichiers absents ici (jamais d'écrasement : les retouches de chaque PC sont gardées)."""
    slug = d.get("slug") or ""
    if not agenthome.SLUG.match(slug) or agenthome._blocked({"slug": slug}):
        return 0
    root = common.root().resolve(); n = 0
    for rel, b64 in (d.get("files") or {}).items():
        if not (rel.startswith(f"agents/{slug}/") or rel == f"core/claude-agents/{slug}.md") or ".." in rel or SKIP.search(rel):
            continue
        dst = (root / rel).resolve()
        if root not in dst.parents or dst.exists():
            continue
        dst.parent.mkdir(parents=True, exist_ok=True); dst.write_bytes(base64.b64decode(b64)); n += 1
    if n:
        rec = {"ts": common.iso(), "agent": slug, "from": source, "files": n}
        common.append_jsonl(common.state("convsync.jsonl"), {**rec, "result": "agent copié"})
        common.append_jsonl(common.state("changes.jsonl"), {**rec, "action": "agent-sync", "undo": f"supprimer les fichiers ajoutés de agents/{slug}"})
    return n

def _get(peer, path):
    r, _ = OPEN(peer, path, _hd(), timeout=60)
    if getattr(r, "code", 200) >= 400:
        raise OSError(f"HTTP {r.code}")
    return json.loads(r.read() or b"{}")

def pull(only=None):
    """Va chercher chez chaque pair les conversations d'agents nouvelles ou plus avancées."""
    with _lock:
        rep = {}
        for name, peer in PEERS().items():
            if only and name != only:
                continue
            res = {}
            try:
                home = _get(peer, "/api/home")
                every = [a for sec in home.get("sections") or [] for a in sec.get("agents") or []] + ([home["hero"]] if home.get("hero") else [])
                for a in every:
                    n = agent_install(_get(peer, f"/api/home/agent/{urllib.parse.quote(a['slug'])}/export"), name)
                    if n:
                        res["fichiers d'agent ajoutés"] = res.get("fichiers d'agent ajoutés", 0) + n
                    if True:
                        if not a.get("conversations"):
                            continue
                        det = _get(peer, f"/api/home/agent/{urllib.parse.quote(a['slug'])}")
                        for c in det.get("conversations") or []:
                            f = sessions.find_file(c["id"])
                            if f and c.get("sig") and sig(c["id"]) == c["sig"]:
                                res["à jour"] = res.get("à jour", 0) + 1; continue
                            d = _get(peer, f"/api/session/{urllib.parse.quote(c['id'])}/export")
                            d["slug"] = d.get("slug") or a["slug"]
                            r = install(d, name); res[r] = res.get(r, 0) + 1
            except Exception as e:
                res["erreur"] = f"{type(e).__name__}: {str(e)[:120]}"
            rep[name] = res
        _last.update(ts=common.iso(), report=rep)
        return rep

def _ts(iso):
    import datetime as dt
    try:
        return dt.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0

def status():
    return {**_last, "recent": common.read_jsonl(common.state("convsync.jsonl"))[-30:]}

def loop():
    time.sleep(20)
    while True:
        if not common.config().get("remote", {}).get("convsync_off"):
            try:
                pull()
            except Exception:
                pass
        time.sleep(300)
