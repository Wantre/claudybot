"""Lecture réelle d'une page web pour les agents (outil web_page) : un vrai navigateur (Chromium sans fenêtre, via Playwright
déjà présent sur le PC) pour les sites dynamiques ou qui bloquent les robots (Amazon, Fnac, Leboncoin, sites de transport…),
sinon une lecture HTTP simple. Rend : titre, description, image, produits détectés (JSON-LD, Amazon), texte principal, liens.
Sécurité : http/https publics uniquement (jamais le PC, le tailnet ni le réseau local, à chaque requête de la page),
pas d'images/polices/vidéos chargées, 2 navigateurs au plus en même temps, résultat gardé 10 min."""
import html as _html, json, re, threading, time, urllib.parse
from remote.server import richui, netguard

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36")
_sem = threading.BoundedSemaphore(2)
_cache, _pub = {}, {}
TTL = 600

JS = r"""() => {
  const q = (s, r = document) => r.querySelector(s);
  const meta = (n) => (q(`meta[property="${n}"]`) || q(`meta[name="${n}"]`))?.content || "";
  const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
  const products = [];
  const walk = (o) => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o)) return o.forEach(walk);
    const t = [].concat(o["@type"] || []);
    if (t.includes("Product")) {
      const of = [].concat(o.offers || [])[0] || {};
      const cur = of.priceCurrency || "";
      products.push({ title: clean(o.name), price: of.price ? `${of.price} ${cur}`.trim() : of.lowPrice ? `dès ${of.lowPrice} ${cur}`.trim() : undefined,
        image: [].concat(o.image || [])[0]?.url || [].concat(o.image || [])[0], url: o.url || of.url || location.href,
        rating: o.aggregateRating?.ratingValue, reviews: o.aggregateRating?.reviewCount || o.aggregateRating?.ratingCount, merchant: of.seller?.name });
    }
    if (o["@graph"]) walk(o["@graph"]);
    if (Array.isArray(o.itemListElement)) walk(o.itemListElement.map((x) => x.item || x));
  };
  document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => { try { walk(JSON.parse(s.textContent)); } catch (e) {} });
  document.querySelectorAll('[data-component-type="s-search-result"]').forEach((el) => {
    if (products.length >= 24) return;
    const a = el.querySelector("h2 a, a.a-link-normal.s-no-outline, a.a-link-normal");
    const t = clean(el.querySelector("h2 span")?.textContent || el.querySelector("h2")?.textContent);
    const price = clean(el.querySelector(".a-price:not(.a-text-price) .a-offscreen")?.textContent);
    const old = clean(el.querySelector(".a-price.a-text-price .a-offscreen")?.textContent);
    if (t) products.push({ title: t, price: price || undefined, old_price: old && old !== price ? old : undefined,
      rating: clean(el.querySelector(".a-icon-alt")?.textContent) || undefined,
      reviews: clean(el.querySelector("[data-csa-c-content-id*='ratings'] span, .a-size-base.s-underline-text")?.textContent) || undefined,
      image: el.querySelector("img.s-image")?.getAttribute("src") || undefined,
      url: a ? new URL(a.getAttribute("href"), location.href).href : undefined, merchant: "Amazon" });
  });
  if (!products.length && q("#productTitle")) products.push({ title: clean(q("#productTitle").textContent),
    price: clean(q(".a-price .a-offscreen")?.textContent) || undefined, rating: q("#acrPopover")?.title || undefined,
    reviews: clean(q("#acrCustomerReviewText")?.textContent) || undefined, image: q("#landingImage")?.getAttribute("src") || undefined,
    url: location.href, merchant: "Amazon" });
  const main = q("main") || q("article") || q("[role=main]") || document.body;
  const text = (main?.innerText || "").replace(/\n{3,}/g, "\n\n").slice(0, 14000);
  const links = [...document.querySelectorAll("a[href]")].map((a) => ({ t: clean(a.innerText).slice(0, 90), u: a.href }))
    .filter((l) => l.t && /^https?:/.test(l.u)).slice(0, 40);
  const head = (document.body?.innerText || "").slice(0, 3000);
  const captcha = /captcha|robot check|saisissez les caract[eè]res|v[ée]rifiez que vous [eê]tes un humain|are you a human/i.test(head);
  return { title: clean(document.title), description: meta("og:description") || meta("description"), image: meta("og:image"),
           products, text, links, captcha };
}"""


def _public(host):
    host = (host or "").lower()
    v = _pub.get(host)
    if v and time.time() - v[1] < 600:
        return v[0]
    ok = bool(host) and richui._public(host)
    _pub[host] = (ok, time.time())
    return ok


def _check(url):
    u = urllib.parse.urlsplit(str(url or "").strip())
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ValueError("adresse http(s) attendue")
    if not _public(u.hostname):
        raise PermissionError("adresse refusée (réseau local ou privé)")
    return urllib.parse.urlunsplit(u)


_exe = []

def _candidates():
    """Navigateurs utilisables, du plus léger au plus sûr : celui de Playwright, une autre version déjà téléchargée, puis Edge."""
    import glob, os
    base = os.path.join(os.environ.get("LOCALAPPDATA", ""), "ms-playwright")
    shells = sorted(glob.glob(os.path.join(base, "chromium_headless_shell-*", "chrome-headless-shell-win64", "chrome-headless-shell.exe")), reverse=True)
    full = sorted(glob.glob(os.path.join(base, "chromium-*", "chrome-win64", "chrome.exe")), reverse=True)
    return [None] + [("exe", x) for x in shells + full] + [("channel", "msedge"), ("channel", "chrome")]

