"""Cloud de Claude (2.24.0), uniquement par les voies officielles de la commande `claude`.

- créer : `claude --cloud "tâche"` exige un vrai terminal : il s'ouvre dans l'application, et c'est Monsieur qui répond aux
  éventuelles questions de Claude (première configuration, confiance du dossier) ; ClaudyBot ne répond à aucune.
- écrire à une conversation existante : `claude -p --cloud <id>` (le message est mis en file, la réponse se lit sur claude.ai) ;
- lister : Claude ne fournit pas de liste à une application. ClaudyBot garde celles créées ou ajoutées ici, et montre les
  conversations de ce PC que l'application Claude reflète sur claude.ai (lues dans ses fiches, en lecture seule)."""
import glob, json, os, pathlib, re, subprocess, threading, time
from core import common, redact, runner as core_runner

SID = re.compile(r"(?:session|cse)_[A-Za-z0-9]{12,60}")
LINK = re.compile(r"^(?:https?://)?(?:www\.)?claude\.ai/code/((?:session|cse)_[A-Za-z0-9]{12,60})(?:[?#/].*)?$")
NOWIN = 0x08000000
_lock = threading.Lock()


def _file():
    return common.state("cloud.json")


def _load():
    return common.load_json(_file(), {}) or {}


def _norm(sid):
    return "session_" + sid.split("_", 1)[1]


def url_of(sid):
    return "https://claude.ai/code/" + _norm(sid)


def parse(text):
    """Lien claude.ai/code ou identifiant de session → identifiant."""
    s = str(text or "").strip()
    m = LINK.match(s)
    if m:
        return _norm(m.group(1))
    if SID.fullmatch(s):
        return _norm(s)
    raise ValueError("collez le lien de la conversation (https://claude.ai/code/session_…) ou son identifiant")


def add(link, title=None, source="ajoutée", project=None):
    sid = parse(link)
    with _lock:
        d = _load()
        x = d.get(sid) or {"id": sid, "added": common.iso(), "source": source}
        t = " ".join(str(title or "").split())[:90]
        x.update(title=t or x.get("title") or "Conversation cloud", project=project or x.get("project"), updated=common.iso())
        d[sid] = x
        common.save_json(_file(), d)
    return {**x, "url": url_of(sid)}


def remove(sid):
    """Retire la conversation de la liste de ClaudyBot ; elle reste intacte sur claude.ai."""
    with _lock:
        d = _load()
        x = d.pop(parse(sid), None)
        common.save_json(_file(), d)
    return {"ok": True, "removed": bool(x)}


def _desktop_roots():
    if os.environ.get("CBR_DESKTOP_DIR"):   # banc d'essai
        return [os.environ["CBR_DESKTOP_DIR"]]
    out = []
    if os.environ.get("LOCALAPPDATA"):
        out += glob.glob(os.path.join(os.environ["LOCALAPPDATA"], "Claude-Data", "*", "claude-code-sessions"))
    if os.environ.get("APPDATA"):
        out.append(os.path.join(os.environ["APPDATA"], "Claude", "claude-code-sessions"))
    return [p for p in out if os.path.isdir(p)]


def mirrored(limit=60):
    """Conversations de ce PC visibles sur claude.ai, d'après les fiches de l'application Claude (lecture seule)."""
    out = {}
    for root in _desktop_roots():
        for f in glob.glob(os.path.join(root, "*", "*", "local_*.json")):
            d = common.load_json(pathlib.Path(f), None)
            if not isinstance(d, dict):
                continue
            ids = [i for i in d.get("bridgeSessionIds") or [] if isinstance(i, str) and SID.fullmatch(i)]
            if not ids or d.get("isArchived"):
                continue
            out[d.get("cliSessionId") or ids[-1]] = {
                "session": d.get("cliSessionId"), "title": str(d.get("title") or "Conversation")[:90], "url": url_of(ids[-1]),
                "project": pathlib.PureWindowsPath(d.get("cwd") or "").name or None, "starred": bool(d.get("isStarred")),
                "updated": d.get("lastActivityAt") or d.get("createdAt")}
    return sorted(out.values(), key=lambda x: x.get("updated") or 0, reverse=True)[:limit]


