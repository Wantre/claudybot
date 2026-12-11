"""ClaudyBot storage: where projects, agent folders, conversation archive, imports and backups live on THIS PC.
- disks(): live list of fixed/removable volumes (letter, label, free, total, SSD/HDD/NVMe/USB) — nothing cached for long,
  a drive that disappears (W: unplugged) is simply absent, never an error.
- bench(): measures a disk (sequential write + small files) inside <disk>\\ClaudyBot\\.bench only, then deletes the files.
- suggest(): W: first when it exists (Monsieur's choice), otherwise the best disk by speed and free space, with a clear note.
- locations with a max size each; placement fills the preferred one and spills to the next when full.
- migrate(): copy a category to a new location, verify, flip the pointer; rollback flips it back (old copy untouched).
Nothing outside <disk>\\ClaudyBot is ever written; protected folders (never_modify) are never touched."""
import hashlib, json, os, pathlib, platform, re, secrets, shutil, subprocess, time
from core import common

FOLDER = "ClaudyBot"
CATEGORIES = {
    "projects":      {"label": "Projets locaux", "hot": True,  "desc": "Nouveaux projets créés depuis ClaudyBot"},
    "agents":        {"label": "Dossiers des agents", "hot": True, "desc": "Fichiers produits par chaque agent"},
    "conversations": {"label": "Archive des conversations", "hot": False, "desc": "Copie de toutes les conversations, tous comptes"},
    "memory":        {"label": "Mémoire (copie)", "hot": False, "desc": "Copie de la mémoire et des agents du pack"},
    "imports":       {"label": "Imports", "hot": False, "desc": "Exports Grok Bot / OpenBot importés"},
    "backups":       {"label": "Sauvegardes", "hot": False, "desc": "Sauvegardes avant chaque migration ou import"},
}
PREFERRED_LETTER = "W"   # défaut de ce pack ; surcharge : config "storage": {"preferred_drive": "D"} (null = aucun disque préféré)
def preferred_letter():
    v = (common.config().get("storage") or {}).get("preferred_drive", PREFERRED_LETTER)
    return (str(v).strip(":\\ ").upper()[:1] or None) if v else None
_disk_cache = {"t": 0, "v": None}

def _cfg_file():
    return common.state("claudybot-storage.json")

def cfg():
    c = common.load_json(_cfg_file(), None) or {}
    c.setdefault("locations", []); c.setdefault("assign", {}); c.setdefault("bench", {}); c.setdefault("migrations", [])
    return c

def save(c):
    common.save_json(_cfg_file(), c)

def machine():
    return common.hostname()

# ------------------------------------------------------------------ disks
_PS = r"""
$out=@()
foreach($v in Get-Volume | ?{ $_.DriveLetter -and ($_.DriveType -eq 'Fixed' -or $_.DriveType -eq 'Removable') }){
  $m=''; $b=''; $fn=''
  try { $d = Get-Partition -DriveLetter $v.DriveLetter -ea Stop | Get-Disk -ea Stop
        $pd = Get-PhysicalDisk -ea Stop | ?{ $_.DeviceId -eq [string]$d.Number } | select -first 1
        $m=[string]$pd.MediaType; $b=[string]$pd.BusType; $fn=[string]$pd.FriendlyName } catch {}
  $out += [pscustomobject]@{letter=[string]$v.DriveLetter; label=$v.FileSystemLabel; fs=$v.FileSystem; type=[string]$v.DriveType;
          total=[int64]$v.Size; free=[int64]$v.SizeRemaining; media=$m; bus=$b; model=$fn}
}
$out | ConvertTo-Json -Compress
"""

