"""Espace code ClaudyBot : git (état, diff unifié / côte à côte, journal, branches, indexer, valider), worktrees par tâche,
diff par tour (instantané `git stash create` avant le tour, sans rien changer au dépôt), annulation d'un tour avec sauvegarde,
terminal par commandes (flux en direct, entrée, arrêt) avec liste rouge. Jamais de push ni de PR sans OK (préparation seule).
Toute action destructive (annuler un fichier, annuler un tour, retirer un worktree) sauvegarde d'abord dans
state/code-backups/<ts>/ et s'inscrit dans state/changes.jsonl avec la façon de revenir en arrière."""
import json, os, pathlib, re, secrets, shutil, signal, subprocess, threading, time
from core import common, redact

NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
REF = re.compile(r"^[\w./@{}~^-]{1,120}$")
BRANCH = re.compile(r"^(?!.*\.\.)(?!/)[\w./-]{1,80}(?<!/)$")

def git(cwd, *args, timeout=30, input=None):
    cp = subprocess.run(["git", "-C", cwd, "-c", "core.quotepath=off", *args], capture_output=True, text=True, encoding="utf-8",
                        errors="replace", timeout=timeout, input=input, creationflags=NOWIN)
    return cp.returncode, cp.stdout, cp.stderr

def is_repo(cwd):
    try:
        return bool(cwd) and git(cwd, "rev-parse", "--is-inside-work-tree", timeout=10)[1].strip() == "true"
    except Exception:
        return False

def _relsafe(cwd, f):
    if not f or f.startswith(("/", "\\")) or ".." in pathlib.PurePath(f.replace("\\", "/")).parts or re.match(r"^[A-Za-z]:", f):
        raise ValueError("chemin invalide")
    from remote.server import engine
    if any(engine.DENY.search(part) for part in pathlib.PurePath(f.replace("\\", "/")).parts):
        raise ValueError("fichier protégé")
    return f

def _log(action, cwd, **kw):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "code-" + action, "cwd": cwd, "by": "remote.codespace", **kw})

def status(cwd):
    rc, out, err = git(cwd, "status", "--porcelain=v2", "--branch", "-z")
    if rc:
        return None
    st = {"branch": None, "upstream": None, "ahead": 0, "behind": 0, "files": []}
    parts = out.split("\0"); i = 0
    while i < len(parts):
        l = parts[i]; i += 1
        if l.startswith("# branch.head "): st["branch"] = l[14:]
        elif l.startswith("# branch.upstream "): st["upstream"] = l[18:]
        elif l.startswith("# branch.ab "):
            m = re.match(r"# branch.ab \+(\d+) -(\d+)", l); st["ahead"], st["behind"] = int(m.group(1)), int(m.group(2))
        elif l.startswith("1 ") or l.startswith("2 "):
            f = l.split(" ", 8 if l[0] == "1" else 9)
            xy = f[1]; path = f[-1]
            if l[0] == "2":
                i += 1   # chemin d'origine du renommage
            st["files"].append({"path": path, "index": xy[0], "work": xy[1], "staged": xy[0] != ".", "unstaged": xy[1] != "."})
        elif l.startswith("? "):
            st["files"].append({"path": l[2:], "index": "?", "work": "?", "staged": False, "unstaged": True, "untracked": True})
        elif l.startswith("u "):
            st["files"].append({"path": l.split(" ", 10)[-1], "index": "U", "work": "U", "conflict": True, "staged": False, "unstaged": True})
    st["files"] = st["files"][:500]
    st["worktrees"] = worktrees(cwd)
    rc, top, _ = git(cwd, "rev-parse", "--show-toplevel"); st["root"] = top.strip()
    return st

