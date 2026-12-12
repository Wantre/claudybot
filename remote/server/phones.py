"""Téléphones qui ouvrent ClaudyBot sur ce PC, avec la version de leur application Android (2.31) : sert à l'écran Mises à jour.
On ne garde que le modèle annoncé par Android, la version de l'application et la date. Rien d'autre."""
import re, threading, time

from core import common

LOCK = threading.Lock()
_SEEN = {}   # modèle -> (version, heure du dernier enregistrement) : évite d'écrire à chaque requête
KEEP = 12


def _file():
    return common.state("phones.json")


def parse(ua):
    """(modèle, Android, version de l'application) d'après l'agent de navigation du WebView, ou None."""
    app = re.search(r"ClaudyBotApp/(\d+\.\d+\.\d+)", ua or "")
    if not app:
        return None
    dev = re.search(r"Android ([\d.]+); ([^;)]{1,60})", ua)
    model = re.sub(r"\s*Build/\S+", "", dev.group(2)).strip() if dev else "Téléphone"
    model = re.sub(r"[^\w .+\-]", "", model).strip()[:40] or "Téléphone"
    return model, (dev.group(1) if dev else ""), app.group(1)


def note(ua):
    p = parse(ua)
    if not p:
        return
    model, android, version = p
    now = time.time()
    hit = _SEEN.get(model)
    if hit and hit[0] == version and now - hit[1] < 600:
        return
    with LOCK:
        _SEEN[model] = (version, now)
        data = common.load_json(_file(), {}) or {}
        data[model] = {"name": model, "android": android, "apk": version, "seen": now}
        for old in sorted(data, key=lambda k: data[k].get("seen", 0))[:-KEEP]:
            data.pop(old, None)
        common.save_json(_file(), data)


def listing():
    data = common.load_json(_file(), {}) or {}
    return sorted(data.values(), key=lambda x: -x.get("seen", 0))