def disks(force=False):
    if not force and _disk_cache["v"] is not None and time.time() - _disk_cache["t"] < 20:
        return _disk_cache["v"]
    out = []
    if os.environ.get("CLAUDYBOT_TEST_DISKS"):
        out = json.loads(os.environ["CLAUDYBOT_TEST_DISKS"])
    elif os.name == "nt":
        try:
            cp = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" + _PS], capture_output=True, text=True, encoding="utf-8", errors="replace",
                                timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            j = json.loads(cp.stdout or "[]")
            out = j if isinstance(j, list) else [j]
        except Exception:
            out = []
        if not out:   # fallback without PowerShell storage cmdlets
            for L in "CDEFGHIJKLMNOPQRSTUVWXYZ":
                r = f"{L}:\\"
                if os.path.exists(r):
                    try:
                        u = shutil.disk_usage(r); out.append({"letter": L, "label": "", "total": u.total, "free": u.free, "media": "", "bus": "", "type": "Fixed"})
                    except OSError:
                        pass
    else:
        seen = set()
        for line in open("/proc/mounts", encoding="utf-8", errors="replace"):
            dev, mnt, fs = line.split()[:3]
            if not dev.startswith("/dev/") or fs in ("squashfs", "tmpfs") or mnt in seen:
                continue
            seen.add(mnt)
            try:
                u = shutil.disk_usage(mnt)
            except OSError:
                continue
            out.append({"letter": None, "path": mnt, "label": mnt, "total": u.total, "free": u.free, "media": "", "bus": "", "type": "Fixed"})
    pl = preferred_letter()
    for d in out:
        d["root"] = d.get("path") or f"{d['letter']}:\\"
        d["kind"] = _kind(d)
        b = cfg()["bench"].get(d["root"])
        d["bench"] = b
        d["preferred"] = bool(pl) and (d.get("letter") or "").upper() == pl
        d["claudybot_dir"] = str(pathlib.Path(d["root"]) / FOLDER)
        d["system"] = (d.get("letter") or "").upper() == (os.environ.get("SystemDrive", "C:")[:1].upper())
    _disk_cache.update(t=time.time(), v=out)
    return out

def _kind(d):
    bus, media = (d.get("bus") or "").upper(), (d.get("media") or "").upper()
    if bus == "NVME":
        return "NVMe"
    if bus == "USB" or d.get("type") == "Removable":
        return "USB"
    if media == "SSD":
        return "SSD"
    if media == "HDD":
        return "HDD"
    return "inconnu"

KIND_SPEED = {"NVMe": 2000, "SSD": 450, "HDD": 120, "USB": 90, "inconnu": 150}   # MB/s guesses until measured

# ------------------------------------------------------------------ benchmark (inside <disk>\ClaudyBot\.bench only)
def bench(root, mb=48):
    d = pathlib.Path(root) / FOLDER / ".bench"
    d.mkdir(parents=True, exist_ok=True)
    f = d / f"seq-{secrets.token_hex(3)}.bin"; chunk = os.urandom(1024 * 1024)
    try:
        t = time.perf_counter()
        with open(f, "wb", buffering=0) as h:
            for _ in range(mb):
                h.write(chunk)
            os.fsync(h.fileno())
        w = mb / max(1e-6, time.perf_counter() - t)
        t = time.perf_counter()
        with open(f, "rb", buffering=0) as h:
            while h.read(4 * 1024 * 1024):
                pass
        r = mb / max(1e-6, time.perf_counter() - t)
        small = d / "small"; small.mkdir(exist_ok=True); blob = os.urandom(4096)
        t = time.perf_counter()
        for i in range(150):
            with open(small / f"{i}.bin", "wb") as h:
                h.write(blob); h.flush(); os.fsync(h.fileno())
        iops = 150 / max(1e-6, time.perf_counter() - t)
    finally:
        try:
            f.unlink()
        except OSError:
            pass
        shutil.rmtree(d, ignore_errors=True)
    res = {"write_mbs": round(w), "read_mbs": round(r), "small_files_s": round(iops), "at": common.iso(), "mb": mb,
           "note": "lecture possiblement en cache Windows" if r > 4 * w else None}
    c = cfg(); c["bench"][str(root)] = res; save(c); _disk_cache["t"] = 0
    return res

# ------------------------------------------------------------------ suggestion & placement
def _speed(d):
    b = d.get("bench") or {}
    return b.get("write_mbs") or KIND_SPEED.get(d["kind"], 150)

def score(d, hot):
    free_gb = d["free"] / 1e9
    if free_gb < 5:
        return -1
    sp = _speed(d)
    s = (min(sp, 3000) / 30 if hot else min(sp, 3000) / 150) + (min(free_gb, 2000) / 20 if not hot else min(free_gb, 500) / 50)
    if d.get("preferred"):
        s += 1000   # Monsieur: « tout sera sur mon disque W: »
    if hot and d["kind"] == "USB":
        s -= 15
    return round(s, 1)

