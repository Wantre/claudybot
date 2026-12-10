"""Mêmes agents, mémoire et skills sur les PC appairés (2.21.0).
Comparaison à trois : ma version, celle du pair, et la dernière version commune (state/pcsync/<pair>.json).
- changé seulement chez le pair, ou nouveau chez lui : copié ici (l'ancien fichier va dans state/pcsync/avant/) ;
- changé seulement ici : rien ici, le pair le prendra ;
- changé des deux côtés : conflit, rien n'est écrasé, Monsieur choisit ;
- supprimé ici : pas recopié. Une suppression ne se propage jamais.
L'agent jamais porté, les secrets et les bases sont exclus. Transport : le relais authentifié entre PC."""
import base64, hashlib, json, os, pathlib, re, shutil, threading, time, urllib.parse
from core import common
from remote.server import replica

PEERS = lambda: {}
OPEN = None
CATS = {"agents": ("agents",), "memory": ("memory",), "skills": (".claude", "skills")}
MAX_FILE = 20_000_000
_lock = threading.Lock()


def _hd():
    from remote.server import pinsync
    return pinsync._hd()


def _base(cat):
    return common.p(*CATS[cat])


def _blocked_slugs():
    from remote.server import agenthome
    rx, out = common.import_block(), set()
    root = _base("agents")
    if root.is_dir():
        for d in root.iterdir():
            a = common.load_json(d / "agent.json", {}) or {}
            if d.is_dir() and (rx.search(d.name) or agenthome._blocked({"slug": d.name, "name": a.get("name", "")})):
                out.add(d.name)
    return out


def _skip(cat, rel, blocked):
    parts = rel.split("/")
    if replica.SKIP.search(rel) or rel.endswith(".tmp"):
        return True
    if cat == "agents" and (rel == "REGISTRY.md" or parts[0] in blocked or common.import_block().search(parts[0])):
        return True
    return False


def manifest():
    blocked = _blocked_slugs()
    out = {}
    for cat in CATS:
        base = _base(cat)
        files = {}
        if base.is_dir():
            for f in base.rglob("*"):
                if not f.is_file() or f.is_symlink():
                    continue
                rel = f.relative_to(base).as_posix()
                if _skip(cat, rel, blocked) or f.stat().st_size > MAX_FILE:
                    continue
                files[rel] = hashlib.sha256(f.read_bytes()).hexdigest()
        out[cat] = files
    return out


def _target(cat, rel):
    """Chemin local d'un fichier annoncé par un pair : jamais hors du dossier de sa catégorie."""
    parts = str(rel).split("/")
    if cat not in CATS or not rel or "\\" in rel or ":" in rel or any(p in ("", ".", "..") for p in parts) or _skip(cat, rel, _blocked_slugs()):
        raise ValueError("fichier refusé")
    base = _base(cat).resolve()
    t = base.joinpath(*parts).resolve()
    if base not in t.parents:
        raise ValueError("fichier refusé")
    return t


def read_file(cat, rel):
    t = _target(cat, rel)
    data = t.read_bytes()
    return {"data": base64.b64encode(data).decode(), "sha": hashlib.sha256(data).hexdigest()}


def _write(cat, rel, data, stamp):
    t = _target(cat, rel)
    if t.is_file():
        old = common.state("pcsync", "avant", stamp, cat, *rel.split("/"))
        old.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(t, old)
    t.parent.mkdir(parents=True, exist_ok=True)
    tmp = t.with_name(t.name + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, t)


def put(cat, rel, data_b64, expected):
    """Un pair impose le choix de Monsieur : seulement si mon fichier n'a pas bougé entre-temps."""
    t = _target(cat, rel)
    cur = hashlib.sha256(t.read_bytes()).hexdigest() if t.is_file() else None
    if cur != expected:
        raise ValueError("ce fichier a changé entre-temps")
    data = base64.b64decode(data_b64, validate=True)
    if hashlib.sha256(data).hexdigest() != cur:
        _write(cat, rel, data, time.strftime("%Y%m%d-%H%M%S"))
        _after({cat})
        _log("choix-reçu", cat=cat, rel=rel)
    _set_conflicts([c for c in _conflicts() if (c["cat"], c["rel"]) != (cat, rel)])   # tranché depuis l'autre PC
    return {"ok": True}


def _log(action, **kw):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "synchro-" + action, **kw,
                                                        "undo": "state/pcsync/avant/"})


def _after(cats):
    if "agents" in cats:
        try:
            from core import learn
            learn.registry()
        except Exception as e:
            common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "pcsync registry", "error": repr(e)[:200]})


def _peer_json(peer, path, body=None, timeout=40):
    r, _ = OPEN(peer, path, _hd(), data=json.dumps(body).encode() if body is not None else None,
                method="POST" if body is not None else "GET", timeout=timeout)
    d = json.loads(r.read() or b"{}")
    if getattr(r, "code", 200) >= 400:
        raise ValueError("ClaudyBot pas à jour sur ce PC" if r.code == 404 else d.get("error") or f"erreur {r.code}")
    return d


