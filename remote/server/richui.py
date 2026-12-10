"""Affichage riche dans l'app (cartes, trajets, produits, lieux) : les réponses de Claude contiennent des blocs ```cbui (JSON)
rendus par l'app. Ce module sert ce dont l'app a besoin sans sortir de sa CSP (img-src 'self') :
- /api/tiles/<z>/<x>/<y>.png : tuiles OpenStreetMap relayées et gardées en cache 14 jours ;
- /api/img?u=<url> : image d'un produit ou d'un lieu relayée (http/https publics seulement, jamais une adresse du réseau local) ;
et les outils des agents geo_search (Nominatim) et geo_route (OSRM : voiture, vélo, à pied)."""
import hashlib, ipaddress, json, pathlib, re, socket, time, urllib.parse, urllib.request
from core import common

UA = "ClaudyBot/2.10 (assistant personnel ; tuiles en cache)"
TILE_TTL = 14 * 86400
IMG_TTL = 7 * 86400
IMG_MAX = 6_000_000
IMG_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"}

def _cache(*parts):
    p = common.state("cache", *parts); p.parent.mkdir(parents=True, exist_ok=True); return p

def _public(host):
    """Vrai si toutes les adresses de l'hôte sont publiques (anti-SSRF : jamais le PC, le tailnet ni le réseau local)."""
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for i in infos:
        ip = ipaddress.ip_address(i[4][0].split("%")[0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified \
                or (ip.version == 4 and ip in ipaddress.ip_network("100.64.0.0/10")):
            return False
    return True

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None

def _fetch(url, max_bytes, accept=None, timeout=12):
    """GET avec redirections vérifiées une à une (3 au plus)."""
    op = urllib.request.build_opener(_NoRedirect)
    for _ in range(4):
        u = urllib.parse.urlsplit(url)
        if u.scheme not in ("http", "https") or not u.hostname or not _public(u.hostname):
            raise PermissionError("adresse refusée")
        rq = urllib.request.Request(url, headers={"User-Agent": UA, **({"Accept": accept} if accept else {})})
        try:
            r = op.open(rq, timeout=timeout)
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308) and e.headers.get("Location"):
                url = urllib.parse.urljoin(url, e.headers["Location"]); continue
            raise
        data = r.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError("fichier trop lourd")
        return data, (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
    raise ValueError("trop de redirections")

def tile(z, x, y):
    z, x, y = int(z), int(x), int(y)
    if not (0 <= z <= 19 and 0 <= x < 2 ** z and 0 <= y < 2 ** z):
        raise ValueError("tuile invalide")
    f = _cache("tiles", str(z), str(x), f"{y}.png")
    if f.exists() and time.time() - f.stat().st_mtime < TILE_TTL:
        return f.read_bytes()
    try:
        data, ct = _fetch(f"https://tile.openstreetmap.org/{z}/{x}/{y}.png", 2_000_000, "image/png")
        if ct != "image/png":
            raise ValueError(ct)
        f.write_bytes(data)
        return data
    except Exception:
        if f.exists():
            return f.read_bytes()   # hors ligne : l'ancienne tuile
        raise

def image(url):
    url = str(url or "")[:2000]
    if not re.match(r"^https?://", url):
        raise ValueError("lien d'image invalide")
    k = hashlib.sha1(url.encode()).hexdigest()
    f = _cache("img", k[:2], k); meta = f.with_suffix(".type")
    if f.exists() and meta.exists() and time.time() - f.stat().st_mtime < IMG_TTL:
        return f.read_bytes(), meta.read_text()
    data, ct = _fetch(url, IMG_MAX, "image/avif,image/webp,image/png,image/jpeg,image/gif")
    if ct not in IMG_TYPES:
        raise ValueError("ce lien n'est pas une image")
    f.write_bytes(data); meta.write_text(ct)
    return data, ct

VT = "https://tiles.openfreemap.org/"
VT_OK = re.compile(r"^(styles/(positron|dark|liberty|bright)|planet|planet/[0-9a-z_]{1,40}/\d{1,2}/\d{1,7}/\d{1,7}\.pbf"
                   r"|natural_earth/ne2sr/\d{1,2}/\d{1,4}/\d{1,4}\.png|fonts/[A-Za-z0-9 ,_-]{1,120}/\d{1,5}-\d{1,5}\.pbf"
                   r"|sprites/[a-z0-9_]{1,30}/[a-z0-9_]{1,30}(@2x)?\.(json|png))$")
def vt(path):
    """Fichier de la carte vectorielle relayé par le PC, en cache (tuiles 14 j, polices et icônes 30 j, style 1 j)."""
    path = urllib.parse.unquote(path)
    if not VT_OK.match(path):
        raise PermissionError("chemin de carte refusé")
    ttl = 86400 if path.startswith("styles/") or path == "planet" else 30 * 86400 if path.startswith(("fonts/", "sprites/")) else TILE_TTL
    k = hashlib.sha1(path.encode()).hexdigest()
    f = _cache("vt", k[:2], k)
    ct = "application/json" if path.startswith("styles/") or path == "planet" or path.endswith(".json") else "image/png" if path.endswith(".png") else "application/x-protobuf"
    if f.exists() and time.time() - f.stat().st_mtime < ttl:
        return f.read_bytes(), ct
    try:
        data, _ = _fetch(VT + urllib.parse.quote(path, safe="/,@-_."), 4_000_000)
        f.write_bytes(data)
        return data, ct
    except urllib.error.HTTPError as e:
        if e.code in (204, 404) and path.endswith(".pbf"):
            return b"", ct   # tuile vide (mer, hors couverture)
        if f.exists():
            return f.read_bytes(), ct
        raise
    except Exception:
        if f.exists():
            return f.read_bytes(), ct
        raise

def _send(h, code, data, ct, cache="private, max-age=86400"):
    h.send_response(code); h.send_header("Content-Type", ct); h.send_header("Content-Length", str(len(data)))
    h.send_header("Cache-Control", cache); h.send_header("X-Content-Type-Options", "nosniff"); h.end_headers(); h.wfile.write(data)

def handle_get(h, p, q):
    """Routes binaires ; True si traitée."""
    m = re.fullmatch(r"/api/tiles/(\d{1,2})/(\d{1,7})/(\d{1,7})\.png", p)
    if m or p == "/api/img":
        try:
            data, ct = (tile(*m.groups()), "image/png") if m else image(q.get("u"))
            h.send_response(200); h.send_header("Content-Type", ct); h.send_header("Content-Length", str(len(data)))
            h.send_header("Cache-Control", "private, max-age=86400"); h.send_header("X-Content-Type-Options", "nosniff")
            h.end_headers(); h.wfile.write(data)
        except Exception as e:
            body = json.dumps({"error": str(e)[:120] or type(e).__name__}).encode()
            h.send_response(404 if not isinstance(e, PermissionError) else 403); h.send_header("Content-Type", "application/json")
            h.send_header("Content-Length", str(len(body))); h.end_headers(); h.wfile.write(body)
        return True
    if p.startswith("/api/vt/"):
        try:
            data, ct = vt(p[len("/api/vt/"):])
            _send(h, 200, data, ct, "private, max-age=3600" if ct == "application/json" else "private, max-age=604800")
        except Exception as e:
            _send(h, 403 if isinstance(e, PermissionError) else 502, json.dumps({"error": str(e)[:120]}).encode(), "application/json", "no-store")
        return True
    if p in ("/api/geo/search", "/api/geo/route"):
        try:
            if p == "/api/geo/search":
                out = geo_search(q.get("q"), q.get("limit") or 1)
            else:
                pts = [[float(c) for c in x.split(",")] for x in str(q.get("p") or "").split(";") if x]
                out = geo_route(pts, q.get("mode") or "voiture")
        except Exception as e:
            out = {"error": str(e)[:160] or type(e).__name__}
        _send(h, 200, json.dumps(out, ensure_ascii=False).encode(), "application/json; charset=utf-8", "no-store")
        return True
    return False

# ------------------------------------------------------------------ outils des agents
_last_geo = [0.0]
def geo_search(q, limit=5):
    """Adresse ou lieu -> coordonnées (Nominatim, 1 requête/s au plus)."""
    q = str(q or "").strip()[:200]
    if not q:
        return {"error": "recherche vide"}
    f = _cache("geo", hashlib.sha1(q.lower().encode()).hexdigest() + ".json")
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    wait = 1.1 - (time.time() - _last_geo[0])
    if wait > 0:
        time.sleep(wait)
    _last_geo[0] = time.time()
    data, _ = _fetch("https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode({"q": q, "format": "jsonv2", "limit": max(1, min(int(limit or 5), 10)), "accept-language": "fr"}), 1_000_000, "application/json")
    out = {"results": [{"name": r.get("display_name"), "lat": float(r["lat"]), "lon": float(r["lon"]), "type": r.get("type")} for r in json.loads(data)]}
    f.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out

PROFILES = {"voiture": "driving", "driving": "driving", "car": "driving", "vélo": "cycling", "velo": "cycling", "cycling": "cycling",
            "à pied": "foot", "a pied": "foot", "pied": "foot", "foot": "foot", "walking": "foot"}
def geo_route(points, mode="voiture"):
    """Tracé routier entre 2 à 10 points [[lat, lon], …] : distance, durée, géométrie [[lat, lon], …] (simplifiée)."""
    prof = PROFILES.get(str(mode or "voiture").lower())
    if not prof:
        return {"error": "mode : voiture, vélo ou à pied (train, bus, avion : cherche les horaires sur le web)"}
    try:
        pts = [(float(a), float(b)) for a, b in (points or [])][:10]
    except (TypeError, ValueError):
        return {"error": "points : [[lat, lon], …]"}
    if len(pts) < 2:
        return {"error": "au moins 2 points"}
    host = {"driving": "routing.openstreetmap.de/routed-car", "cycling": "routing.openstreetmap.de/routed-bike", "foot": "routing.openstreetmap.de/routed-foot"}[prof]
    coords = ";".join(f"{lon:.5f},{lat:.5f}" for lat, lon in pts)
    f = _cache("route", hashlib.sha1(f"{prof}:{coords}".encode()).hexdigest() + ".json")
    if f.exists() and time.time() - f.stat().st_mtime < 7 * 86400:
        return json.loads(f.read_text(encoding="utf-8"))
    data, _ = _fetch(f"https://{host}/route/v1/driving/{coords}?overview=full&geometries=geojson", 12_000_000, "application/json", timeout=25)
    d = json.loads(data)
    if d.get("code") != "Ok" or not d.get("routes"):
        return {"error": d.get("message") or "aucun itinéraire"}
    r = d["routes"][0]
    geom = [[round(c[1], 5), round(c[0], 5)] for c in r["geometry"]["coordinates"]]
    step = max(1, len(geom) // 2500)
    out = {"mode": mode, "distance_km": round(r["distance"] / 1000, 1), "duration_min": round(r["duration"] / 60),
           "route": geom[::step] + ([geom[-1]] if geom[::step][-1] != geom[-1] else [])}
    f.write_text(json.dumps(out), encoding="utf-8")
    return out

def geo_reverse(lat, lon):
    """Coordonnées -> adresse lisible (Nominatim), mise en cache (≈ 10 m)."""
    lat, lon = float(lat), float(lon)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return {"error": "coordonnées invalides"}
    f = _cache("geo", f"rev-{lat:.4f}-{lon:.4f}.json")
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    wait = 1.1 - (time.time() - _last_geo[0])
    if wait > 0:
        time.sleep(wait)
    _last_geo[0] = time.time()
    data, _ = _fetch("https://nominatim.openstreetmap.org/reverse?" + urllib.parse.urlencode(
        {"lat": f"{lat:.6f}", "lon": f"{lon:.6f}", "format": "jsonv2", "zoom": 18, "accept-language": "fr"}), 1_000_000, "application/json", timeout=6)
    d = json.loads(data)
    a = d.get("address") or {}
    short = ", ".join(x for x in [" ".join(x for x in (a.get("house_number"), a.get("road")) if x),
                                  a.get("city") or a.get("town") or a.get("village") or a.get("municipality")] if x)
    out = {"name": short or d.get("display_name") or f"{lat:.5f}, {lon:.5f}", "full": d.get("display_name"), "lat": lat, "lon": lon}
    f.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out

_LATLON = re.compile(r"\s*(-?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)\s*")

def _place(q):
    s = str(q or "").strip()[:200]
    if not s:
        raise ValueError("lieu vide")
    m = _LATLON.fullmatch(s)
    if m:
        lat, lon = float(m.group(1)), float(m.group(2))
        try:
            name = geo_reverse(lat, lon).get("name")
        except Exception:
            name = None
        return {"lat": lat, "lon": lon, "name": name or f"{lat:.5f}, {lon:.5f}"}
    r = (geo_search(s, 1) or {}).get("results") or []
    if not r:
        raise ValueError(f"lieu introuvable : {s} (précise la ville ou l'adresse)")
    return {"lat": r[0]["lat"], "lon": r[0]["lon"], "name": r[0]["name"]}

def _dur(mn):
    mn = int(round(mn or 0))
    return f"{mn} min" if mn < 60 else f"{mn // 60} h {mn % 60:02d}"

def _crow_km(a, b):
    import math
    R = 6371.0
    p1, p2 = math.radians(a["lat"]), math.radians(b["lat"])
    dp, dl = p2 - p1, math.radians(b["lon"] - a["lon"])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))

def trajet(frm, to, modes=None):
    """Itinéraire complet entre deux lieux : voiture / à pied / vélo (OSRM réel), liens Google Maps (dont transports
    en commun en temps réel) et un bloc cbui « route » prêt à mettre dans la réponse."""
    a, b = _place(frm), _place(to)
    km = _crow_km(a, b)
    want = [m for m in (modes or ["voiture", "à pied", "vélo"]) if m in ("voiture", "à pied", "vélo")] or ["voiture"]
    if km > 40:
        want = [m for m in want if m == "voiture"] or ["voiture"]
    gm = lambda tm: "https://www.google.com/maps/dir/?" + urllib.parse.urlencode(
        {"api": 1, "origin": f"{a['lat']},{a['lon']}", "destination": f"{b['lat']},{b['lon']}", "travelmode": tm})
    links = {"voiture": gm("driving"), "transports": gm("transit"), "à pied": gm("walking"), "vélo": gm("bicycling")}
    opts, errors = [], []
    for m in want:
        try:
            r = geo_route([[a["lat"], a["lon"]], [b["lat"], b["lon"]]], m)
        except Exception as e:
            r = {"error": str(e)[:120]}
        if r.get("error"):
            errors.append(f"{m} : {r['error']}"); continue
        opts.append({"mode": m, "distance_km": r["distance_km"], "duration_min": r["duration_min"], "duration": _dur(r["duration_min"]),
                     "distance": f"{r['distance_km']} km".replace(".", ","), "url": links[m]})
    short = lambda n: (n or "").split(",")[0][:40]
    block = {"type": "route", "title": f"{short(a['name'])} → {short(b['name'])}", "from": a["name"], "to": b["name"],
             "mode": opts[0]["mode"] if opts else "voiture",
             "options": [{k: o[k] for k in ("mode", "duration", "distance", "url")} for o in opts]
             + [{"mode": "bus", "label": "Transports en commun", "url": links["transports"], "steps": ["Horaires en temps réel dans Google Maps"]}],
             "map": {"markers": [{"lat": a["lat"], "lon": a["lon"], "label": "Départ", "desc": a["name"]},
                                 {"lat": b["lat"], "lon": b["lon"], "label": "Arrivée", "desc": b["name"]}]}}
    return {"from": a, "to": b, "crow_km": round(km, 1), "options": opts, "links": links, "errors": errors or None,
            "cbui": block, "note": "Transports en commun (bus, tram, métro, train) : horaires et prix réels via une recherche web "
                                   "(TCL, SNCF…) et le lien Google Maps « transports ». Mets le bloc cbui dans ta réponse, tel quel."}