def diff(cwd, file=None, staged=False, ref=None, ctx=3):
    args = ["diff", "--no-color", "--no-ext-diff", f"-U{max(0, min(int(ctx), 50))}", "--stat=200"]
    a2 = ["diff", "--no-color", "--no-ext-diff", f"-U{max(0, min(int(ctx), 50))}"]
    if staged:
        a2.append("--cached")
    if ref:
        if not REF.match(ref):
            raise ValueError("référence invalide")
        a2.append(ref)
    if file:
        a2 += ["--", _relsafe(cwd, file)]
    rc, out, err = git(cwd, *a2, timeout=30)
    if rc:
        raise ValueError((err or "diff impossible")[:200])
    if file and not out:   # fichier non suivi : diff contre /dev/null
        p = pathlib.Path(cwd) / file
        if p.is_file() and p.stat().st_size < 1_000_000:
            rc, out, err = git(cwd, "diff", "--no-color", "--no-index", "--", os.devnull, file)
    return {"diff": out[:2_000_000], "truncated": len(out) > 2_000_000, "files": parse(out[:2_000_000])}

def parse(text):
    """Diff unifié -> [{file, old, new, add, del, binary, hunks:[{header, lines:[{t:' '|'+'|'-', o, n, s}]}]}] (pour la vue côte à côte)."""
    files, cur, h = [], None, None
    for line in text.splitlines():
        if line.startswith("diff --git "):
            m = re.match(r"diff --git a/(.*) b/(.*)", line)
            cur = {"file": m.group(2) if m else line[11:], "add": 0, "del": 0, "hunks": [], "binary": False}; files.append(cur); h = None
        elif cur is None:
            continue
        elif line.startswith("Binary files"):
            cur["binary"] = True
        elif line.startswith("@@"):
            m = re.match(r"@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)", line)
            o, n = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
            h = {"header": line, "lines": []}; cur["hunks"].append(h)
        elif h is not None and line[:1] in (" ", "+", "-") and not line.startswith(("+++", "---")):
            t = line[0]
            if t == " ": h["lines"].append({"t": " ", "o": o, "n": n, "s": line[1:]}); o += 1; n += 1
            elif t == "-": h["lines"].append({"t": "-", "o": o, "s": line[1:]}); o += 1; cur["del"] += 1
            else: h["lines"].append({"t": "+", "n": n, "s": line[1:]}); n += 1; cur["add"] += 1
    return files

def log(cwd, n=30, file=None):
    a = ["log", f"-n{max(1, min(int(n), 200))}", "--date=iso-strict", "--format=%H%x1f%h%x1f%an%x1f%ad%x1f%s"]
    if file:
        a += ["--", _relsafe(cwd, file)]
    rc, out, _ = git(cwd, *a)
    return [dict(zip(("hash", "short", "author", "date", "subject"), l.split("\x1f"))) for l in out.splitlines() if l]

def show(cwd, commit):
    if not re.match(r"^[0-9a-f]{4,40}$", commit or ""):
        raise ValueError("commit invalide")
    rc, out, err = git(cwd, "show", "--no-color", "--format=%H%n%an%n%ad%n%s%n%b%x1e", commit)
    if rc:
        raise ValueError("commit introuvable")
    head, _, body = out.partition("\x1e")
    return {"meta": head.strip().splitlines()[:5], "diff": body[:2_000_000], "files": parse(body[:2_000_000])}

def branches(cwd):
    rc, out, _ = git(cwd, "branch", "--format=%(refname:short)\x1f%(HEAD)\x1f%(committerdate:iso-strict)\x1f%(upstream:short)")
    return [dict(zip(("name", "current", "date", "upstream"), l.split("\x1f"))) | {"current": l.split("\x1f")[1] == "*"} for l in out.splitlines() if l]

def stage(cwd, files, on=True):
    fs = [_relsafe(cwd, f) for f in files][:500]
    if not fs:
        raise ValueError("aucun fichier")
    rc, out, err = git(cwd, "add", "--", *fs) if on else git(cwd, "restore", "--staged", "--", *fs)
    if rc:
        raise ValueError(err[:200])
    _log("stage" if on else "unstage", cwd, files=fs)
    return status(cwd)

def commit(cwd, message, read_only=False):
    if read_only:
        raise PermissionError("projet en lecture seule")
    msg = (message or "").strip()
    if not msg or len(msg) > 5000:
        raise ValueError("message de validation obligatoire")
    rc, out, err = git(cwd, "commit", "-m", msg, timeout=60)
    if rc:
        raise ValueError((err or out)[:300])
    rc, h, _ = git(cwd, "rev-parse", "HEAD")
    _log("commit", cwd, commit=h.strip(), undo=f"git -C \"{cwd}\" reset --soft HEAD~1 (garde les changements)")
    return {"ok": True, "commit": h.strip()}

