"""ClaudyBot : fenêtre d'app sur le PC (2.14.0).
Vérifie que le serveur local répond (le relance sinon, sans rien tuer), puis ouvre l'app dans sa propre fenêtre
(Edge ou Chrome en mode application : pas de barre d'adresse, icône et entrée dans la barre des tâches à part).
Profil séparé (connexion par PIN gardée) dans <racine>/state/pcapp-profile. Aucun droit administrateur."""
import json, os, pathlib, subprocess, sys, time, urllib.request, webbrowser

ROOT = pathlib.Path(__file__).resolve().parents[2]          # <racine>/remote/pcapp/launch.pyw -> <racine>
NOWIN = 0x08000000

def port():
    for f in ("claudybot.local.json", "claudybot.config.json"):
        try:
            p = json.loads((ROOT / "config" / f).read_text(encoding="utf-8-sig")).get("remote", {}).get("port")
            if p:
                return int(p)
        except Exception:
            pass
    return 8791

def alive(url):
    try:
        rq = urllib.request.Request(url + "api/hello", headers={"X-CBR": "1"})
        with urllib.request.urlopen(rq, timeout=3) as r:
            return json.loads(r.read()).get("app") == "claudybot-remote"
    except Exception:
        return False

def browser():
    for p in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
              os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\Application\msedge.exe"),
              r"C:\Program Files\Google\Chrome\Application\chrome.exe", os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe")):
        if os.path.exists(p):
            return p
    return None

def main():
    url = f"http://127.0.0.1:{port()}/"
    if not alive(url):
        srv = ROOT / "remote" / "server" / "server.py"
        exe = pathlib.Path(sys.executable)
        pyw = exe.with_name("pythonw.exe") if exe.with_name("pythonw.exe").exists() else exe
        subprocess.Popen([str(pyw), str(srv), "--replace"], cwd=str(ROOT), creationflags=NOWIN | 0x00000008)   # DETACHED_PROCESS
        for _ in range(60):
            time.sleep(0.5)
            if alive(url):
                break
    b = browser()
    if not b:
        webbrowser.open(url); return
    prof = ROOT / "state" / "pcapp-profile"; prof.mkdir(parents=True, exist_ok=True)
    args = [b, f"--app={url}", f"--user-data-dir={prof}", "--no-first-run", "--no-default-browser-check", "--disable-features=Translate",
            "--window-size=1440,920"]
    if "--min" in sys.argv:
        args.append("--start-minimized")
    subprocess.Popen(args, creationflags=NOWIN)

if __name__ == "__main__":
    main()
