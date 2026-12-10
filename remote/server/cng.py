"""Cryptographie de Windows (CNG, bcrypt.dll) par ctypes : aucune dépendance.
- AES-256-GCM : sauvegardes chiffrées entre les PC.
- ECDSA P-256 / SHA-256 : signature des mises à jour et déverrouillage par empreinte du téléphone."""
import ctypes, hashlib, os
from ctypes import wintypes as w

_b = ctypes.WinDLL("bcrypt") if os.name == "nt" else None
PUB_MAGIC, PRIV_MAGIC = b"ECS1", b"ECS2"
SPKI_P256 = bytes.fromhex("3059301306072a8648ce3d020106082a8648ce3d030107034200")   # en-tête X.509 d'une clé publique P-256


class _Info(ctypes.Structure):   # BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO
    _fields_ = [("cbSize", w.ULONG), ("dwInfoVersion", w.ULONG), ("pbNonce", ctypes.c_void_p), ("cbNonce", w.ULONG),
                ("pbAuthData", ctypes.c_void_p), ("cbAuthData", w.ULONG), ("pbTag", ctypes.c_void_p), ("cbTag", w.ULONG),
                ("pbMacContext", ctypes.c_void_p), ("cbMacContext", w.ULONG), ("cbAAD", w.ULONG),
                ("cbData", ctypes.c_ulonglong), ("dwFlags", w.ULONG)]


def _ok(status, what):
    if status != 0:
        raise ValueError(f"{what} (code {status & 0xFFFFFFFF:#x})")


def _alg(name):
    if not _b:
        raise ValueError("cryptographie Windows indisponible sur ce système")
    h = ctypes.c_void_p()
    _ok(_b.BCryptOpenAlgorithmProvider(ctypes.byref(h), ctypes.c_wchar_p(name), None, 0), "algorithme")
    return h


# ------------------------------------------------------------------ AES-256-GCM
def _aes(key, nonce, data, aad, tag, encrypt):
    if len(key) != 32 or len(nonce) != 12:
        raise ValueError("clé ou nonce de taille incorrecte")
    alg, hkey = _alg("AES"), ctypes.c_void_p()
    try:
        mode = ctypes.create_unicode_buffer("ChainingModeGCM")
        _ok(_b.BCryptSetProperty(alg, ctypes.c_wchar_p("ChainingMode"), mode, ctypes.sizeof(mode), 0), "mode GCM")
        _ok(_b.BCryptGenerateSymmetricKey(alg, ctypes.byref(hkey), None, 0, key, len(key), 0), "clé")
        n, a, t = ctypes.create_string_buffer(nonce, 12), ctypes.create_string_buffer(aad, len(aad)), ctypes.create_string_buffer(tag or b"", 16)
        info = _Info(cbSize=ctypes.sizeof(_Info), dwInfoVersion=1, pbNonce=ctypes.cast(n, ctypes.c_void_p), cbNonce=12,
                     pbAuthData=ctypes.cast(a, ctypes.c_void_p) if aad else None, cbAuthData=len(aad),
                     pbTag=ctypes.cast(t, ctypes.c_void_p), cbTag=16)
        out, got = ctypes.create_string_buffer(max(1, len(data))), w.ULONG()
        fn = _b.BCryptEncrypt if encrypt else _b.BCryptDecrypt
        _ok(fn(hkey, data, len(data), ctypes.byref(info), None, 0, out, len(data), ctypes.byref(got), 0),
            "chiffrement" if encrypt else "mot de secours faux ou fichier altéré")
        return out.raw[:got.value], t.raw[:16]
    finally:
        if hkey:
            _b.BCryptDestroyKey(hkey)
        _b.BCryptCloseAlgorithmProvider(alg, 0)


def seal(key, data, aad=b""):
    """(nonce, étiquette, texte chiffré)."""
    nonce = os.urandom(12)
    ct, tag = _aes(key, nonce, data, aad, None, True)
    return nonce, tag, ct


