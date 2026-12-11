"""Gestion des conversations (2.24.0), comme le menu de l'application Claude : épingler, non lu, archiver, ranger dans une section,
copier en Markdown, mettre à la corbeille (et restaurer), empêcher la mise en veille du PC.

Épingles, archives, sections et « non lu » sont gardés par le PC auquel l'application est reliée : le téléphone et le PC voient la même chose.
La corbeille déplace le fichier de la conversation, sur le PC qui la possède ; rien n'est effacé."""
import json, os, re, shutil, threading, time
from core import common, redact
from remote.server import sessions

SID = re.compile(r"^[\w-]{8,80}$")
FLAGS = ("pinned", "archived", "unread", "section", "style")
STYLES = ("Explanatory", "Learning")
# 2.29 : réglages propres à chaque conversation (modèle ou Auto, mode renforcé, effort de réflexion), gardés avec les autres drapeaux
EFFORTS = ("", "low", "medium", "high", "xhigh", "max")
BOOSTS = ("", "ultracode", "profond")
MODEL = re.compile(r"^(auto|[a-z][\w.\-]{1,59}(\[\w{1,12}\])?)$")
_lock = threading.Lock()


def _file():
    return common.state("conv-flags.json")


def flags():
    return common.load_json(_file(), {}) or {}


def apply(items):
    """Copies des fiches : celles de la liste sont gardées en mémoire par sessions, et un drapeau retiré ne doit pas y rester."""
    m = flags()
    mine = ("archived", "unread", "section", "style")
    out = []
    for s in items:
        s = {k: v for k, v in s.items() if k not in mine}
        o = m.get(s.get("id")) or {}
        s.update({k: o[k] for k in FLAGS if k in o})
        out.append(s)
    return out


def clean_prefs(p):
    """Réglages d'une conversation : seulement des valeurs connues ({} = retour aux réglages par défaut)."""
    if not isinstance(p, dict):
        return {}
    out = {}
    if isinstance(p.get("model"), str) and MODEL.match(p["model"]):
        out["model"] = p["model"]
    if p.get("effort") in EFFORTS:
        out["effort"] = p["effort"]
    if p.get("boost") in BOOSTS:
        out["boost"] = p["boost"]
    if isinstance(p.get("at"), (int, float)) and not isinstance(p.get("at"), bool) and 0 < p["at"] < 4e12:
        out["at"] = int(p["at"])   # quand : le réglage le plus récent gagne entre l'appareil et le PC
    return out


def set_flags(ids, prefs=None, **kw):
    ids = [i for i in (ids if isinstance(ids, list) else [ids]) if isinstance(i, str) and SID.match(i)][:200]
    if not ids:
        raise ValueError("conversation inconnue")
    with _lock:
        m = flags()
        for i in ids:
            x = m.get(i, {})
            if prefs is not None:
                keep = clean_prefs(prefs)
                if keep:
                    x["prefs"] = keep
                else:
                    x.pop("prefs", None)
            for k in FLAGS:
                if kw.get(k) is None:
                    continue
                v = (" ".join(str(kw[k]).split())[:40] if k == "section" else
                     (kw[k] if kw[k] in STYLES else "") if k == "style" else bool(kw[k]))
                if v:
                    x[k] = v
                else:
                    x.pop(k, None)
            if x:
                m[i] = x
            else:
                m.pop(i, None)
        common.save_json(_file(), m)
    return {"ok": True, "sections": sections(m)}


def sections(m=None):
    return sorted({x["section"] for x in (flags() if m is None else m).values() if x.get("section")}, key=str.lower)


def style_args(style, args=()):
    """--settings pour le style de sortie, fusionné avec un --settings déjà présent."""
    args = list(args or ())
    if style not in STYLES:
        return args
    conf = {}
    if "--settings" in args:
        i = args.index("--settings")
        try:
            conf = json.loads(args[i + 1])
            del args[i:i + 2]
        except Exception:
            return args
    conf["outputStyle"] = style
    return args + ["--settings", json.dumps(conf)]


