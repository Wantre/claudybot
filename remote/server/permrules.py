"""Autorisations des outils : « Toujours autoriser » (règles précises) et « Tout autoriser sans demander ».

- Une règle naît d'une vraie demande (bouton « Toujours ») : commande Bash/PowerShell par préfixe (« git status »),
  WebFetch par domaine, modifications de fichiers dans un dossier de projet, outil MCP précis, ou outil entier.
- La liste rouge (redémarrage, arrêt de programmes protégés, push, droits admin, dossiers protégés…) n'est JAMAIS
  autorisée automatiquement : Monsieur décide à chaque fois, même avec « Tout autoriser ».
- Les questions (AskUserQuestion) et la sortie du mode plan (ExitPlanMode) restent toujours à Monsieur.
État : state/permissions.json (aucun secret). Chaque décision automatique est journalisée (remote-audit)."""
import re, secrets, threading, urllib.parse
from core import common

_lock = threading.Lock()
EDIT_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit")
READ_TOOLS = ("Read", "Glob", "Grep", "LS")
SHELL_TOOLS = ("Bash", "PowerShell")
NEVER_AUTO = ("AskUserQuestion", "ExitPlanMode")
SAFE = ("WebSearch",)   # recherche web : lecture seule, aucune page de Monsieur envoyée
# commandes à deux mots : la règle garde la sous-commande (git status ≠ git push)
MULTI = {"git", "npm", "npx", "pnpm", "yarn", "bun", "docker", "python", "python3", "py", "pip", "pip3", "uv", "cargo", "go", "dotnet",
         "node", "gh", "winget", "choco", "kubectl", "az", "aws", "gcloud", "flutter", "dart", "mvn", "gradle", "composer", "php", "deno"}
CHAIN = re.compile(r"&&|\|\||;|\||\n|`|\$\(")


def _file():
    return common.state("permissions.json")


def load():
    d = common.load_json(_file(), {}) or {}
    d.setdefault("auto_all", False)
    d.setdefault("rules", [])
    return d


def _save(d):
    common.save_json(_file(), d)


def public():
    d = load()
    return {"auto_all": bool(d["auto_all"]), "rules": d["rules"],
            "note": "Toujours demandés : la liste rouge (redémarrage, arrêt de programmes protégés, push, droits admin, dossiers protégés), l'installation de skills depuis internet, les achats et suppressions dans le navigateur."}


def set_auto_all(on, login=None):
    with _lock:
        d = load(); d["auto_all"] = bool(on); _save(d)
    from . import auth
    auth.audit("permissions-auto-all", on=bool(on), login=login)
    return public()


def remove(rule_id, login=None):
    with _lock:
        d = load(); before = len(d["rules"])
        d["rules"] = [r for r in d["rules"] if r.get("id") != rule_id]; _save(d)
    from . import auth
    auth.audit("permissions-rule-remove", id=rule_id, login=login)
    return before != len(d["rules"])


def clear(login=None):
    with _lock:
        d = load(); d["rules"] = []; _save(d)
    from . import auth
    auth.audit("permissions-rules-clear", login=login)
    return public()


# ------------------------------------------------------------------ analyse d'une demande
def _cmd(inp):
    return str((inp or {}).get("command") or "").strip()


def _words(cmd):
    out = []
    for w in cmd.split():
        if not out and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=\S*", w):   # VAR=valeur devant la commande
            continue
        out.append(w)
    return out


def _prefix(cmd):
    w = _words(cmd)
    if not w:
        return ""
    first = w[0].lower().rsplit("\\", 1)[-1].rsplit("/", 1)[-1]
    if first.endswith(".exe"):
        first = first[:-4]
    if first in MULTI and len(w) > 1 and not w[1].startswith("-"):
        return f"{first} {w[1].lower()}"
    if first in MULTI and len(w) > 2 and w[1] in ("-m", "-c") and not w[2].startswith("-"):
        return f"{first} {w[1]} {w[2].lower()}"
    return first


def _segments(cmd):
    return [s.strip() for s in CHAIN.split(cmd) if s.strip()]


def _path(inp):
    return str((inp or {}).get("file_path") or (inp or {}).get("notebook_path") or (inp or {}).get("path") or "").strip()


def _norm(p):
    return str(p or "").replace("\\", "/").rstrip("/").lower()


def _host(url):
    try:
        return (urllib.parse.urlsplit(str(url)).hostname or "").lower()
    except ValueError:
        return ""


def red_reason(tool, inp):
    """Raison pour laquelle cette demande doit TOUJOURS être posée à Monsieur (liste rouge), sinon None."""
    from . import codespace
    if tool in NEVER_AUTO:
        return "question à Monsieur"
    if tool in SHELL_TOOLS:
        c = _cmd(inp)
        if codespace.RED.search(c):
            return "commande sensible (liste rouge)"
    if tool in EDIT_TOOLS:
        hit = _protected(_norm(_path(inp)))
        if hit:
            return f"{hit} ne doit jamais être modifié"
    hit = _protected(str(inp or ""))
    if hit and tool not in READ_TOOLS and tool not in ("WebSearch", "WebFetch"):
        return f"{hit} ne doit jamais être modifié"
    return None


def _protected(text):
    """Nom du dossier protégé cité dans ce texte, sinon None."""
    low = str(text or "").lower()
    return next((n for n in common.never_modify() if n.lower() in low), None)


