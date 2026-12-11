"""Nouveau projet depuis l'application (2.24) : un dossier créé dans les projets de ClaudyBot, ou un dossier existant
ajouté aux dossiers autorisés. Sans cela, quelqu'un qui n'a jamais lancé Claude Code n'a aucun projet à choisir.
Retour arrière : journalisé dans state/changes.jsonl ; aucun dossier n'est jamais effacé."""
import os, pathlib, re

from core import common
from . import storage

def _file():
    return common.state("projects-added.json")

def listed():
    return [p for p in (common.load_json(_file(), []) or []) if os.path.isdir(p)]

def _too_wide(path):
    """Racine d'un disque, dossier de Windows, profil entier : trop large pour un projet."""
    p = os.path.normcase(os.path.abspath(path))
    bad = [os.environ.get(k) for k in ("SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "USERPROFILE", "APPDATA", "LOCALAPPDATA")]
    exact = {os.path.normcase(os.path.abspath(b)) for b in bad if b}
    under = [os.path.normcase(os.path.abspath(os.environ[k])) + os.sep for k in ("SystemRoot",) if os.environ.get(k)]
    return os.path.dirname(p) == p or p in exact or any(p.startswith(u) for u in under)

def create(name="", path=""):
    name, path = (name or "").strip(), (path or "").strip().strip('"')
    if path:
        if not os.path.isabs(path) or not os.path.isdir(path):
            raise ValueError("ce dossier n'existe pas sur ce PC")
        if _too_wide(path):
            raise ValueError("dossier trop large : choisissez le dossier d'un projet")
        target = pathlib.Path(os.path.abspath(path))
    else:
        clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", name).strip(" .")[:60]
        if not clean or clean.upper() in ("CON", "PRN", "AUX", "NUL") or re.fullmatch(r"(?i)(COM|LPT)\d", clean):
            raise ValueError("donnez un nom au projet")
        target = pathlib.Path(storage.path_for("projects")) / clean
        target.mkdir(parents=True, exist_ok=True)
    cur = listed()
    if str(target) not in cur:
        cur.append(str(target)); common.save_json(_file(), cur)
        lf = common.p("config", "claudybot.local.json")
        cfg = common.load_json(lf, {}) or {}
        r = cfg.setdefault("remote", dict(common.config().get("remote", {}) or {}))
        roots = r.setdefault("project_roots", [])
        if str(target) not in roots:
            roots.append(str(target)); common.save_json(lf, cfg)
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "project-add", "path": str(target),
                                                            "undo": f"retirer {target} de remote.project_roots et de state/projects-added.json"})
    return {"id": str(target), "cwd": str(target), "name": target.name}

def merge(projects):
    """Les projets ajoutés qui n'ont pas encore de conversation apparaissent aussi."""
    known = {os.path.normcase(p["cwd"]) for p in projects if p.get("cwd")}
    extra = [{"id": c, "cwd": c, "name": pathlib.Path(c).name, "sessions": 0, "updated": ""}
             for c in listed() if os.path.normcase(c) not in known]
    return projects + extra
