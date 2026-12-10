"""Forge (2.20.0) : quand la même demande revient, proposer d'en faire un skill.

La détection compare les premiers messages des conversations lancées depuis ClaudyBot (aucun modèle, aucun coût). Rien n'est
créé sans Monsieur : « Créer » ouvre une conversation avec la consigne prête, « Ignorer » ne repropose plus."""
import hashlib, re, time, unicodedata
from datetime import datetime
from core import common, redact

DAYS, MIN_TIMES, SAME = 30, 3, 0.6
STOP = set("le la les un une des de du au aux et ou a à en sur dans pour par avec sans ce cet cette ces mon ma mes ton ta tes son sa ses "
           "je tu il elle on nous vous ils me te se moi toi que qui quoi est sont fais fait faire peux peut stp svp merci the and for "
           "with this that please can you".split())


def _words(text):
    s = "".join(c for c in unicodedata.normalize("NFD", text.lower()) if not unicodedata.combining(c))
    return frozenset(w for w in re.findall(r"[a-z]{3,}", s) if w not in STOP)


def _ignored():
    return set(common.load_json(common.state("forge-ignored.json"), []) or [])


def remember(message, cwd, session=None):
    """Appelé au premier message d'une conversation : seul un extrait masqué est gardé."""
    m = " ".join(str(message or "").split())
    if len(m) < 25 or m.startswith(("/", "[")):
        return
    f = common.state("forge-log.jsonl")
    common.append_jsonl(f, {"ts": common.iso(), "t": time.time(), "m": redact.redact(m)[:300], "cwd": cwd, "session": session})
    if f.stat().st_size > 400_000:
        keep = common.read_jsonl(f, 500)
        f.unlink()
        for r in keep:
            common.append_jsonl(f, r)


def proposals():
    since = time.time() - DAYS * 86400
    groups = []
    for r in common.read_jsonl(common.state("forge-log.jsonl"), 600):
        if r.get("t", 0) < since:
            continue
        w = _words(r.get("m", ""))
        if len(w) < 3:
            continue
        for g in groups:
            if len(w & g["words"]) / len(w | g["words"]) >= SAME:
                g["items"].append(r)
                break
        else:
            groups.append({"words": w, "items": [r]})
    ignored, out = _ignored(), []
    for g in groups:
        if len(g["items"]) < MIN_TIMES:
            continue
        pid = hashlib.sha1(" ".join(sorted(g["words"])).encode()).hexdigest()[:12]
        if pid in ignored:
            continue
        last = g["items"][-1]
        out.append({"id": pid, "sample": last["m"], "count": len(g["items"]), "last": last["ts"], "cwd": last.get("cwd"),
                    "examples": list(dict.fromkeys(x["m"] for x in g["items"][-4:]))})
    return sorted(out, key=lambda x: -x["count"])[:5]


def ignore(pid):
    if not re.fullmatch(r"[0-9a-f]{12}", pid or ""):
        raise ValueError("proposition inconnue")
    common.save_json(common.state("forge-ignored.json"), sorted(_ignored() | {pid})[-200:])
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "forge-ignore", "target": pid, "undo": "retirer l'identifiant de state/forge-ignored.json"})
    return {"proposals": proposals()}