def _base_file(name):
    return common.state("pcsync", re.sub(r"[^\w.-]", "_", name) + ".json")


def _conflicts():
    return common.load_json(common.state("pcsync", "conflits.json"), []) or []


def _set_conflicts(items):
    common.save_json(common.state("pcsync", "conflits.json"), items)


def pull(name, apply=False):
    """Plan (apply=False) ou récupération depuis un pair."""
    peer = PEERS().get(name)
    if not peer:
        raise ValueError("PC inconnu")
    with _lock:
        theirs, mine = _peer_json(peer, "/api/peer/sync/manifest"), manifest()
        base = common.load_json(_base_file(name), {}) or {}
        plan = {"peer": name, "new": [], "updated": [], "conflicts": [], "same": 0, "mine_only": 0, "removed_here": 0}
        stamp = time.strftime("%Y%m%d-%H%M%S")
        conflicts = [c for c in _conflicts() if c["peer"] != name]
        for cat in CATS:
            for rel, sha in sorted((theirs.get(cat) or {}).items()):
                try:
                    _target(cat, rel)
                except ValueError:
                    continue
                key, my, old = f"{cat}/{rel}", mine[cat].get(rel), base.get(f"{cat}/{rel}")
                if my == sha:
                    plan["same"] += 1
                    base[key] = sha
                    continue
                if my is None:
                    kind = "new" if old != sha else "removed_here"
                elif my == old:
                    kind = "updated"
                elif sha == old:
                    kind = "mine_only"
                else:
                    kind = "conflicts"
                if kind in ("removed_here", "mine_only"):
                    plan[kind] += 1
                    continue
                plan[kind].append(key)
                if kind == "conflicts":
                    conflicts.append({"peer": name, "cat": cat, "rel": rel, "mine": my, "theirs": sha, "ts": common.iso()})
                elif apply:
                    got = _peer_json(peer, "/api/peer/sync/file?" + urllib.parse.urlencode({"cat": cat, "rel": rel}))
                    data = base64.b64decode(got["data"], validate=True)
                    if hashlib.sha256(data).hexdigest() != got["sha"]:
                        raise ValueError("fichier abîmé pendant le transfert")
                    _write(cat, rel, data, stamp)
                    base[key] = got["sha"]
        if apply:
            common.save_json(_base_file(name), base)
            _set_conflicts(conflicts)
            done = plan["new"] + plan["updated"]
            if done:
                _after({k.split("/")[0] for k in done})
                _log("reçue", peer=name, files=len(done))
            common.save_json(common.state("pcsync", "dernier.json"), {"ts": common.iso(), "peer": name, "received": len(done), "conflicts": len(plan["conflicts"])})
        return plan


def both(name):
    """Récupère chez le pair, puis lui demande de récupérer ici."""
    mine = pull(name, apply=True)
    theirs, error = None, None
    try:
        theirs = _peer_json(PEERS()[name], "/api/peer/sync/pull", {}, timeout=120)
    except Exception as e:
        error = str(e)
    return {"here": mine, "there": theirs, "error": error}


def pull_all():
    """Demandé par un pair : récupère chez tous mes pairs."""
    total = {"received": 0, "conflicts": 0}
    for name in PEERS():
        try:
            p = pull(name, apply=True)
            total["received"] += len(p["new"]) + len(p["updated"])
            total["conflicts"] += len(p["conflicts"])
        except Exception:
            pass
    return total


def resolve(name, cat, rel, keep):
    """keep = « mine » (ma version va chez le pair) ou « theirs » (la sienne vient ici)."""
    peer = PEERS().get(name)
    item = next((c for c in _conflicts() if (c["peer"], c["cat"], c["rel"]) == (name, cat, rel)), None)
    if not peer or not item or keep not in ("mine", "theirs"):
        raise ValueError("conflit introuvable : relancez la synchronisation")
    with _lock:
        if keep == "theirs":
            got = _peer_json(peer, "/api/peer/sync/file?" + urllib.parse.urlencode({"cat": cat, "rel": rel}))
            _write(cat, rel, base64.b64decode(got["data"], validate=True), time.strftime("%Y%m%d-%H%M%S"))
            sha = got["sha"]
            _after({cat})
            _peer_json(peer, "/api/peer/sync/put", {"cat": cat, "rel": rel, "data": got["data"], "expected": sha})   # clos là-bas aussi
        else:
            mine = read_file(cat, rel)
            _peer_json(peer, "/api/peer/sync/put", {"cat": cat, "rel": rel, "data": mine["data"], "expected": item["theirs"]})
            sha = mine["sha"]
        base = common.load_json(_base_file(name), {}) or {}
        base[f"{cat}/{rel}"] = sha
        common.save_json(_base_file(name), base)
        _set_conflicts([c for c in _conflicts() if (c["peer"], c["cat"], c["rel"]) != (name, cat, rel)])
        _log("choix", peer=name, cat=cat, rel=rel, keep=keep)
    return {"ok": True}


def status():
    return {"peers": sorted(PEERS()), "last": common.load_json(common.state("pcsync", "dernier.json"), None), "conflicts": _conflicts()}