def pc_red(tool, b):
    """Liste rouge des actions sur les PC (outils pc_*) : toujours demandées, même avec « Tout autoriser »."""
    from . import codespace
    if tool in ("pc_exec", "pc_launch") and codespace.RED.search(" ".join(str(b.get(k) or "") for k in ("cmd", "target", "args"))):
        return "commande sensible (liste rouge)"
    hit = _protected(" ".join(str(v) for v in b.values()))
    if hit and tool not in ("pc_read", "pc_list"):
        return f"{hit} ne doit jamais être modifié"
    return None


def auto_all():
    """« Tout autoriser sans demander » est-il activé sur ce PC ? En cas de doute : non."""
    try:
        return bool(load().get("auto_all"))
    except Exception:
        return False


def rule_for(tool, inp, cwd=None):
    """La règle que créerait « Toujours autoriser » pour cette demande (ou None si la demande ne s'y prête pas)."""
    if red_reason(tool, inp):
        return None
    if tool in SHELL_TOOLS:
        segs = _segments(_cmd(inp))
        pre = _prefix(segs[0]) if segs else ""
        if not pre:
            return None
        return {"tool": tool, "kind": "prefix", "value": pre, "label": f"{tool} : « {pre} … »"}
    if tool in ("WebFetch", "mcp__cbremote__web_page", "mcp__cbremote__browser_open"):
        h = _host((inp or {}).get("url"))
        if not h:
            return None
        h = h[4:] if h.startswith("www.") else h
        return {"tool": tool, "kind": "domain", "value": h, "label": f"Lire les pages de {h}"}
    if tool in EDIT_TOOLS:
        base = cwd or ""
        p = _path(inp)
        if not base or (p and not _norm(p).startswith(_norm(base))):
            import os
            base = os.path.dirname(p) if p else base
        if not base:
            return None
        name = _norm(base).split("/")[-1] or base
        return {"tool": "edit", "kind": "path", "value": base, "label": f"Modifier les fichiers de « {name} »"}
    if tool in READ_TOOLS:
        import os
        p = _path(inp) or cwd or ""
        base = p if not os.path.splitext(p)[1] else os.path.dirname(p)
        if not base:
            return {"tool": tool, "kind": "any", "value": "", "label": f"{tool} partout"}
        return {"tool": "read", "kind": "path", "value": base, "label": f"Lire « {_norm(base).split('/')[-1] or base} »"}
    return {"tool": tool, "kind": "any", "value": "", "label": f"L'outil {tool.replace('mcp__', '').replace('__', ' · ')}"}


def _rule_ok(r, tool, inp, cwd):
    k, v = r.get("kind"), r.get("value") or ""
    if r.get("tool") == "edit":
        return tool in EDIT_TOOLS and _norm(_path(inp) or cwd).startswith(_norm(v))
    if r.get("tool") == "read":
        return tool in READ_TOOLS and _norm(_path(inp) or cwd).startswith(_norm(v))
    if r.get("tool") != tool:
        return False
    if k == "any":
        return True
    if k == "domain":
        h = _host((inp or {}).get("url"))
        return bool(h) and (h == v or h.endswith("." + v))
    if k == "prefix":
        return False   # vérifié segment par segment dans match()
    return False


def match(tool, inp, cwd=None, d=None):
    """Règle qui autorise cette demande, ou None. Une commande enchaînée n'est autorisée que si CHAQUE morceau l'est."""
    d = d or load()
    rules = d.get("rules") or []
    if tool in SHELL_TOOLS:
        segs = _segments(_cmd(inp))
        if not segs:
            return None
        allowed = {r["value"] for r in rules if r.get("tool") == tool and r.get("kind") == "prefix"}
        hit = None
        for s in segs:
            pre = _prefix(s)
            if pre not in allowed:
                return None
            hit = hit or next(r for r in rules if r.get("tool") == tool and r.get("value") == pre)
        return hit
    for r in rules:
        if _rule_ok(r, tool, inp, cwd):
            return r
    return None


def add(rule, login=None):
    if not rule:
        return None
    with _lock:
        d = load()
        for r in d["rules"]:
            if r.get("tool") == rule["tool"] and r.get("kind") == rule["kind"] and _norm(r.get("value")) == _norm(rule["value"]):
                return r
        r = {**rule, "id": secrets.token_hex(4), "ts": common.iso(), "by": login}
        d["rules"].append(r); _save(d)
    from . import auth
    auth.audit("permissions-rule-add", rule=r["label"], login=login)
    return r


def auto_decision(tool, inp, cwd=None, policy=None):
    """(True, raison) si la demande peut être acceptée sans déranger Monsieur ; (False, raison_rouge|None) sinon.
    policy (droits de l'agent) : « ask » = toujours demander ; « auto » = comme « Tout autoriser », pour cet agent seulement."""
    red = red_reason(tool, inp)
    if red:
        return False, red
    if tool in SAFE:
        return True, "lecture seule"
    if policy == "ask":
        return False, None
    if policy == "auto" and tool not in NEVER_AUTO:
        return True, "droits de l'agent"
    d = load()
    if d.get("auto_all"):
        return True, "tout autoriser"
    r = match(tool, inp, cwd, d)
    if r:
        return True, "règle : " + r.get("label", "")
    return False, None