def suggest():
    ds = disks()
    out = {"machine": machine(), "preferred_present": any(d["preferred"] for d in ds), "categories": {}}
    for cat, meta in CATEGORIES.items():
        ranked = sorted(((score(d, meta["hot"]), d) for d in ds), key=lambda x: -x[0])
        best = next((d for s, d in ranked if s >= 0), None)
        why = []
        if best:
            if best["preferred"]:
                why.append(f"disque {best['letter']}: choisi par vous")
            why.append(f"{best['kind']}, ~{_speed(best)} Mo/s{' (mesuré)' if best.get('bench') else ' (estimé)'}, {best['free'] / 1e9:.0f} Go libres")
            if meta["hot"] and best["kind"] in ("USB", "HDD"):
                alt = next((d for s, d in ranked if d is not best and d["kind"] in ("NVMe", "SSD") and s >= 0), None)
                if alt:
                    why.append(f"plus rapide possible : {alt['root']} ({alt['kind']})")
        pl = preferred_letter()
        note = None if out["preferred_present"] or not pl else f"{pl}: absent sur ce PC pour l'instant : meilleur disque disponible proposé. Dès que {pl}: revient, ClaudyBot le propose."
        out["categories"][cat] = {"label": meta["label"], "root": best["root"] if best else str(common.root()), "why": why, "note": note,
                                  "ranking": [{"root": d["root"], "score": s, "kind": d["kind"]} for s, d in ranked]}
    return out

def _loc_ok(loc):
    if loc.get("machine") and loc["machine"] != machine():
        return False
    try:
        return pathlib.Path(loc["path"]).anchor and os.path.exists(pathlib.Path(loc["path"]).anchor)
    except OSError:
        return False

def dir_size(p):
    n = 0
    for root, _, files in os.walk(p):
        for f in files:
            try:
                n += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return n

def path_for(cat, ensure=True):
    """Folder for a category on this PC. Never fails: assigned location -> W:\\ClaudyBot -> best disk -> ClaudyBot install."""
    c = cfg(); loc_id = c["assign"].get(cat)
    locs = {l["id"]: l for l in c["locations"]}
    cands = []
    if loc_id in locs:
        cands.append(locs[loc_id])
    cands += [l for l in c["locations"] if l["id"] != loc_id and cat in (l.get("roles") or list(CATEGORIES))]
    for l in cands:
        if not _loc_ok(l):
            continue
        mx = l.get("max_gb")
        if mx and dir_size(l["path"]) / 1e9 >= mx:
            continue   # full: spill to the next location
        p = pathlib.Path(l["path"]) / cat
        if ensure:
            p.mkdir(parents=True, exist_ok=True)
        return p
    s = suggest()["categories"][cat]["root"]
    p = (pathlib.Path(s) / FOLDER / cat) if s != str(common.root()) else common.root() / "data" / cat
    if ensure:
        try:
            p.mkdir(parents=True, exist_ok=True)
        except OSError:
            p = common.root() / "data" / cat; p.mkdir(parents=True, exist_ok=True)
    return p

def add_location(path, max_gb=None, roles=None, label=None):
    p = pathlib.Path(path)
    if p.name != FOLDER:
        p = p / FOLDER   # always our own folder, never the root of a disk
    ro = next((n for n in common.never_modify() if n and n.lower() in str(p).lower()), None)
    if ro:
        raise ValueError(f"{ro} est en lecture seule : emplacement refusé")
    if not os.path.exists(p.anchor):
        raise ValueError("disque absent")
    c = cfg()
    for l in c["locations"]:
        if l["path"].lower() == str(p).lower() and l.get("machine") == machine():
            l.update(max_gb=max_gb, roles=roles or l.get("roles"), label=label or l.get("label")); save(c); return l
    p.mkdir(parents=True, exist_ok=True)
    l = {"id": "loc-" + secrets.token_hex(3), "machine": machine(), "path": str(p), "max_gb": max_gb, "roles": roles or list(CATEGORIES),
         "label": label or str(p), "created": common.iso()}
    c["locations"].append(l); save(c)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "storage-location-add", "id": l["id"], "path": l["path"],
                                                        "undo": f"supprimer l'emplacement {l['id']} (le dossier reste)"})
    return l

def remove_location(lid):
    c = cfg()
    if any(v == lid for v in c["assign"].values()):
        raise ValueError("emplacement encore utilisé : déplacez d'abord ses catégories")
    c["locations"] = [l for l in c["locations"] if l["id"] != lid]; save(c)
    return {"ok": True}

