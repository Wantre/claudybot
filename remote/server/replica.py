"""Copie croisée entre PC (stockage multi-machines) : ce PC envoie ses agents, sa mémoire, ses skills actifs et l'archive des
conversations à un PC pair, qui les range dans <disque>\\ClaudyBot\\replicas\\<PC source>\\<catégorie>\\ (jamais ailleurs).
Seuls les fichiers nouveaux ou modifiés partent (manifeste SHA-256) ; chaque fichier remplacé chez le pair est d'abord mis de côté
dans replicas\\<source>\\.prev\\<horodatage>\\ ; rien n'est jamais supprimé chez le pair. Transport : le relais authentifié
existant entre PC (jeton de pair au coffre), par lots de ~6 Mo. Journal : state/replica.jsonl + changes.jsonl des deux côtés."""
import base64, hashlib, json, os, pathlib, re, time
from core import common

CATS = {"agents": lambda: common.p("agents"), "memory": lambda: common.p("memory"), "skills": lambda: common.p(".claude", "skills"),
        "conversations": lambda: __import__("remote.server.storage", fromlist=["path_for"]).path_for("conversations", ensure=False)}
SKIP = re.compile(r"(^|/)(\.git|__pycache__|node_modules|[^/]*\.env(\.[^/]*)?|[^/]*credentials[^/]*\.json|id_(rsa|ed25519|ecdsa)|[^/]*\.(pem|key|pfx|p12|jks|keystore|kdbx|sqlite|db))(/|$)", re.I)
BATCH = 6_000_000
SRC = re.compile(r"^[\w.-]{1,64}$")

def _sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()

def manifest(cat):
    base = CATS[cat]()
    out = {}
    if not base or not pathlib.Path(base).exists():
        return out
    for f in pathlib.Path(base).rglob("*"):
        if f.is_file():
            rel = f.relative_to(base).as_posix()
            if SKIP.search(rel) or f.stat().st_size > 200_000_000:
                continue
            out[rel] = [_sha(f), f.stat().st_size]
    return out

# ------------------------------------------------------------------ côté receveur
def replicas_root():
    from remote.server import storage
    return storage.path_for("backups").parent / "replicas"

def _dest(source, cat):
    if not SRC.match(source or "") or cat not in CATS:
        raise ValueError("source ou catégorie invalide")
    return replicas_root() / source / cat

def _safe_rel(rel):
    p = pathlib.PurePosixPath(rel)
    if not rel or p.is_absolute() or ".." in p.parts or re.match(r"^[A-Za-z]:", rel) or SKIP.search(rel):
        raise ValueError("chemin refusé : " + rel[:80])
    return p

def need(source, cat, man):
    d = _dest(source, cat); want = []
    for rel, (sha, size) in list(man.items())[:200000]:
        _safe_rel(rel)
        t = d / rel
        if not t.exists() or t.stat().st_size != size or _sha(t) != sha:
            want.append(rel)
    return {"need": want, "dest": str(d)}

def put(source, cat, files, batch_ts):
    d = _dest(source, cat); n = b = 0; prev = 0
    if not re.match(r"^\d{8}-\d{6}$", batch_ts or ""):
        raise ValueError("lot invalide")
    for it in files:
        rel = _safe_rel(it["rel"]); raw = base64.b64decode(it["data"])
        if hashlib.sha256(raw).hexdigest() != it["sha"]:
            raise ValueError("empreinte invalide : " + it["rel"][:80])
        t = d / rel
        t.parent.mkdir(parents=True, exist_ok=True)
        if t.exists():
            keep = replicas_root() / source / ".prev" / batch_ts / cat / rel
            keep.parent.mkdir(parents=True, exist_ok=True); os.replace(t, keep); prev += 1
        tmp = t.with_name(t.name + ".cbtmp"); tmp.write_bytes(raw); os.replace(tmp, t)
        n += 1; b += len(raw)
    return {"written": n, "bytes": b, "kept_previous": prev}

