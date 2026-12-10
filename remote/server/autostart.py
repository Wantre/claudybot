"""Ouverture de l'app ClaudyBot à l'ouverture de session Windows (raccourci dans le dossier Démarrage de l'utilisateur).
Le serveur, lui, démarre déjà seul (raccourci ClaudyBot.lnk). Aucun droit admin. Retour arrière : supprimer le raccourci."""
import os, pathlib, shutil, subprocess

NAME = "ClaudyBot (app).lnk"

def _startup():
    return pathlib.Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"

def _browser():
    for p in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
              r"C:\Program Files\Google\Chrome\Application\chrome.exe"):
        if os.path.exists(p):
            return p
    return shutil.which("msedge") or shutil.which("chrome")

def status():
    st = _startup()
    return {"open_app": (st / NAME).exists(), "server": (st / "ClaudyBot.lnk").exists(), "browser": bool(_browser())}

def set_open_app(on, port):
    lnk = _startup() / NAME
    if not on:
        if lnk.exists():
            lnk.unlink()
        return status()
    b = _browser()
    if not b:
        raise ValueError("aucun navigateur Edge ou Chrome trouvé")
    from remote.server import pcapp   # 2.14.0 : même fenêtre d'app que le raccourci ClaudyBot (relance le serveur si besoin)
    pcapp._shortcut(lnk, pcapp._pythonw(), f'"{pcapp._launcher()}"', pcapp._icon(), pathlib.Path(pcapp._launcher()).parents[2], "Ouvre ClaudyBot")
    return status()