def _backup(cwd, files, why):
    ts = time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
    d = common.state("code-backups", ts); d.mkdir(parents=True, exist_ok=True)
    saved = []
    for f in files:
        p = pathlib.Path(cwd) / f
        if p.is_file():
            t = d / "files" / f; t.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(p, t); saved.append(f)
    common.save_json(d / "meta.json", {"ts": common.iso(), "cwd": cwd, "why": why, "files": saved})
    return ts, saved

def backups(cwd=None):
    base = common.state("code-backups")
    out = []
    for d in sorted(base.iterdir(), reverse=True) if base.exists() else []:
        m = common.load_json(d / "meta.json", None)
        if m and (not cwd or m["cwd"] == cwd):
            out.append({"id": d.name, **m})
    return out[:50]

def restore_backup(bid):
    if not re.match(r"^[\d-]+-[0-9a-f]{4}$", bid or ""):
        raise ValueError("sauvegarde invalide")
    d = common.state("code-backups", bid); m = common.load_json(d / "meta.json", None)
    if not m:
        raise KeyError("sauvegarde inconnue")
    for f in m["files"]:
        t = pathlib.Path(m["cwd"]) / f; t.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(d / "files" / f, t)
    _log("restore-backup", m["cwd"], backup=bid, files=m["files"])
    return {"ok": True, "files": m["files"]}

def discard(cwd, files, read_only=False):
    if read_only:
        raise PermissionError("projet en lecture seule")
    fs = [_relsafe(cwd, f) for f in files][:200]
    bid, saved = _backup(cwd, fs, "annulation de modifications")
    st = {f["path"]: f for f in (status(cwd) or {}).get("files", [])}
    for f in fs:
        if st.get(f, {}).get("untracked"):
            p = pathlib.Path(cwd) / f
            if p.is_file(): p.unlink()
        else:
            git(cwd, "restore", "--staged", "--worktree", "--source=HEAD", "--", f)
    _log("discard", cwd, files=fs, backup=bid, undo=f"POST /api/code/backup/{bid}/restore")
    return {"ok": True, "backup": bid, "saved": saved}

# ------------------------------------------------------------------ worktrees
def _wt_registry():
    return common.load_json(common.state("code-worktrees.json"), []) or []

def worktrees(cwd):
    rc, out, _ = git(cwd, "worktree", "list", "--porcelain")
    if rc:
        return []
    mine = {w["path"] for w in _wt_registry()}
    res, cur = [], {}
    for l in out.splitlines() + [""]:
        if not l:
            if cur: cur["claudybot"] = cur.get("path") in mine; res.append(cur); cur = {}
        elif l.startswith("worktree "): cur["path"] = l[9:]
        elif l.startswith("branch "): cur["branch"] = l[7:].replace("refs/heads/", "")
        elif l.startswith("HEAD "): cur["head"] = l[5:12]
        elif l == "detached": cur["detached"] = True
    return res

def worktree_add(cwd, name, base=None, read_only=False):
    if read_only:
        raise PermissionError("projet en lecture seule")
    if not re.match(r"^[a-z0-9][a-z0-9-]{0,39}$", name or ""):
        raise ValueError("nom : lettres minuscules, chiffres, tirets")
    rc, top, _ = git(cwd, "rev-parse", "--show-toplevel"); top = pathlib.Path(top.strip())
    dest = top.parent / f"{top.name}.claudybot-wt" / name
    if dest.exists():
        raise ValueError("ce worktree existe déjà")
    branch = f"claudybot/{name}"
    args = ["worktree", "add", "-b", branch, str(dest)] + ([base] if base and REF.match(base) else [])
    rc, out, err = git(cwd, *args, timeout=120)
    if rc:
        raise ValueError(err[:300])
    reg = _wt_registry(); reg.append({"path": str(dest), "repo": str(top), "branch": branch, "created": common.iso()})
    common.save_json(common.state("code-worktrees.json"), reg)
    _log("worktree-add", cwd, path=str(dest), branch=branch, undo=f"POST /api/code/worktree/remove {{\"path\":\"{dest}\"}}")
    return {"ok": True, "path": str(dest), "branch": branch}

