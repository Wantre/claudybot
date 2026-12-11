"""App PC (2.14.0) : raccourcis « ClaudyBot » (menu Démarrer + bureau) qui ouvrent l'app dans sa propre fenêtre via
remote/pcapp/launch.pyw (relance le serveur s'il ne répond pas). Créés une seule fois automatiquement au démarrage du
serveur ; si Monsieur les supprime, ils ne reviennent pas tout seuls (bouton dans Réglages › App PC).
Aucun droit administrateur. Retour arrière : supprimer les deux raccourcis ClaudyBot.lnk (journal state/changes.jsonl)."""
import os, sys, pathlib, subprocess
from core import common

NAME = "ClaudyBot.lnk"
NOWIN = 0x08000000

def _launcher():
    return pathlib.Path(__file__).resolve().parents[1] / "pcapp" / "launch.pyw"

def _exe():
    """L'application Windows installée par ClaudyBot-Setup.exe (2.24), quand elle est là."""
    p = pathlib.Path(__file__).resolve().parents[2] / "app" / "ClaudyBot.exe"
    return p if p.is_file() else None

def _icon():
    return pathlib.Path(__file__).resolve().parents[1] / "pcapp" / "claudybot.ico"

def _pythonw():
    exe = pathlib.Path(sys.executable)
    w = exe.with_name("pythonw.exe")
    return str(w if w.exists() else exe)

def _folders():
    ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Environment]::GetFolderPath('Programs'); [Environment]::GetFolderPath('Desktop')"
    r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20, creationflags=NOWIN)
    lines = [l.strip() for l in r.stdout.splitlines()]
    menu = lines[0] if len(lines) > 0 and lines[0] else os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs")
    desk = lines[1] if len(lines) > 1 and lines[1] else os.path.join(os.environ.get("USERPROFILE", ""), "Desktop")
    if not os.environ.get("APPDATA") and not (len(lines) > 0 and lines[0]):
        raise OSError("dossiers Windows introuvables")
    return {"menu": pathlib.Path(menu), "bureau": pathlib.Path(desk)}

def _shortcut(lnk, target, args, icon, workdir, desc):
    ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CB_LNK);$s.TargetPath=$env:CB_EXE;$s.Arguments=$env:CB_ARGS;"
          "$s.IconLocation=$env:CB_ICO+',0';$s.WorkingDirectory=$env:CB_DIR;$s.Description=$env:CB_DESC;$s.WindowStyle=1;$s.Save()")
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], check=True, timeout=30, creationflags=NOWIN,
                   env=dict(os.environ, CB_LNK=str(lnk), CB_EXE=target, CB_ARGS=args, CB_ICO=str(icon), CB_DIR=str(workdir), CB_DESC=desc))

def status():
    try:
        f = _folders()
    except Exception as e:
        return {"available": False, "error": str(e)}
    from remote.server import autostart
    return {"available": os.name == "nt" and _launcher().exists(), "menu": (f["menu"] / NAME).exists(), "bureau": (f["bureau"] / NAME).exists(),
            "browser": bool(autostart._browser()), "pc": common.hostname() if hasattr(common, "hostname") else None,
            "auto_done": common.state("pcapp.json").exists()}

def install(where=("menu", "bureau")):
    if os.name != "nt":
        raise ValueError("App PC : Windows seulement")
    f = _folders(); made = []
    for k in where:
        lnk = f[k] / NAME
        if _exe():
            _shortcut(lnk, str(_exe()), "", _exe(), common.root(), "ClaudyBot")
        else:
            _shortcut(lnk, _pythonw(), f'"{_launcher()}"', _icon(), common.root(), "ClaudyBot : l'app dans sa fenêtre")
        made.append(str(lnk))
    common.save_json(common.state("pcapp.json"), {"ts": common.iso(), "shortcuts": made})
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "pcapp-install", "target": made, "by": "remote.pcapp",
                                                         "undo": "supprimer " + " et ".join(made)})
    return status()

def uninstall():
    f = _folders(); gone = []
    for k in ("menu", "bureau"):
        lnk = f[k] / NAME
        if lnk.exists():
            lnk.unlink(); gone.append(str(lnk))
    common.save_json(common.state("pcapp.json"), {"ts": common.iso(), "shortcuts": [], "removed": gone})
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "pcapp-uninstall", "target": gone, "by": "remote.pcapp"})
    return status()

def ensure():
    """Au démarrage du serveur : crée les raccourcis une seule fois (jamais recréés si Monsieur les a retirés).
    Un raccourci déjà là n'est jamais écrasé : il peut appartenir à une autre installation (ou à un essai)."""
    if os.name != "nt" or common.state("pcapp.json").exists() or (common.config().get("remote", {}) or {}).get("pcapp_auto") is False:
        return
    try:
        f = _folders()
        install(tuple(k for k in ("menu", "bureau") if not (f[k] / NAME).exists()))
    except Exception as e:
        common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "pcapp-install-failed", "error": str(e)[:200], "by": "remote.pcapp"})

def handle_get(p, q, J):
    if p == "/api/pcapp":
        return J(status()) or True
    return False

def handle_post(p, b, login, J):
    from remote.server import auth
    try:
        if p == "/api/pcapp/install":
            auth.audit("pcapp-install", login=login); return J(install()) or True
        if p == "/api/pcapp/uninstall":
            auth.audit("pcapp-uninstall", login=login); return J(uninstall()) or True
        if p == "/api/pcapp/open":   # ouvrir la fenêtre sur ce PC (depuis le téléphone, par exemple)
            auth.audit("pcapp-open", login=login)
            cmd = [str(_exe())] if _exe() else [_pythonw(), str(_launcher())]
            subprocess.Popen(cmd, cwd=str(common.root()), creationflags=NOWIN | 0x00000008)
            return J({"ok": True}) or True
    except (ValueError, OSError, subprocess.SubprocessError) as e:
        return J({"error": str(e)[:200]}, 400) or True
    return False
