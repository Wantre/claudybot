"""Sauvegardes chiffrées croisées entre les PC (2.21.0).
Contenu : agents, mémoire, skills, routines, pages et configuration. Jamais de PIN, de sessions, de comptes ni de secrets.
Chiffrement AES-256-GCM ; la clé vient du « mot de secours » choisi par Monsieur (PBKDF2, 600 000 tours) et reste au
coffre Windows : le mot lui-même n'est gardé nulle part. Sans lui, personne ne peut relire une sauvegarde.
Une copie reste sur ce PC, une part chez chaque PC appairé (7 gardées). La restauration écrit dans un dossier à part :
rien de ce qui est en place n'est remplacé."""
import base64, hashlib, io, json, os, pathlib, re, shutil, threading, time, zipfile
from core import common, vault
from remote.server import cng, replica

PEERS = lambda: {}
OPEN = None
MAGIC, ITER, KEEP, PART = b"CBSB1", 600_000, 7, 3_000_000
MAX_TOTAL, MAX_BLOB = 600_000_000, 300_000_000
DIRS = ("agents", "memory", ".claude/skills", "routines", "state/pages")
FILES = ("state/agents-registry.json", "state/agent-sessions.json", "config/claudybot.local.json", "config/claudybot.config.json")
NAME = re.compile(r"^[\w.-]{1,64}_\d{8}-\d{6}\.cbsb$")
_lock = threading.Lock()


def _root():
    from remote.server import storage
    d = pathlib.Path(storage.path_for("backups")) / "chiffrees"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _derive(passphrase, salt):
    return hashlib.pbkdf2_hmac("sha256", str(passphrase).encode(), salt, ITER)


def _key():
    v = vault.get("BACKUP_KEY")
    if not v or ":" not in v:
        return None, None
    salt, key = v.split(":", 1)
    return bytes.fromhex(salt), bytes.fromhex(key)


def set_passphrase(passphrase):
    p = str(passphrase or "")
    if len(p) < 12:
        raise ValueError("12 caractères au moins (une petite phrase convient)")
    salt = os.urandom(16)
    vault.set_secret("BACKUP_KEY", salt.hex() + ":" + _derive(p, salt).hex())
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "sauvegarde-mot-de-secours", "undo": "en choisir un autre"})
    return status()


def _sources():
    root = common.root()
    for d in DIRS:
        base = root / d
        if base.is_dir():
            for f in base.rglob("*"):
                rel = f.relative_to(root).as_posix()
                if f.is_file() and not f.is_symlink() and not replica.SKIP.search(rel):
                    yield f, rel
    for name in FILES:
        f = root / name
        if f.is_file():
            yield f, name


def _list(folder):
    return sorted((f for f in folder.glob("*.cbsb") if NAME.match(f.name)), key=lambda f: f.name.rsplit("_", 1)[1], reverse=True) if folder.is_dir() else []


def _prune(folder):
    for f in _list(folder)[KEEP:]:   # copies que nous avons écrites nous-mêmes
        f.unlink()


def make(send=True):
    salt, key = _key()
    if not key:
        raise ValueError("choisissez d'abord un mot de secours")
    with _lock:
        buf, count, total = io.BytesIO(), 0, 0
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for f, rel in _sources():
                total += f.stat().st_size
                if total > MAX_TOTAL:
                    raise ValueError("sauvegarde trop grosse")
                z.write(f, rel)
                count += 1
        header = MAGIC + salt
        nonce, tag, ct = cng.seal(key, buf.getvalue(), header)
        blob = header + nonce + tag + ct
        name = f"{re.sub(r'[^A-Za-z0-9.-]', '-', common.hostname())[:40]}_{time.strftime('%Y%m%d-%H%M%S')}.cbsb"
        mine = _root() / "ce-pc"
        mine.mkdir(exist_ok=True)
        (mine / name).write_bytes(blob)
        _prune(mine)
        sent = _send(name, blob) if send else {}
        info = {"ts": common.iso(), "name": name, "files": count, "bytes": len(blob), "sent": sent}
        common.save_json(common.state("safebox.json"), {"last": info, "ts": time.time()})
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "sauvegarde", "name": name, "files": count, "undo": "rien à annuler"})
        return info