def worktree_remove(cwd, path):
    reg = _wt_registry(); w = next((x for x in reg if x["path"] == path), None)
    if not w:
        raise PermissionError("seuls les worktrees créés par ClaudyBot peuvent être retirés ici")
    rc, out, _ = git(path, "status", "--porcelain") if os.path.isdir(path) else (0, "", "")
    if out.strip():
        bid, _ = _backup(path, [l[3:] for l in out.splitlines() if l[3:]], f"retrait du worktree {path}")
    else:
        bid = None
    rc, o, err = git(w["repo"], "worktree", "remove", "--force", path, timeout=120)
    if rc and os.path.isdir(path):
        raise ValueError(err[:200])
    reg = [x for x in reg if x["path"] != path]; common.save_json(common.state("code-worktrees.json"), reg)
    _log("worktree-remove", w["repo"], path=path, branch=w["branch"], backup=bid,
         undo=f"git -C \"{w['repo']}\" worktree add \"{path}\" {w['branch']} (la branche est conservée)")
    return {"ok": True, "branch_kept": w["branch"], "backup": bid}

def compare(cwd, a, b):
    if not (REF.match(a or "") and REF.match(b or "")):
        raise ValueError("références invalides")
    rc, out, err = git(cwd, "diff", "--no-color", f"{a}...{b}", timeout=60)
    if rc:
        raise ValueError(err[:200])
    rc2, stat, _ = git(cwd, "diff", "--shortstat", f"{a}...{b}")
    return {"diff": out[:2_000_000], "files": parse(out[:2_000_000]), "stat": stat.strip()}

def pr_draft(cwd, base="main"):
    """Prépare une PR (titre, corps, commande gh) sans rien envoyer : la création reste soumise à l'OK de Monsieur."""
    st = status(cwd) or {}
    if not REF.match(base):
        raise ValueError("base invalide")
    commits = []
    rc, out, _ = git(cwd, "log", "--format=%s", f"{base}..HEAD")
    commits = [l for l in out.splitlines() if l][:50]
    rc, stat, _ = git(cwd, "diff", "--shortstat", f"{base}...HEAD")
    title = commits[-1] if len(commits) == 1 else (commits[0] if commits else f"Changements de {st.get('branch')}")
    body = "## Changements\n" + "\n".join(f"- {c}" for c in reversed(commits)) + f"\n\n{stat.strip()}\n\nPréparé par ClaudyBot."
    return {"branch": st.get("branch"), "base": base, "title": title[:120], "body": body, "commits": len(commits),
            "command": f"gh pr create --base {base} --head {st.get('branch')} --title \"{title[:120]}\" --body-file PR.md",
            "note": "Rien n'est envoyé : la création de la PR et le push demandent l'OK de Monsieur."}

def init(cwd, read_only=False):
    if read_only:
        raise PermissionError("projet en lecture seule")
    if is_repo(cwd):
        raise ValueError("c'est déjà un dépôt git")
    rc, out, err = git(cwd, "init", timeout=30)
    if rc:
        raise ValueError(err[:200])
    _log("init", cwd, undo=f"supprimer le dossier .git de {cwd}")
    return status(cwd)

def _gh():
    w = shutil.which("gh")
    if w:
        return w
    for c in (r"C:\Program Files\GitHub CLI\gh.exe", r"C:\Program Files (x86)\GitHub CLI\gh.exe"):
        if os.path.isfile(c):
            return c
    from remote.server import ghcli   # installé par ClaudyBot dans <racine>/tools/gh (2.14.0)
    return ghcli.local_path()

