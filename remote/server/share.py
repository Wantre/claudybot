"""Partager un projet avec des comptes GitHub précis (2.28).

Passe par l'outil officiel « gh » déjà connecté sur le PC : aucun jeton n'est lu, gardé ni montré par ClaudyBot.
Rien n'est envoyé sans une demande de Monsieur confirmée par son PIN (contrôlé par la route). Un dépôt qui appartient à un
compte personnel donne aux invités le droit de lire ET de modifier : l'application le dit avant d'inviter."""
import json, os, re, shutil, subprocess, sys
from core import common

USER = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
REMOTE = re.compile(r"^(?:https://(?:[^/@]*@)?github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9-]+)/([A-Za-z0-9._-]+?)(?:\.git)?/?$")
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class ShareError(Exception):
    pass


def gh_path():
    forced = os.environ.get("CBR_GH")
    if forced:
        return forced
    local = common.root() / "tools" / "gh" / "bin" / ("gh.exe" if os.name == "nt" else "gh")
    return str(local) if local.exists() else shutil.which("gh")


def _run(args, timeout=30):
    try:
        return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, creationflags=FLAGS,
                              env={**os.environ, "GH_PROMPT_DISABLED": "1", "GIT_TERMINAL_PROMPT": "0"})
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ShareError("GitHub ne répond pas") from e


def _api(path, method="GET", fields=(), missing_ok=False):
    gh = gh_path()
    if not gh:
        raise ShareError("l'outil GitHub (gh) n'est pas installé sur ce PC")
    args = ([sys.executable, gh] if gh.endswith(".py") else [gh]) + ["api", "-X", method, path]
    for k, v in fields:
        args += ["-f", f"{k}={v}"]
    r = _run(args)
    if r.returncode:
        err = (r.stderr or "") + (r.stdout or "")
        if missing_ok and "404" in err:
            return None
        if "auth login" in err or "HTTP 401" in err:
            raise ShareError("connectez GitHub sur ce PC (gh auth login)")
        if "HTTP 403" in err:
            raise ShareError("GitHub refuse : ce compte n'a pas le droit de gérer ce dépôt")
        if "HTTP 404" in err:
            raise ShareError("introuvable sur GitHub")
        raise ShareError("GitHub a refusé la demande")
    try:
        return json.loads(r.stdout) if (r.stdout or "").strip() else {}
    except ValueError as e:
        raise ShareError("réponse de GitHub illisible") from e


def repo_of(cwd):
    """« propriétaire/nom » du dépôt GitHub du dossier, ou None. Lecture seule."""
    git = shutil.which("git")
    if not git:
        return None
    r = _run([git, "-C", cwd, "remote", "-v"], timeout=15)
    if r.returncode:
        return None
    found = {}
    for line in r.stdout.splitlines():
        parts = line.split()
        m = REMOTE.match(parts[1]) if len(parts) > 1 else None
        if m:
            found.setdefault(parts[0], f"{m.group(1)}/{m.group(2)}")
    return found.get("origin") or next(iter(found.values()), None)


def status(cwd):
    repo = repo_of(cwd)
    if not repo:
        return {"repo": None}
    out = {"repo": repo, "url": f"https://github.com/{repo}"}
    try:
        info = _api(f"repos/{repo}")
        out.update({"private": bool(info.get("private")), "admin": bool((info.get("permissions") or {}).get("admin")),
                    "organization": (info.get("owner") or {}).get("type") == "Organization"})
        if out["admin"]:
            owner = repo.split("/")[0].lower()
            out["people"] = [x["login"] for x in _api(f"repos/{repo}/collaborators?per_page=100&affiliation=direct") if x["login"].lower() != owner]
            out["invitations"] = [{"id": x["id"], "login": (x.get("invitee") or {}).get("login")} for x in _api(f"repos/{repo}/invitations?per_page=100")]
    except ShareError as e:
        out["error"] = str(e)
    return out


def _admin_repo(cwd):
    repo = repo_of(cwd)
    if not repo:
        raise ShareError("ce dossier n'est pas sur GitHub")
    return repo


def _log(action, repo, who, undo):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": action, "repo": repo, "compte": who, "undo": undo})


def invite(cwd, user):
    user = str(user or "").strip().lstrip("@")
    if not USER.match(user):
        raise ShareError("nom de compte GitHub invalide")
    repo = _admin_repo(cwd)
    found = _api(f"users/{user}", missing_ok=True)
    if not found:
        raise ShareError(f"aucun compte GitHub « {user} »")
    if found.get("type") != "User":
        raise ShareError("indiquez un compte de personne, pas une organisation")
    login = found.get("login") or user
    done = _api(f"repos/{repo}/collaborators/{login}", "PUT")
    _log("github-invitation", repo, login, "Partager → Retirer")
    return {"login": login, "invited": bool(done)}   # réponse vide = la personne avait déjà accès


def remove(cwd, user=None, invitation=None):
    repo = _admin_repo(cwd)
    if invitation is not None:
        if not str(invitation).isdigit():
            raise ShareError("invitation inconnue")
        _api(f"repos/{repo}/invitations/{invitation}", "DELETE")
        _log("github-invitation-retiree", repo, str(user or invitation), "inviter de nouveau")
    else:
        if not USER.match(str(user or "")):
            raise ShareError("nom de compte GitHub invalide")
        _api(f"repos/{repo}/collaborators/{user}", "DELETE")
        _log("github-acces-retire", repo, user, "inviter de nouveau")
    return {"ok": True}