def _send(name, blob):
    from remote.server import pinsync
    out, digest = {}, hashlib.sha256(blob).hexdigest()
    parts = max(1, (len(blob) + PART - 1) // PART)
    for peer_name, peer in PEERS().items():
        try:
            for i in range(parts):
                body = {"source": common.hostname(), "name": name, "part": i, "parts": parts, "sha256": digest,
                        "data": base64.b64encode(blob[i * PART:(i + 1) * PART]).decode()}
                r, _ = OPEN(peer, "/api/peer/safebox", pinsync._hd(), data=json.dumps(body).encode(), method="POST", timeout=60)
                if getattr(r, "code", 200) >= 400:
                    raise ValueError("ClaudyBot pas à jour sur ce PC" if r.code == 404 else f"erreur {r.code}")
            out[peer_name] = "reçue"
        except Exception as e:
            out[peer_name] = str(e)[:120]
    return out


def receive(b):
    """Morceau d'une sauvegarde envoyée par un pair."""
    source = re.sub(r"[^A-Za-z0-9.-]", "-", str(b.get("source") or ""))[:64]
    name, part, parts = str(b.get("name") or ""), int(b.get("part", 0)), int(b.get("parts", 1))
    if not source.strip(".-") or not NAME.match(name) or not 0 <= part < parts <= MAX_BLOB // PART:
        raise ValueError("envoi refusé")
    folder = _root() / "recues" / source
    folder.mkdir(parents=True, exist_ok=True)
    tmp = folder / (name + ".part")
    data = base64.b64decode(str(b.get("data") or ""), validate=True)
    if part == 0:
        tmp.write_bytes(data)
    else:
        if not tmp.is_file() or tmp.stat().st_size + len(data) > MAX_BLOB:
            raise ValueError("envoi interrompu")
        with open(tmp, "ab") as f:
            f.write(data)
    if part == parts - 1:
        if hashlib.sha256(tmp.read_bytes()).hexdigest() != b.get("sha256"):
            tmp.unlink()
            raise ValueError("sauvegarde abîmée pendant le transfert")
        os.replace(tmp, folder / name)
        _prune(folder)
    return {"ok": True}


def listing():
    out = [{"name": f.name, "source": "", "bytes": f.stat().st_size} for f in _list(_root() / "ce-pc")]
    got = _root() / "recues"
    if got.is_dir():
        for d in sorted(got.iterdir()):
            out += [{"name": f.name, "source": d.name, "bytes": f.stat().st_size} for f in _list(d)]
    return out


def restore(name, source, passphrase):
    if not NAME.match(str(name)) or (source and not re.fullmatch(r"[A-Za-z0-9.-]{1,64}", source)) or source in (".", ".."):
        raise ValueError("sauvegarde inconnue")
    f = (_root() / "recues" / source if source else _root() / "ce-pc") / name
    if not f.is_file():
        raise ValueError("sauvegarde inconnue")
    blob = f.read_bytes()
    if blob[:5] != MAGIC or len(blob) < 49:
        raise ValueError("fichier de sauvegarde illisible")
    header, nonce, tag, ct = blob[:21], blob[21:33], blob[33:49], blob[49:]
    data = cng.unseal(_derive(passphrase, header[5:]), nonce, tag, ct, header)
    dest = common.state("restauration", time.strftime("%Y%m%d-%H%M%S"))
    count = 0
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for i in z.infolist():
            parts = i.filename.split("/")
            if i.filename.endswith("/") or "\\" in i.filename or ":" in i.filename or any(p in ("", "..") for p in parts):
                continue
            t = dest.joinpath(*parts)
            t.parent.mkdir(parents=True, exist_ok=True)
            t.write_bytes(z.read(i))
            count += 1
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "restauration", "name": name, "undo": f"supprimer {dest}"})
    return {"folder": str(dest), "files": count}


def status():
    st = common.load_json(common.state("safebox.json"), {}) or {}
    return {"ready": bool(_key()[1]), "last": st.get("last"), "items": listing(), "peers": sorted(PEERS())}


def tick():
    """Une sauvegarde par jour, dès qu'un mot de secours existe."""
    st = common.load_json(common.state("safebox.json"), {}) or {}
    if time.time() - (st.get("ts") or 0) < 86400 or not _key()[1]:
        return
    make()