def pr_create(cwd, base, title, body, read_only=False):
    """Pousse la branche et crée la PR avec gh. Appelé seulement après la confirmation explicite de Monsieur dans l'app."""
    if read_only:
        raise PermissionError("projet en lecture seule")
    gh = _gh()
    if not gh:
        raise ValueError("GitHub CLI (gh) n'est pas installé sur ce PC : copiez la commande et lancez-la où gh est configuré")
    st = status(cwd) or {}; br = st.get("branch")
    if not br or br == "(detached)" or not REF.match(base or "") or br == base:
        raise ValueError("placez-vous sur une branche différente de la base")
    t = (title or "").strip()[:200]
    if not t:
        raise ValueError("titre obligatoire")
    rc, out, err = git(cwd, "push", "-u", "origin", br, timeout=180)
    if rc:
        raise ValueError("push refusé : " + (err or out)[:300])
    f = common.state("code-pr-body.md"); f.write_text(body or "", encoding="utf-8")
    cp = subprocess.run([gh, "pr", "create", "--base", base, "--head", br, "--title", t, "--body-file", str(f)], cwd=cwd, capture_output=True,
                        text=True, encoding="utf-8", errors="replace", timeout=120, creationflags=NOWIN)
    if cp.returncode:
        raise ValueError("gh : " + (cp.stderr or cp.stdout)[:300])
    url = (cp.stdout.strip().splitlines() or [""])[-1]
    _log("pr-create", cwd, branch=br, base=base, url=url, undo=f"gh pr close {url} (la branche reste poussée)")
    return {"ok": True, "url": url, "branch": br}

def ci_status(cwd, limit=10):
    """État de la CI GitHub (gh run list) de la branche courante. Jamais d'erreur : {available, reason} si impossible."""
    gh = _gh()
    if not gh:
        return {"available": False, "reason": "GitHub CLI (gh) n'est pas installé sur ce PC."}
    if not is_repo(cwd):
        return {"available": False, "reason": "Ce dossier n'est pas un dépôt git."}
    rc, rem, _ = git(cwd, "remote", "get-url", "origin")
    if rc or "github.com" not in rem:
        return {"available": False, "reason": "Pas de dépôt GitHub (origin) pour ce projet."}
    br = (status(cwd) or {}).get("branch")
    cp = subprocess.run([gh, "run", "list", "--limit", str(max(1, min(int(limit), 30))), *(["--branch", br] if br and br != "(detached)" else []),
                         "--json", "databaseId,displayTitle,status,conclusion,workflowName,headBranch,event,createdAt,url"],
                        cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, creationflags=NOWIN)
    if cp.returncode:
        e = (cp.stderr or cp.stdout).strip()
        return {"available": False, "reason": "gh n'est pas connecté à GitHub sur ce PC (gh auth login)." if "auth" in e.lower() or "login" in e.lower() else "gh : " + e[:200]}
    try:
        runs_ = json.loads(cp.stdout or "[]")
    except ValueError:
        runs_ = []
    return {"available": True, "branch": br, "remote": rem.strip(), "runs": runs_}

def turns(cwd, session, limit=20):
    """Tours d'une conversation qui ont un instantané : fichiers modifiés par chacun (le plus récent d'abord)."""
    from remote.server import runs
    out, seen = [], set()
    live = [r for r in runs.RUNS.values() if r.session_id == session and r.meta.get("snap")]
    rows = [{"run": r.id, "ts": None, "snap": r.meta.get("snap"), "snap_after": r.meta.get("snap_after"), "agent": r.meta.get("agent"), "live": not r.done} for r in live]
    rows += [x for x in common.read_jsonl(common.state("remote-runs.jsonl"))[-5000:] if x.get("session") == session and x.get("snap")]
    for x in reversed(rows):
        if x["run"] in seen:
            continue
        seen.add(x["run"])
        td = turn_diff(cwd, x["snap"], x.get("snap_after"))
        if td["files"]:
            out.append({"run": x["run"], "ts": x.get("ts") or x["snap"].get("ts"), "agent": x.get("agent"), "live": x.get("live", False),
                        "exact": bool(x.get("snap_after")), "files": [{"file": f["file"], "add": f["add"], "del": f["del"], "new": f["file"] in td["new_files"]} for f in td["files"]]})
        if len(out) >= limit:
            break
    return {"turns": out}