def status():
    c = cfg(); out = []
    for l in c["locations"]:
        ok = _loc_ok(l)
        used = dir_size(l["path"]) if ok and os.path.exists(l["path"]) else None
        out.append(dict(l, online=ok, used=used, pct=round(100 * used / (l["max_gb"] * 1e9), 1) if (used is not None and l.get("max_gb")) else None))
    return {"machine": machine(), "locations": out, "assign": c["assign"],
            "paths": {k: str(path_for(k, ensure=False)) for k in CATEGORIES}, "categories": CATEGORIES,
            "migrations": c["migrations"][-20:]}

# ------------------------------------------------------------------ migration with rollback
def _hash(f):
    h = hashlib.sha256()
    with open(f, "rb") as x:
        for b in iter(lambda: x.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()

def migrate(cat, loc_id, dry=True):
    if cat not in CATEGORIES:
        raise ValueError("catégorie inconnue")
    c = cfg(); loc = next((l for l in c["locations"] if l["id"] == loc_id), None)
    if not loc or not _loc_ok(loc):
        raise ValueError("emplacement absent sur ce PC")
    src = path_for(cat, ensure=False); dst = pathlib.Path(loc["path"]) / cat
    same = (src.exists() and dst.exists() and src.resolve() == dst.resolve()) or str(src) == str(dst)
    if same:
        return {"dry": dry, "files": 0, "bytes": 0, "note": "déjà à cet emplacement"}
    files = [p for p in src.rglob("*") if p.is_file()] if src.exists() else []
    total = sum(p.stat().st_size for p in files)
    free = shutil.disk_usage(pathlib.Path(loc["path"]).anchor).free
    res = {"category": cat, "from": str(src), "to": str(dst), "files": len(files), "bytes": total, "dry": dry, "fits": total < free * 0.9}
    if loc.get("max_gb") and (dir_size(loc["path"]) + total) / 1e9 > loc["max_gb"]:
        res["fits"] = False; res["note"] = "dépasse le maximum fixé pour cet emplacement"
    if dry or not res["fits"]:
        return res
    copied = 0
    for f in files:
        t = dst / f.relative_to(src); t.parent.mkdir(parents=True, exist_ok=True)
        if not t.exists() or t.stat().st_size != f.stat().st_size:
            shutil.copy2(f, t)
        if _hash(f) != _hash(t):
            raise OSError(f"vérification échouée : {f.name}")
        copied += 1
    mig = {"id": "mig-" + secrets.token_hex(3), "ts": common.iso(), "category": cat, "from": str(src), "to": str(dst),
           "prev_assign": c["assign"].get(cat), "files": copied, "bytes": total}
    c["assign"][cat] = loc_id; c["migrations"].append(mig); save(c)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": mig["ts"], "action": "storage-migrate", **mig,
                                                        "undo": f"POST /api/storage/rollback {{\"id\":\"{mig['id']}\"}} (l'ancienne copie est intacte)"})
    return dict(res, migration=mig["id"], copied=copied)

def rollback(mig_id):
    c = cfg(); m = next((x for x in c["migrations"] if x["id"] == mig_id), None)
    if not m:
        raise KeyError("migration inconnue")
    if m["prev_assign"]:
        c["assign"][m["category"]] = m["prev_assign"]
    else:
        c["assign"].pop(m["category"], None)
    m["rolled_back"] = common.iso(); save(c)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "storage-rollback", "id": mig_id})
    return {"ok": True, "category": m["category"], "back_to": m["from"], "note": "la copie au nouvel emplacement est conservée (rien supprimé)"}

# ------------------------------------------------------------------ conversation archive (all accounts)
def archive_conversations():
    """Copy every transcript of every account into the archive (only new / grown files). Survives any account change,
    including a different account signed in to the official Claude app."""
    from remote.server import accounts
    dst = path_for("conversations"); n = b = 0
    for a in accounts.load()["accounts"]:
        base = accounts.home(a) / "projects"
        for f in base.glob("*/*.jsonl") if base.exists() else []:
            t = dst / f.parent.name / f.name
            try:
                if not t.exists() or f.stat().st_size > t.stat().st_size:
                    t.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(f, t); n += 1; b += f.stat().st_size
            except OSError:
                continue
    common.save_json(common.state("claudybot-archive.json"), {"ts": common.iso(), "copied": n, "bytes": b, "to": str(dst)})
    return {"copied": n, "bytes": b, "to": str(dst)}
