"""Images renvoyées à Claude par ses outils (2.33) : taille lue dans l'en-tête, et petit tampon des images du direct.

L'application les demande dès que l'outil répond. Claude Code écrit sa conversation un peu plus tard (jusqu'à une demi-seconde) et,
juste après un démarrage du PC, relire une très longue conversation prend quelques secondes : sans ce tampon, l'image demandée
tout de suite pouvait manquer. Rien n'est écrit sur le disque."""
import base64, collections, re, struct, threading

MIMES = ("image/png", "image/jpeg", "image/gif", "image/webp")
MAX_BYTES, PER_TOOL = 64 * 2**20, 8
_lock = threading.Lock()
_live = collections.OrderedDict()   # identifiant de l'outil -> [(mime, base64)]
_size = 0


def blocks(content):
    """Images d'un résultat d'outil, dans l'ordre : [(place dans la liste, type, base64)]."""
    out = []
    for k, b in enumerate(content if isinstance(content, list) else []):
        src = b.get("source") if isinstance(b, dict) and b.get("type") == "image" else None
        if isinstance(src, dict) and src.get("type") == "base64" and src.get("media_type") in MIMES and src.get("data"):
            out.append((k, src["media_type"], src["data"]))
    return out[:PER_TOOL]


def remember(tool_id, content):
    """Garde les images d'un résultat qui vient d'arriver ; rend leurs tailles, ou [] s'il n'y en a pas."""
    global _size
    got = blocks(content)
    if not got or not tool_id:
        return []
    with _lock:
        for _, d in _live.pop(tool_id, []):
            _size -= len(d)
        _live[tool_id] = [(m, d) for _, m, d in got]
        _size += sum(len(d) for _, _, d in got)
        while _size > MAX_BYTES and len(_live) > 1:
            _, old = _live.popitem(last=False)
            _size -= sum(len(d) for _, d in old)
    return [dims(d) for _, _, d in got]


def get(tool_id, n):
    with _lock:
        x = _live.get(tool_id) or []
        x = x[n] if 0 <= n < len(x) else None
    return (base64.b64decode(x[1]), x[0]) if x else None


def dims(data):
    """[largeur, hauteur] lue dans les premiers octets (PNG, JPEG, GIF, WebP), ou None : l'application réserve la place avant l'image."""
    try:
        h = base64.b64decode(re.sub(r"\s", "", data[:88000])[:87380])
        if h[:8] == b"\x89PNG\r\n\x1a\n":
            w, t = struct.unpack(">II", h[16:24])
        elif h[:6] in (b"GIF87a", b"GIF89a"):
            w, t = struct.unpack("<HH", h[6:10])
        elif h[:4] == b"RIFF" and h[8:12] == b"WEBP":
            if h[12:16] == b"VP8X":
                w, t = 1 + int.from_bytes(h[24:27], "little"), 1 + int.from_bytes(h[27:30], "little")
            elif h[12:16] == b"VP8L":
                b = int.from_bytes(h[21:25], "little")
                w, t = 1 + (b & 0x3FFF), 1 + (b >> 14 & 0x3FFF)
            else:
                w, t = (x & 0x3FFF for x in struct.unpack("<HH", h[26:30]))
        elif h[:2] == b"\xff\xd8":
            i = 2
            while True:
                while h[i] == 0xFF and h[i + 1] == 0xFF:
                    i += 1
                if 0xC0 <= h[i + 1] <= 0xCF and h[i + 1] not in (0xC4, 0xC8, 0xCC):
                    t, w = struct.unpack(">HH", h[i + 5:i + 9])
                    break
                i += 2 + struct.unpack(">H", h[i + 2:i + 4])[0]
        else:
            return None
        return [w, t] if 0 < w < 60000 and 0 < t < 60000 else None
    except Exception:   # en-tête incomplet ou inattendu : l'image s'affiche quand même, sans place réservée
        return None
