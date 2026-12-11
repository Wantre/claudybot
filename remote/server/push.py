"""Web Push: VAPID keys in the vault (REMOTE_VAPID_PUBLIC / REMOTE_VAPID_PRIVATE), subscriptions in state/remote-push.json.
Encryption/signing is done by webpush.mjs (Node built-in crypto) — the private key is passed on stdin, never on argv or disk."""
import json, os, pathlib, shutil, subprocess, threading, time
from core import common, vault

JS = pathlib.Path(__file__).with_name("webpush.mjs")

def node():
    return shutil.which("node") or "node"

def public_key():
    return vault.get("REMOTE_VAPID_PUBLIC")

def generate():
    if public_key():
        return "déjà présentes"
    cp = subprocess.run([node(), str(JS), "gen"], capture_output=True, text=True, timeout=20, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    k = json.loads(cp.stdout)
    vault.set_secret("REMOTE_VAPID_PUBLIC", k["publicKey"])
    vault.set_secret("REMOTE_VAPID_PRIVATE", k["privateKey"])
    return "clés VAPID générées et rangées dans le coffre"

def _subs():
    return common.load_json(common.state("remote-push.json"), {"subs": []})

def subscribe(sub, login):
    if not isinstance(sub, dict) or not str(sub.get("endpoint", "")).startswith("https://") or not (sub.get("keys") or {}).get("p256dh"):
        return False
    db = _subs()
    db["subs"] = [s for s in db["subs"] if s["sub"]["endpoint"] != sub["endpoint"]] + [{"sub": sub, "login": login, "ts": common.iso()}]
    common.save_json(common.state("remote-push.json"), db)
    return True

def unsubscribe(endpoint):
    db = _subs(); db["subs"] = [s for s in db["subs"] if s["sub"]["endpoint"] != endpoint]
    common.save_json(common.state("remote-push.json"), db)

# ---------------------------------------------------------------- notifications : flux, réglages, Windows
KINDS = {"done": "Tours terminés", "perm": "Permissions demandées", "ask": "Questions et secrets des agents", "limit": "Limites et bascules de compte",
         "agent": "Agents (création, messages)", "routine": "Routines", "update": "Mises à jour de ClaudyBot", "test": "Test"}
_flock = threading.Lock()

def settings():
    d = common.load_json(common.state("notify-settings.json"), {}) or {}
    return {"kinds": {k: (d.get("kinds") or {}).get(k, True) for k in KINDS}, "windows": d.get("windows", True), "labels": KINDS}

def set_settings(patch):
    cur = settings(); d = {"kinds": cur["kinds"], "windows": cur["windows"]}
    for k, v in (patch.get("kinds") or {}).items():
        if k in KINDS:
            d["kinds"][k] = bool(v)
    if "windows" in patch:
        d["windows"] = bool(patch["windows"])
    common.save_json(common.state("notify-settings.json"), d)
    return settings()

def _feed_file():
    return common.state("notify-feed.json")

def feed(since=0.0, limit=50):
    items = (common.load_json(_feed_file(), {}) or {}).get("items", [])
    return [x for x in items if x["ts"] > float(since or 0)][-int(limit):]

def _append(item):
    with _flock:
        d = common.load_json(_feed_file(), {}) or {}
        items = (d.get("items") or [])[-299:]
        items.append(item)
        common.save_json(_feed_file(), {"items": items})

ME = lambda: ""   # nom du PC, branché par server.py

def _toast(title, body, url):
    """Notification Windows (centre de notifications) via WinRT, dans la session ouverte ; clic = ouvrir l'app."""
    if os.name != "nt":
        return
    port = (common.config().get("remote") or {}).get("port", 8791)
    link = f"http://127.0.0.1:{port}/{url.lstrip('/')}"
    x = lambda t: (t or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")
    xml = (f'<toast activationType="protocol" launch="{x(link)}"><visual><binding template="ToastGeneric"><text>{x(title)[:120]}</text>'
           f'<text>{x(body)[:240]}</text></binding></visual></toast>')
    ps = ("[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;"
          "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null;"
          "$x = New-Object Windows.Data.Xml.Dom.XmlDocument;"
          "$x.LoadXml((New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)).ReadToEnd());"   # accents intacts
          "$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';"
          "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x))")
    try:
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], input=xml, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except Exception:
        pass

def notify(title, body, url="/", kind="info", perm=None):
    st = settings()
    if kind in st["kinds"] and not st["kinds"][kind]:
        return 0
    item = {"ts": time.time(), "title": str(title)[:120], "body": str(body or "")[:240], "url": url or "/", "kind": kind, "pc": ME()}
    if perm:   # boutons Autoriser / Refuser dans la notification du téléphone
        item["perm"] = perm
    _append(item)
    if st["windows"] and not os.environ.get("CBR_NO_TOAST"):
        threading.Thread(target=_toast, args=(item["title"], item["body"], item["url"]), daemon=True).start()
    return _webpush(title, body, url)

def _webpush(title, body, url="/"):
    pub, priv = vault.get("REMOTE_VAPID_PUBLIC"), vault.get("REMOTE_VAPID_PRIVATE")
    if not (pub and priv):
        return 0
    subject = common.config().get("remote", {}).get("vapid_subject", "https://claudybot.invalid")
    sent = 0
    db = _subs()
    keep = []
    for s in db["subs"]:
        job = {"subscription": s["sub"], "payload": json.dumps({"title": title, "body": body[:180], "url": url}, ensure_ascii=False),
               "vapid": {"publicKey": pub, "privateKey": priv, "subject": subject}}
        try:
            cp = subprocess.run([node(), str(JS), "send"], input=json.dumps(job), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            r = json.loads(cp.stdout or "{}")
        except Exception:
            r = {}
        if r.get("gone"):
            continue
        sent += 1 if 200 <= r.get("status", 0) < 300 else 0
        keep.append(s)
    if len(keep) != len(db["subs"]):
        db["subs"] = keep; common.save_json(common.state("remote-push.json"), db)
    return sent