def commit(source, cat, batch_ts, stats):
    d = _dest(source, cat); d.mkdir(parents=True, exist_ok=True)
    rec = {"ts": common.iso(), "source": source, "category": cat, "batch": batch_ts, **stats, "dest": str(d)}
    common.append_jsonl(common.state("replica.jsonl"), dict(rec, side="reçu"))
    common.append_jsonl(common.state("changes.jsonl"), {"ts": rec["ts"], "action": "replica-receive", "source": source, "category": cat,
                        "dest": str(d), "undo": f"supprimer {d} (copie seule) ; anciennes versions dans replicas\\{source}\\.prev\\{batch_ts}"})
    common.save_json(d.parent / f"{cat}.last.json", rec)
    return rec

def received():
    r = replicas_root()
    out = []
    if r.exists():
        for s in sorted(r.iterdir()):
            if s.is_dir():
                for f in sorted(s.glob("*.last.json")):
                    out.append(common.load_json(f, {}))
    return out

# ------------------------------------------------------------------ côté émetteur
def _post(srv, peer, path, body, timeout=120):
    from core import vault
    hd = {"Content-Type": "application/json", "X-CBR": "1", "X-CBR-Login": (srv.rcfg().get("allowed_logins") or [""])[0]}
    tok = vault.get("REMOTE_PROXY_TOKEN")
    if tok:
        hd["X-CBR-Proxy-Token"] = tok
    r, _ = srv.peer_open(peer, path, hd, data=json.dumps(body).encode(), method="POST", timeout=timeout)
    code = getattr(r, "status", None) or getattr(r, "code", 0)
    d = json.loads(r.read() or b"{}")
    if code >= 400:
        raise OSError(f"{peer['name']} : {d.get('error') or code}")
    return d

def send(srv, peer_name, cats=None, dry=False, progress=None):
    """srv : module du serveur en cours (peers, me_name, peer_open, rcfg) — passé par la route, jamais réimporté."""
    peer = srv.peers().get(peer_name)
    if not peer:
        raise KeyError("PC pair inconnu")
    me = srv.me_name(); ts = time.strftime("%Y%m%d-%H%M%S"); report = {"peer": peer_name, "source": me, "batch": ts, "dry": dry, "categories": {}}
    for cat in cats or list(CATS):
        if cat not in CATS:
            raise ValueError("catégorie inconnue : " + cat)
        man = manifest(cat)
        nd = _post(srv, peer, "/api/storage/replica/need", {"source": me, "category": cat, "manifest": man})
        want = nd["need"]; base = CATS[cat]()
        st = {"files": len(man), "to_send": len(want), "bytes_to_send": sum(man[r][1] for r in want if r in man), "dest": nd.get("dest")}
        if not dry and want:
            batch, size, sent, kept = [], 0, 0, 0
            def flush():
                nonlocal batch, size, sent, kept
                if batch:
                    r = _post(srv, peer, "/api/storage/replica/put", {"source": me, "category": cat, "batch": ts, "files": batch}, timeout=300)
                    sent += r["written"]; kept += r["kept_previous"]; batch, size = [], 0
                    if progress: progress(cat, sent, len(want))
            for rel in want:
                raw = (pathlib.Path(base) / rel).read_bytes()
                if size + len(raw) > BATCH:
                    flush()
                batch.append({"rel": rel, "sha": hashlib.sha256(raw).hexdigest(), "data": base64.b64encode(raw).decode()}); size += len(raw)
            flush()
            st.update(sent=sent, kept_previous=kept)
            _post(srv, peer, "/api/storage/replica/commit", {"source": me, "category": cat, "batch": ts, "stats": {"files": len(man), "sent": sent, "kept_previous": kept}})
        report["categories"][cat] = st
    if not dry:
        common.append_jsonl(common.state("replica.jsonl"), dict(report, ts=common.iso(), side="envoyé"))
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "replica-send", "peer": peer_name, "batch": ts,
                            "undo": f"sur {peer_name} : supprimer replicas\\{me} (copie seule)"})
    return report

def history(n=30):
    return list(common.read_jsonl(common.state("replica.jsonl")))[-n:]