# ------------------------------------------------------------------ diff par tour
def snapshot(cwd):
    """Instantané de l'arbre de travail sans le modifier (git stash create). None si pas un dépôt."""
    if not is_repo(cwd):
        return None
    rc, out, _ = git(cwd, "stash", "create", "ClaudyBot: avant le tour", timeout=60)
    ref = out.strip()
    if not ref:
        rc, h, _ = git(cwd, "rev-parse", "HEAD"); ref = h.strip()
        if rc:
            return None
    # fichiers non suivis : liste pour pouvoir les distinguer après le tour
    rc, u, _ = git(cwd, "ls-files", "--others", "--exclude-standard", "-z")
    return {"ref": ref, "untracked": [x for x in u.split("\0") if x][:500], "ts": common.iso()}

def turn_diff(cwd, snap, after=None):
    """Changements d'un tour : entre l'instantané d'avant et celui d'après (exact) ; tour en cours ou ancien : jusqu'à maintenant."""
    if not snap:
        return {"files": [], "diff": ""}
    if after and after.get("ref"):
        rc, out, err = git(cwd, "diff", "--no-color", snap["ref"], after["ref"], timeout=60)
        u = "\0".join(after.get("untracked") or [])
    else:
        rc, out, err = git(cwd, "diff", "--no-color", snap["ref"], timeout=60)
        rc2, u, _ = git(cwd, "ls-files", "--others", "--exclude-standard", "-z")
    new = [x for x in u.split("\0") if x and x not in set(snap["untracked"])][:200]
    for f in new:
        p = pathlib.Path(cwd) / f
        if p.is_file() and p.stat().st_size < 500_000:
            _, d, _ = git(cwd, "diff", "--no-color", "--no-index", "--", os.devnull, f)
            out += d
    return {"diff": out[:2_000_000], "files": parse(out[:2_000_000]), "new_files": new}

def turn_revert(cwd, snap, files=None, read_only=False, after=None):
    """Annule les changements d'un tour (tous ou une sélection) après sauvegarde des versions actuelles."""
    if read_only:
        raise PermissionError("projet en lecture seule")
    td = turn_diff(cwd, snap, after)
    touched = [f["file"] for f in td["files"]]
    sel = [_relsafe(cwd, f) for f in (files or touched) if f in touched][:500]
    bid, saved = _backup(cwd, sel, "annulation d'un tour")
    for f in sel:
        if f in td["new_files"]:
            p = pathlib.Path(cwd) / f
            if p.is_file(): p.unlink()
            continue
        rc, out, err = git(cwd, "checkout", snap["ref"], "--", f)
        if rc:   # fichier créé pendant le tour puis indexé : il n'existe pas dans l'instantané
            p = pathlib.Path(cwd) / f
            if p.is_file(): p.unlink()
    git(cwd, "reset", "-q", "--", *sel) if sel else None   # l'index ne garde pas l'état du checkout
    _log("turn-revert", cwd, files=sel, backup=bid, undo=f"POST /api/code/backup/{bid}/restore")
    return {"ok": True, "reverted": sel, "backup": bid}

# ------------------------------------------------------------------ terminal (commandes)
# noms propres à ces PC (core/private_rules.py ou config) ajoutés à la liste commune
_KEEP = "|".join(["grok", "cursor", "claude", "steam", "epic", "riot", "javaw", "minecraft", "tailscale"]
                 + [re.escape(x.lower()) for x in common.private("PROTECTED_PROCESSES", [])])
_RO_NAMES = "|".join(re.escape(x.lower()) for x in common.never_modify()) or r"(?!)"
RED = re.compile(r"(?ix)(\b(shutdown|restart-computer|stop-computer|reboot|halt|poweroff|format(\.com)?\s+[a-z]:|diskpart|bcdedit|"
                 r"cipher\s+/w|vssadmin|reg\s+(add|delete)\s+hklm|set-executionpolicy|start-process\b.*-verb\s+runas|runas\b|"
                 r"git\s+push|gh\s+pr\s+(create|merge)|rm\s+-rf\s+/(\s|$)|del\s+/s\s+/q\s+[a-z]:\\\s*$|rd\s+/s\s+/q\s+[a-z]:\\\s*$)|"
                 r"(taskkill|stop-process|kill|pkill|killall)\b.*\b(" + _KEEP + r")|"
                 r"(?:" + _RO_NAMES + r"))")
JOBS = {}
MAX_OUT = 400_000

