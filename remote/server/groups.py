"""Groupes de 2 à 6 agents dans une même conversation (2.16.0, comme les groupes de Grok Bot).
La conversation du groupe est menée par Claude (chef de séance) dans le dossier du groupe ; il fait parler les membres avec
agent_ask. Chaque membre garde SA conversation pour ce groupe (donc la mémoire des échanges). Supprimer un groupe ne
supprime aucune conversation : le groupe est seulement rangé dans la corbeille de state/groups.json."""
import re, secrets, threading
from core import common
from remote.server import agenthome

MIN, MAX = 2, 6
_lock = threading.Lock()

def _file():
    return common.state("groups.json")

def _load():
    d = common.load_json(_file(), {}) or {}
    d.setdefault("groups", [])
    d.setdefault("trash", [])
    return d

def _save(d, action, gid, login=None):
    common.save_json(_file(), d)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "target": gid, "by": login or "remote",
                                                         "undo": "state/groups.json (corbeille : trash)"})

def _agents():
    return {a["slug"]: a for a in agenthome._agents() if not agenthome._blocked(a)}

def _members(raw):
    known = _agents()
    m = [s for s in dict.fromkeys(raw or []) if isinstance(s, str) and s in known]
    if not MIN <= len(m) <= MAX:
        raise ValueError(f"un groupe réunit de {MIN} à {MAX} agents")
    return m

def public(g, known=None):
    known = known if known is not None else _agents()
    ms = [{"slug": s, "name": known[s].get("name") or s, "avatar": agenthome.avatar(known[s])} for s in g["members"] if s in known]
    return {"id": g["id"], "name": g["name"], "members": ms, "session": g.get("session"), "updated": g.get("updated")}

def listing():
    known = _agents()
    return [public(g, known) for g in _load()["groups"]]

def get(gid):
    return next((g for g in _load()["groups"] if g["id"] == gid), None)

def by_session(sid):
    return next((g for g in _load()["groups"] if sid and sid in (g.get("session"), *g.get("sessions", []))), None)

def cwd(gid, create=True):
    from remote.server.storage import path_for
    import pathlib
    p = pathlib.Path(path_for("projects", ensure=create)) / "groups" / gid
    if create:
        p.mkdir(parents=True, exist_ok=True)
    return str(p)

def _name(raw, members):
    n = re.sub(r"\s+", " ", str(raw or "")).strip()[:60]
    if n:
        return n
    known = _agents()
    return ", ".join((known[s].get("name") or s) for s in members)[:60]

def create(b, login=None):
    with _lock:
        members = _members(b.get("members"))
        d = _load()
        g = {"id": "g" + secrets.token_hex(5), "name": _name(b.get("name"), members), "members": members, "convs": {},
             "session": None, "sessions": [], "created": common.iso(), "updated": common.iso()}
        d["groups"].append(g)
        _save(d, "group-create", g["id"], login)
    cwd(g["id"])
    return public(g)

def update(gid, b, login=None):
    with _lock:
        d = _load()
        g = next((x for x in d["groups"] if x["id"] == gid), None)
        if not g:
            raise LookupError("groupe introuvable")
        if "members" in b:
            g["members"] = _members(b.get("members"))
        if "name" in b:
            g["name"] = _name(b.get("name"), g["members"])
        if b.get("new_conversation"):
            g["session"] = None
            g["convs"] = {}
        g["updated"] = common.iso()
        _save(d, "group-update", gid, login)
    return public(g)

def delete(gid, login=None):
    with _lock:
        d = _load()
        g = next((x for x in d["groups"] if x["id"] == gid), None)
        if not g:
            raise LookupError("groupe introuvable")
        d["groups"].remove(g)
        d["trash"] = (d["trash"] + [g])[-30:]
        _save(d, "group-delete", gid, login)
    return {"ok": True}

def restore(gid, login=None):
    with _lock:
        d = _load()
        g = next((x for x in d["trash"] if x["id"] == gid), None)
        if not g:
            raise LookupError("groupe introuvable dans la corbeille")
        d["trash"].remove(g)
        d["groups"].append(g)
        _save(d, "group-restore", gid, login)
    return public(g)

def _patch(gid, fn):
    with _lock:
        d = _load()
        g = next((x for x in d["groups"] if x["id"] == gid), None)
        if g:
            fn(g)
            g["updated"] = common.iso()
            common.save_json(_file(), d)

def set_session(gid, sid):
    def fn(g):
        g["session"] = sid
        if sid not in g.setdefault("sessions", []):
            g["sessions"] = (g["sessions"] + [sid])[-50:]
    _patch(gid, fn)

def set_member_conv(gid, slug, sid):
    _patch(gid, lambda g: g.setdefault("convs", {}).__setitem__(slug, sid))

def prompt(g, targets):
    known = _agents()
    line = lambda s: f"- {known[s].get('name') or s} (identifiant « {s} ») : {(known[s].get('purpose') or '')[:160]}"
    who = "\n".join(line(s) for s in g["members"] if s in known)
    t = [known[s].get("name") or s for s in targets if s in known]
    aim = (f"Monsieur s'adresse à : {', '.join(t)}. Fais répondre exactement ceux-là." if t else
           "Monsieur ne désigne personne : fais répondre le ou les membres les plus compétents (un seul si cela suffit).")
    return (f"CONVERSATION DE GROUPE « {g['name']} ». Tu es le chef de séance, pas un membre. Membres :\n{who}\n{aim}\n"
            "Pour faire parler un membre, appelle agent_ask avec son identifiant et une demande complète (il ne voit pas ce fil : donne-lui "
            "le contexte et ce que les autres ont déjà dit si cela l'aide). L'app affiche sa réponse sous son nom : ne la recopie pas et ne la "
            "reformule pas. Termine seulement par une ou deux phrases utiles (accord, désaccord, prochaine étape), ou rien d'autre que « À vous, "
            "Monsieur. » s'il n'y a rien à ajouter.")