# ------------------------------------------------------------------ copie et corbeille
def export(sid):
    h = sessions.history(sid, 100_000)
    if not h:
        raise KeyError("conversation introuvable")
    title = h["session"]["title"]
    out = [f"# {title}", ""]
    last = None
    for it in h["items"]:
        if it.get("kind") != "text" or it.get("role") not in ("user", "assistant"):
            continue
        who = "Vous" if it["role"] == "user" else "Claude"
        if who != last:
            out += [f"## {who}", ""]
            last = who
        out += [it["text"].strip(), ""]
    name = re.sub(r"[^\w .-]+", "", title)[:60].strip() or "conversation"
    return {"markdown": redact.redact("\n".join(out)), "name": name + ".md"}


def _trash(sid):
    return common.state("trash-conv") / sid


def trash(sid):
    f = sessions.find_file(sid)
    if not f:
        raise KeyError("conversation introuvable")
    if time.time() - f.stat().st_mtime < 60:
        raise ValueError("cette conversation vient de bouger : attendez une minute, ou arrêtez le tour")
    d = _trash(sid)
    d.mkdir(parents=True, exist_ok=True)
    moved = [str(f)]
    shutil.move(str(f), str(d / f.name))
    side = f.with_suffix("")   # sous-agents et sorties d'outils de la conversation
    if side.is_dir():
        shutil.move(str(side), str(d / side.name))
        moved.append(str(side))
    common.save_json(d / "origine.json", {"ts": common.iso(), "paths": moved})
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "conv-trash", "target": sid, "by": "remote.conv", "undo": "Annuler, ou la corbeille"})
    return {"ok": True}


def restore(sid):
    d = _trash(sid) if SID.match(sid or "") else None
    info = common.load_json(d / "origine.json", None) if d else None
    if not info:
        raise KeyError("rien à restaurer pour cette conversation")
    for p in info["paths"]:
        src = d / os.path.basename(p)
        if src.exists() and not os.path.exists(p):
            os.makedirs(os.path.dirname(p), exist_ok=True)
            shutil.move(str(src), p)
    shutil.rmtree(d, ignore_errors=True)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "conv-restore", "target": sid, "by": "remote.conv"})
    return {"ok": True}


def trashed():
    base = common.state("trash-conv")
    out = []
    for d in base.iterdir() if base.is_dir() else []:
        info = common.load_json(d / "origine.json", None)
        f = d / f"{d.name}.jsonl"
        if info and f.exists():
            out.append({**sessions._meta(f), "trashed": info["ts"]})
    return sorted(out, key=lambda x: x["trashed"], reverse=True)


# ------------------------------------------------------------------ veille
class _Awake:
    """Empêche la mise en veille de ce PC (pas l'écran) pendant la durée demandée ; Windows seulement."""
    until = 0.0
    thread = None
    wake = threading.Event()

    def run(self):
        import ctypes
        k32 = ctypes.windll.kernel32
        k32.SetThreadExecutionState(0x80000000 | 0x00000001)   # CONTINUOUS | SYSTEM_REQUIRED, propre à ce fil
        while time.time() < self.until:
            self.wake.wait(min(30, max(0.1, self.until - time.time())))
            self.wake.clear()
        k32.SetThreadExecutionState(0x80000000)
        self.thread = None


_awake = _Awake()


def awake(minutes=None):
    """minutes=None : état ; 0 : arrêter ; sinon garder éveillé (12 h au plus)."""
    if os.name != "nt":
        return {"available": False, "until": 0}
    if minutes is not None:
        with _lock:
            _awake.until = time.time() + max(0, min(int(minutes), 720)) * 60 if int(minutes) > 0 else 0
            if _awake.until and not _awake.thread:
                _awake.thread = threading.Thread(target=_awake.run, daemon=True)
                _awake.thread.start()
            _awake.wake.set()
    return {"available": True, "until": int(_awake.until) if _awake.until > time.time() else 0}
