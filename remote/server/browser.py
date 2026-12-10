"""Navigateur des agents (2.17.0) : un Chromium sans fenêtre, avec un profil séparé par agent (cookies isolés de ceux de
Monsieur et des autres agents), piloté par les outils browser_* ; Monsieur voit la page en direct et peut prendre la main.

Bac à sable : sites publics seulement (jamais le PC, le tailnet ni le réseau local), aucun téléchargement, aucune fenêtre
sur le bureau. L'agent ne peut pas remplir un champ de mot de passe ou de carte bancaire : Monsieur le fait lui-même."""
import base64, os, queue, re, shutil, threading, time, urllib.parse
from core import common
from remote.server import webread, netguard, logs

W, H = 1280, 800
IDLE = 900
MAX_OPEN = 3
KEY = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_jobs = queue.Queue()
_thread = None
_lock = threading.Lock()
S = {}   # key -> {ctx, page, url, title, used, held, shot, shot_at, refs}

SNAP = r"""() => {
  document.querySelectorAll("[data-cbref]").forEach((e) => e.removeAttribute("data-cbref"));
  const sel = "a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[role=option],[contenteditable=true],[onclick]";
  const clean = (t) => (t || "").replace(/\s+/g, " ").trim().slice(0, 90);
  const vis = [], below = [];
  for (const e of document.querySelectorAll(sel)) {
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    if (r.width < 3 || r.height < 3 || cs.visibility === "hidden" || cs.display === "none" || e.disabled) continue;
    (r.bottom > 0 && r.top < innerHeight ? vis : below).push(e);
  }
  const out = [];
  [...vis, ...below].slice(0, 90).forEach((e, i) => {
    const ref = "e" + (i + 1); e.setAttribute("data-cbref", ref);
    const tag = e.tagName.toLowerCase(), type = (e.getAttribute("type") || "").toLowerCase();
    const label = e.labels && e.labels[0] ? e.labels[0].innerText : "";
    const secret = type === "password" || /^cc-|one-time-code|current-password|new-password/.test(e.getAttribute("autocomplete") || "")
      || /card.?number|cardnumber|cvv|cvc|iban|passw|mot.?de.?passe/i.test(`${e.name || ""} ${e.id || ""} ${e.placeholder || ""} ${label}`) && (tag === "input" || tag === "textarea");
    const r = e.getBoundingClientRect();
    out.push({ ref, kind: tag === "a" ? "lien" : tag === "input" ? type || "texte" : tag === "button" ? "bouton" : tag,
      name: clean(e.getAttribute("aria-label") || label || e.innerText || e.placeholder || (type === "submit" || type === "button" ? e.value : "") || e.title || e.name),
      value: tag === "input" || tag === "textarea" || tag === "select" ? (secret ? "" : clean(e.value)) : undefined,
      secret: secret || undefined, visible: r.bottom > 0 && r.top < innerHeight });
  });
  return { elements: out, text: (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").slice(0, 5000),
           scroll: Math.round(scrollY), height: Math.round(document.documentElement.scrollHeight) };
}"""


def _allow_local():
    return os.environ.get("CBR_BROWSER_ALLOW_LOCAL") == "1"   # banc de test seulement


def check_url(url):
    url = str(url or "").strip()
    if url and "://" not in url:
        url = "https://" + url
    u = urllib.parse.urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ValueError("adresse http(s) attendue")
    if not (_allow_local() and u.hostname == "127.0.0.1") and not webread._public(u.hostname):
        raise ValueError("adresse refusée (réseau local ou privé)")
    return url


def _worker():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        while True:
            try:
                job = _jobs.get(timeout=30)
            except queue.Empty:
                _reap()
                continue
            fn, box = job
            try:
                box["result"] = fn(pw)
            except Exception as e:
                box["error"] = e
            box["done"].set()


def _run(fn, timeout=60):
    """Playwright n'a qu'un seul fil : tout passe par lui."""
    global _thread
    with _lock:
        if not _thread or not _thread.is_alive():
            _thread = threading.Thread(target=_worker, daemon=True, name="navigateur")
            _thread.start()
    box = {"done": threading.Event()}
    _jobs.put((fn, box))
    if not box["done"].wait(timeout):
        raise TimeoutError("le navigateur ne répond pas")
    if "error" in box:
        raise box["error"]
    return box["result"]


def _profile(key):
    d = common.state("browser", key)
    d.mkdir(parents=True, exist_ok=True)
    return d


def _close(key):
    s = S.pop(key, None)
    if s:
        try:
            s["ctx"].close()
        except Exception:
            pass


def _reap():
    for k, s in list(S.items()):
        if not s["held"] and time.time() - s["used"] > IDLE:
            _close(k)


def _gate(route):
    u = urllib.parse.urlsplit(route.request.url)
    if u.scheme in ("data", "blob"):
        return route.continue_()
    if u.scheme in ("http", "https") and ((_allow_local() and u.hostname == "127.0.0.1") or webread._public(u.hostname)):
        return route.continue_()
    return route.abort()


def _open_ctx(pw, key):
    if key in S:
        return S[key]
    while len(S) >= MAX_OPEN:
        free = [k for k in S if not S[k]["held"]] or list(S)
        _close(min(free, key=lambda k: S[k]["used"]))
    last = None
    for c in webread._candidates():
        kw = {} if c is None else {"executable_path": c[1]} if c[0] == "exe" else {"channel": c[1]}
        out = netguard.proxy()
        try:
            ctx = pw.chromium.launch_persistent_context(str(_profile(key)), headless=True, accept_downloads=False, locale="fr-FR",
                                                        viewport={"width": W, "height": H}, proxy=out["proxy"],
                                                        args=["--disable-blink-features=AutomationControlled", *out["args"]], **kw)
            break
        except Exception as e:
            last = e
    else:
        raise last or RuntimeError("aucun navigateur sur ce PC")
    ctx.route("**/*", _gate)
    ctx.set_default_timeout(12000)
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    S[key] = {"ctx": ctx, "page": page, "url": "", "title": "", "used": time.time(), "held": False, "refs": {}}
    ctx.on("page", lambda p: S.get(key) and S[key].__setitem__("page", p))   # lien ouvert dans un nouvel onglet : on le suit
    return S[key]