def unseal(key, nonce, tag, ct, aad=b""):
    return _aes(key, nonce, ct, aad, tag, False)[0]


# ------------------------------------------------------------------ ECDSA P-256
def _export(key, kind):
    size = w.ULONG()
    _ok(_b.BCryptExportKey(key, None, ctypes.c_wchar_p(kind), None, 0, ctypes.byref(size), 0), "export")
    buf = ctypes.create_string_buffer(size.value)
    _ok(_b.BCryptExportKey(key, None, ctypes.c_wchar_p(kind), buf, size.value, ctypes.byref(size), 0), "export")
    return buf.raw[:size.value]


def keypair():
    """(clé publique X||Y 64 octets, clé privée au format CNG)."""
    alg, key = _alg("ECDSA_P256"), ctypes.c_void_p()
    try:
        _ok(_b.BCryptGenerateKeyPair(alg, ctypes.byref(key), 256, 0), "génération")
        _ok(_b.BCryptFinalizeKeyPair(key, 0), "génération")
        return _export(key, "ECCPUBLICBLOB")[8:], _export(key, "ECCPRIVATEBLOB")
    finally:
        if key:
            _b.BCryptDestroyKey(key)
        _b.BCryptCloseAlgorithmProvider(alg, 0)


def _with_key(blob, kind, fn):
    alg, key = _alg("ECDSA_P256"), ctypes.c_void_p()
    try:
        _ok(_b.BCryptImportKeyPair(alg, None, ctypes.c_wchar_p(kind), ctypes.byref(key), blob, len(blob), 0), "clé refusée")
        return fn(key)
    finally:
        if key:
            _b.BCryptDestroyKey(key)
        _b.BCryptCloseAlgorithmProvider(alg, 0)


def sign(private_blob, data):
    """Signature r||s (64 octets) de SHA-256(data)."""
    digest = hashlib.sha256(data).digest()

    def go(key):
        out, got = ctypes.create_string_buffer(64), w.ULONG()
        _ok(_b.BCryptSignHash(key, None, digest, len(digest), out, 64, ctypes.byref(got), 0), "signature")
        return out.raw[:got.value]
    return _with_key(private_blob, "ECCPRIVATEBLOB", go)


def verify(public_xy, data, sig):
    """Vrai seulement si `sig` (r||s) est la signature de `data` par cette clé."""
    if len(public_xy) != 64 or len(sig) != 64:
        return False
    digest = hashlib.sha256(data).digest()
    blob = PUB_MAGIC + (32).to_bytes(4, "little") + public_xy
    try:
        return _with_key(blob, "ECCPUBLICBLOB", lambda k: _b.BCryptVerifySignature(k, None, digest, len(digest), sig, 64, 0) == 0)
    except ValueError:
        return False


def public_from_spki(der):
    """Clé publique au format Android (X.509 SubjectPublicKeyInfo) -> X||Y."""
    if len(der) != len(SPKI_P256) + 65 or der[:len(SPKI_P256)] != SPKI_P256 or der[len(SPKI_P256)] != 4:
        raise ValueError("clé publique non reconnue (P-256 attendu)")
    return der[len(SPKI_P256) + 1:]


def sig_from_der(der):
    """Signature DER (Android, SHA256withECDSA) -> r||s."""
    def integer(at):
        if at + 2 > len(der) or der[at] != 2:
            raise ValueError("signature illisible")
        n = der[at + 1]
        v = der[at + 2:at + 2 + n].lstrip(b"\x00")
        if len(v) > 32 or at + 2 + n > len(der):
            raise ValueError("signature illisible")
        return v.rjust(32, b"\x00"), at + 2 + n
    if len(der) < 8 or der[0] != 0x30 or der[1] != len(der) - 2:
        raise ValueError("signature illisible")
    r, at = integer(2)
    s, at = integer(at)
    if at != len(der):
        raise ValueError("signature illisible")
    return r + s