def _launch(pw):
    out = netguard.proxy()   # chaque connexion est vérifiée, redirections comprises
    args = ["--disable-blink-features=AutomationControlled", *out["args"]]
    px = out["proxy"]
    last = None
    for c in (_exe[:1] or _candidates()):
        try:
            if c is None:
                br = pw.chromium.launch(headless=True, args=args, proxy=px)
            elif c[0] == "exe":
                br = pw.chromium.launch(headless=True, args=args, proxy=px, executable_path=c[1])
            else:
                br = pw.chromium.launch(headless=True, args=args, proxy=px, channel=c[1])
            if not _exe:
                _exe.append(c)   # on retient celui qui marche
            return br
        except Exception as e:
            last = e
            if _exe:
                _exe.clear()
                return _launch(pw)
    raise last or RuntimeError("aucun navigateur")

def _browser(url, timeout):
    from playwright.sync_api import sync_playwright
    with _sem:
        with sync_playwright() as pw:
            br = _launch(pw)
            try:
                ctx = br.new_context(locale="fr-FR", user_agent=UA, viewport={"width": 1280, "height": 900},
                                     extra_http_headers={"Accept-Language": "fr-FR,fr;q=0.9,en;q=0.6"})

                def gate(route):
                    rq = route.request
                    u = urllib.parse.urlsplit(rq.url)
                    if u.scheme in ("data", "blob"):
                        return route.continue_()
                    if u.scheme not in ("http", "https") or not _public(u.hostname):
                        return route.abort()
                    if rq.resource_type in ("image", "media", "font"):
                        return route.abort()
                    return route.continue_()
                ctx.route("**/*", gate)
                pg = ctx.new_page()
                pg.goto(url, wait_until="domcontentloaded", timeout=timeout * 1000)
                try:
                    pg.wait_for_load_state("networkidle", timeout=4000)
                except Exception:
                    pass
                d = pg.evaluate(JS)
                d["url"] = pg.url
                return d
            finally:
                br.close()


def _strip(h):
    h = re.sub(r"(?is)<(script|style|noscript|svg|template)[^>]*>.*?</\1>", " ", h)
    h = re.sub(r"(?i)<br\s*/?>|</(p|div|li|h\d|tr)>", "\n", h)
    t = _html.unescape(re.sub(r"(?s)<[^>]+>", " ", h))
    return re.sub(r"\n\s*\n+", "\n\n", re.sub(r"[ \t\r\f\v]+", " ", t)).strip()


def _http(url, timeout):
    data, ct = richui._fetch(url, 4_000_000, "text/html,application/xhtml+xml", timeout=timeout)
    h = data.decode("utf-8", "replace")
    m = lambda pat: (re.search(pat, h, re.I | re.S) or [None, ""])[1]
    title = _html.unescape(m(r"<title[^>]*>(.*?)</title>")).strip()
    desc = _html.unescape(m(r'<meta[^>]+(?:name|property)=["\'](?:og:)?description["\'][^>]+content=["\']([^"\']*)'))
    img = m(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']*)')
    products = []
    for blob in re.findall(r'(?is)<script[^>]+application/ld\+json[^>]*>(.*?)</script>', h):
        try:
            o = json.loads(blob)
        except ValueError:
            continue
        for x in (o if isinstance(o, list) else (o.get("@graph") or [o])):
            if isinstance(x, dict) and "Product" in ([x.get("@type")] if isinstance(x.get("@type"), str) else (x.get("@type") or [])):
                of = (x.get("offers") or [{}]) if isinstance(x.get("offers"), list) else [x.get("offers") or {}]
                of = of[0] if of else {}
                products.append({"title": x.get("name"), "price": f"{of.get('price')} {of.get('priceCurrency', '')}".strip() if of.get("price") else None,
                                 "image": (x.get("image") or [None])[0] if isinstance(x.get("image"), list) else x.get("image"), "url": x.get("url") or url})
    text = _strip(h)[:14000]
    captcha = bool(re.search(r"captcha|robot check|saisissez les caract", text[:3000], re.I))
    return {"title": title, "description": desc, "image": img, "products": products, "text": text, "links": [], "captcha": captcha, "url": url}


def page(url, timeout=25):
    url = _check(url)
    c = _cache.get(url)
    if c and time.time() - c[1] < TTL:
        return c[0]
    via, err = "navigateur", None
    try:
        d = _browser(url, timeout)
    except Exception as e:
        err = f"{type(e).__name__}: {str(e)[:160]}"
        via = "http"
        d = _http(url, timeout)
    d = {k: v for k, v in d.items() if v not in (None, "", [])}
    d["via"] = via
    if err:
        d["browser_error"] = err
    if d.get("captcha"):
        d["note"] = ("Le site affiche une vérification anti-robot : les données peuvent manquer. Donne à Monsieur le lien direct "
                     "et ce que tu as pu lire, sans inventer.")
    d["products"] = (d.get("products") or [])[:24]
    _cache[url] = (d, time.time())
    if len(_cache) > 60:
        for k in sorted(_cache, key=lambda k: _cache[k][1])[:20]:
            _cache.pop(k, None)
    return d