def _settle(s):
    p = s["page"]
    try:
        p.wait_for_load_state("domcontentloaded", timeout=12000)
        p.wait_for_load_state("networkidle", timeout=2500)
    except Exception:
        pass
    s["used"] = time.time()
    try:
        s["url"], s["title"] = p.url, p.title()
    except Exception:
        pass
    return {"url": s["url"], "title": s["title"]}


def _need(key):
    s = S.get(key)
    if not s:
        raise ValueError("aucune page ouverte : commence par browser_open")
    return s


def _snapshot(s):
    d = s["page"].evaluate(SNAP)
    s["refs"] = {e["ref"]: e for e in d["elements"]}
    return {"url": s["page"].url, "title": s["page"].title(), **d}


def _check_key(key):
    key = str(key or "claude").lower()
    if not KEY.match(key):
        raise ValueError("navigateur inconnu")
    return key


def act(key, action, args=None, human=False):
    """Une action. human=True : Monsieur depuis l'app (mots de passe permis, jamais journalisés)."""
    key, a = _check_key(key), args or {}

    def job(pw):
        if action == "close":
            _close(key)
            return {"ok": True, "closed": True}
        if action == "forget":
            _close(key)
            shutil.rmtree(common.state("browser", key), ignore_errors=True)
            return {"ok": True}
        if action == "open":
            url = check_url(a.get("url"))
            s = _open_ctx(pw, key)
            if s["held"] and not human:
                return {"error": HELD}
            s["page"].goto(url, wait_until="domcontentloaded", timeout=25000)
            _settle(s)
            return {**_snapshot(s)}
        s = _need(key)
        if action in ("hold", "release"):
            s["held"] = action == "hold"
            s["used"] = time.time()
            return {"ok": True, "held": s["held"]}
        if action == "shot":
            s["used"] = time.time() if human else s["used"]
            try:
                s["url"], s["title"] = s["page"].url, s["page"].title()
            except Exception:
                pass
            return s["page"].screenshot(type="jpeg", quality=int(a.get("quality") or 60), scale="css")
        if s["held"] and not human:
            return {"error": HELD}
        p = s["page"]
        if action == "look":
            _settle(s)
            out = _snapshot(s)
            if a.get("image"):
                out["_image"] = base64.b64encode(p.screenshot(type="jpeg", quality=55, scale="css")).decode()
            return out
        if action == "click":
            if a.get("ref"):
                if a["ref"] not in s["refs"]:
                    return {"error": "repère inconnu : refais browser_look"}
                p.locator(f'[data-cbref="{a["ref"]}"]').first.click()
            else:
                x, y = float(a.get("x", -1)), float(a.get("y", -1))
                if not (0 <= x <= W and 0 <= y <= H):
                    return {"error": f"point hors de la page (0-{W} × 0-{H})"}
                p.mouse.click(x, y)
        elif action == "type":
            text = str(a.get("text", ""))[:4000]
            if human and not a.get("ref"):
                p.keyboard.type(text)
            else:
                e = s["refs"].get(a.get("ref"))
                if not e:
                    return {"error": "repère inconnu : refais browser_look"}
                if e.get("secret") and not human:
                    return {"error": "champ de mot de passe ou de paiement : Monsieur doit le remplir lui-même. Demande-lui de prendre la main (écran Navigateur)."}
                p.locator(f'[data-cbref="{a["ref"]}"]').first.fill(text)
            if a.get("submit"):
                p.keyboard.press("Enter")
        elif action == "key":
            k = str(a.get("key"))
            if k not in ("Enter", "Tab", "Escape", "Backspace", "ArrowDown", "ArrowUp"):
                return {"error": "touche non permise"}
            p.keyboard.press(k)
        elif action == "scroll":
            p.mouse.wheel(0, -600 if a.get("direction") == "up" else 600)
            p.wait_for_timeout(250)
        elif action == "back":
            p.go_back(wait_until="domcontentloaded")
        else:
            return {"error": "action inconnue"}
        p.wait_for_timeout(200)
        _settle(s)
        return {"ok": True, **_snapshot(s)} if not human else {"ok": True, "url": s["url"], "title": s["title"]}

    try:
        return _run(job)
    except ValueError as e:
        return {"error": str(e)}
    except Exception as e:
        logs.log("error", f"navigateur {action}: {type(e).__name__}")   # jamais le texte tapé
        return {"error": f"le navigateur a échoué : {type(e).__name__}: {str(e).splitlines()[0][:160]}"}


HELD = "Monsieur a pris la main sur le navigateur : attends qu'il la rende (préviens-le si besoin), puis refais browser_look."


def sessions():
    return [{"key": k, "url": s["url"], "title": s["title"], "held": s["held"], "idle": int(time.time() - s["used"])} for k, s in list(S.items())]


def describe(key, args):
    """Nom lisible de la cible d'une action, pour la carte d'autorisation."""
    s = S.get(str(key or "claude").lower())
    if not s:
        return {}
    out = {"page": (s["title"] or s["url"])[:90]}
    e = s["refs"].get((args or {}).get("ref"))
    if e:
        out["element"] = f"{e['kind']} « {e['name']} »"
    return out