def listing():
    mine = sorted(({**x, "url": url_of(x["id"])} for x in _load().values()), key=lambda x: x.get("updated") or "", reverse=True)
    return {"sessions": mine, "mirrored": mirrored(), "windows": os.name == "nt", "gallery": "https://claude.ai/code"}


def _env():
    return {k: v for k, v in os.environ.items() if not (k.startswith("CLAUDE") and k not in ("CLAUDE_CONFIG_DIR",))}


def send(sid, message):
    sid = parse(sid)
    message = str(message or "").strip()
    if not message:
        raise ValueError("message vide")
    if len(message) > 20_000:
        raise ValueError("message trop long (20 000 caractères au plus)")
    try:
        r = subprocess.run([*core_runner.claude_argv(), "-p", "--cloud", sid, "--output-format", "json"], input=message, capture_output=True,
                           text=True, encoding="utf-8", errors="replace", timeout=90, env=_env(), cwd=str(common.state()),
                           creationflags=NOWIN if os.name == "nt" else 0)
    except subprocess.TimeoutExpired:
        raise ValueError("claude n'a pas répondu en 90 secondes")
    try:
        out = json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        out = {"ok": False, "error": (r.stderr or r.stdout or f"code {r.returncode}").strip()[-300:]}
    if not out.get("ok"):
        raise ValueError(redact.redact(str(out.get("error") or "envoi refusé"))[:300])
    with _lock:
        d = _load()
        if sid in d:
            d[sid]["updated"] = common.iso()
            common.save_json(_file(), d)
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "cloud-send", "target": sid, "chars": len(message), "by": "remote.cloud"})
    return {"ok": True, "url": url_of(sid)}


def new(cwd, task, cols=100, rows=30):
    """Ouvre le terminal où `claude --cloud` crée la conversation ; son lien est noté dès qu'il s'affiche."""
    from remote.server import conpty
    task = " ".join(str(task or "").split())
    if not task:
        raise ValueError("décrivez la tâche")
    if len(task) > 4000:
        raise ValueError("tâche trop longue (4 000 caractères au plus)")
    if task.startswith("-") or SID.match(task) or task.lower().startswith(("http://", "https://", "claude.ai")):
        raise ValueError("la tâche ne doit pas commencer par un tiret, un lien ou un identifiant")
    if not conpty.available():
        raise ValueError("la création demande le terminal Windows ; créez la conversation sur claude.ai puis ajoutez son lien")
    cmd = subprocess.list2cmdline([*core_runner.claude_argv(), "--cloud", task])
    conpty._gc()
    with conpty.LOCK:
        if len([s for s in conpty.SESSIONS.values() if not s.done]) >= 8:
            raise ValueError("8 terminaux ouverts au maximum : fermez-en un")
        p = conpty.Pty(cwd, int(cols), int(rows), shell=cmd)
        conpty.SESSIONS[p.id] = p
    project = pathlib.PureWindowsPath(cwd).name

    def watch():
        since, text, end = 0, "", time.time() + 900
        while time.time() < end:
            r = p.read(since, 5)
            since = r["next"]
            text = (text + r["data"])[-20_000:]
            plain = re.sub(r"\x1b(\][^\x07]*(\x07|\x1b\\)|\[[0-9;?<>=]*[ -/]*[@-~]|.)", "", text)
            m = re.search(r"claude\.ai/code/((?:session|cse)_[A-Za-z0-9]{12,60})", plain)
            if m:
                add(m.group(1), task[:90], "créée", project)
                return
            if r["done"]:
                return
    threading.Thread(target=watch, daemon=True).start()
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "cloud-new", "target": project, "by": "remote.cloud"})
    return {"pty": p.id, "cwd": cwd, "project": project}