class Job:
    def __init__(self, jid, cmd, cwd):
        self.id, self.cmd, self.cwd = jid, cmd, cwd
        self.out = []; self.size = 0; self.done = False; self.rc = None; self.started = time.time(); self.ended = None
        self.lock = threading.Lock(); self.proc = None; self.dropped = 0
    def add(self, s):
        with self.lock:
            self.out.append(s); self.size += len(s)
            while self.size > MAX_OUT and len(self.out) > 1:
                x = self.out.pop(0); self.size -= len(x); self.dropped += 1
    def public(self, since=0):
        with self.lock:
            base = self.dropped
            lines = self.out[max(0, since - base):] if since >= base else self.out[:]
            return {"id": self.id, "cmd": redact.redact(self.cmd), "cwd": self.cwd, "done": self.done, "rc": self.rc, "stopped": getattr(self, "stopped", False), "started": self.started,
                    "ended": self.ended, "next": base + len(self.out), "lines": [redact.redact(l) for l in lines], "dropped": base}

def check_cmd(cmd):
    c = (cmd or "").strip()
    if not c or len(c) > 4000:
        raise ValueError("commande vide ou trop longue")
    if RED.search(c):
        raise PermissionError(f"commande refusée par la liste rouge (redémarrage, arrêt de programmes protégés, push, droits admin, {common.protected_label()}…)")
    return c

def run(cmd, cwd, read_only=False, on_done=None):
    c = check_cmd(cmd)
    if read_only and re.search(r"(?i)\b(rm|del|rd|mv|move|ren|copy|cp|set-content|out-file|new-item|remove-item|git\s+(commit|reset|checkout|clean))\b|>", c):
        raise PermissionError("projet en lecture seule : commandes d'écriture refusées")
    jid = secrets.token_hex(6); j = Job(jid, c, cwd); JOBS[jid] = j
    if os.name == "nt":
        argv = ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
                "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $OutputEncoding=[Text.Encoding]::UTF8; " + c]   # accents lisibles dans l'app
        kw = {"creationflags": NOWIN | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
    else:
        argv = ["bash", "-lc", c]; kw = {"start_new_session": True}
    j.proc = subprocess.Popen(argv, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.PIPE, text=True,
                              encoding="utf-8", errors="replace", bufsize=1, env=dict(os.environ, CLAUDYBOT_JOB=jid), **kw)
    common.append_jsonl(common.state("code-jobs.jsonl"), {"ts": common.iso(), "job": jid, "cwd": cwd, "cmd": redact.redact(c)[:500]})
    def rd():
        for line in j.proc.stdout:
            j.add(line.rstrip("\n"))
        j.rc = j.proc.wait(); j.done = True; j.ended = time.time()
        common.append_jsonl(common.state("code-jobs.jsonl"), {"ts": common.iso(), "job": jid, "rc": j.rc, "secs": round(j.ended - j.started, 1)})
        if on_done:
            try: on_done(j)
            except Exception: pass
        for k in [k for k, v in JOBS.items() if v.done and time.time() - (v.ended or 0) > 6 * 3600]:
            JOBS.pop(k, None)
    threading.Thread(target=rd, daemon=True).start()
    return j

def job_input(jid, text):
    j = JOBS.get(jid)
    if not j or j.done:
        raise KeyError("commande terminée ou inconnue")
    j.proc.stdin.write((text or "") + "\n"); j.proc.stdin.flush(); j.add("› " + (text or ""))
    return {"ok": True}

def job_stop(jid):
    """Arrête uniquement le processus lancé par ce terminal (et ses enfants)."""
    j = JOBS.get(jid)
    if not j:
        raise KeyError("commande inconnue")
    if not j.done:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(j.proc.pid), "/T", "/F"], capture_output=True, creationflags=NOWIN)
        else:
            try: os.killpg(j.proc.pid, signal.SIGTERM)
            except Exception: j.proc.terminate()
        j.stopped = True; j.add("— arrêté —")
    return {"ok": True}

def jobs(cwd=None):
    return [{k: v for k, v in j.public(10**9).items() if k != "lines"} for j in JOBS.values() if not cwd or j.cwd == cwd]
