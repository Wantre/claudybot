"""Applique une mise à jour déjà vérifiée, pendant que le serveur est arrêté (2.21.0). Autonome : bibliothèque standard
seulement, copié hors du code remplacé. Si la nouvelle version ne répond pas, l'ancienne est remise et relancée."""
import ctypes, json, os, pathlib, shutil, subprocess, sys, time, urllib.request

PARTS = ("remote", "core")   # jamais la configuration, jamais les données


def log(plan, text):
    with open(plan["log"], "a", encoding="utf-8") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + text + "\n")


def result(plan, state, detail=""):
    p = pathlib.Path(plan["result"])
    p.write_text(json.dumps({"ts": time.time(), "state": state, "from": plan["from"], "to": plan["expect"], "kind": plan["kind"],
                             "detail": detail}, ensure_ascii=False), encoding="utf-8")


def gone(pid, seconds):
    if os.name != "nt":
        return True
    k = ctypes.windll.kernel32
    h = k.OpenProcess(0x00100000, False, int(pid))   # SYNCHRONIZE
    if not h:
        return True
    try:
        return k.WaitForSingleObject(h, int(seconds * 1000)) == 0
    finally:
        k.CloseHandle(h)


def copy(src, dst):
    for part in PARTS:
        s = pathlib.Path(src) / part
        if not s.is_dir():
            continue
        for f in s.rglob("*"):
            if not f.is_file() or "__pycache__" in f.parts or f.suffix == ".pyc":
                continue
            t = pathlib.Path(dst) / f.relative_to(src)
            t.parent.mkdir(parents=True, exist_ok=True)
            for attempt in range(20):
                try:
                    shutil.copy2(f, t)
                    break
                except PermissionError:
                    if attempt == 19:
                        raise
                    time.sleep(0.5)


def start(plan):
    flags = 0x08000000 | 0x00000200   # sans fenêtre, nouveau groupe
    kw = dict(cwd=plan["cwd"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    if os.name != "nt":
        return subprocess.Popen(plan["argv"], **kw)
    try:
        return subprocess.Popen(plan["argv"], creationflags=flags | 0x01000000, **kw)   # hors du « job » de lancement
    except OSError:
        return subprocess.Popen(plan["argv"], creationflags=flags, **kw)


def answers(plan, seconds):
    end = time.time() + seconds
    while time.time() < end:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{plan['port']}/api/hello", timeout=3) as r:
                if json.loads(r.read()).get("v") == plan["expect"]:
                    return True
        except Exception:
            pass
        time.sleep(1)
    return False


def main(path):
    plan = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    log(plan, f"{plan['kind']} {plan['from']} -> {plan['expect']}")
    if not gone(plan["pid"], 60):
        result(plan, "annulée", "le serveur ne s'est pas arrêté")
        return 1
    try:
        copy(plan["code"], plan["backup"])
        copy(plan["new"], plan["code"])
    except Exception as e:
        log(plan, f"copie impossible : {e!r}")
        try:
            copy(plan["backup"], plan["code"])
        finally:
            start(plan)
            result(plan, "annulée", "copie impossible : l'ancienne version est restée")
        return 1
    proc = start(plan)
    if answers(plan, plan.get("wait", 60)):
        log(plan, "nouvelle version en ligne")
        result(plan, "réussie")
        return 0
    log(plan, "la nouvelle version ne répond pas : retour à l'ancienne")
    try:
        proc.kill()
    except OSError:
        pass
    time.sleep(1.5)
    copy(plan["backup"], plan["code"])
    start(plan)
    result(plan, "annulée", "la nouvelle version ne démarrait pas : l'ancienne a été remise")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
