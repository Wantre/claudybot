"""Windows DPAPI (CryptProtectData) through ctypes: encrypt a blob for the current Windows user only. Zero dependency.
On non-Windows boxes (tests) `available()` is False and callers keep the plaintext file in place (and say so)."""
import os

def available():
    if os.name != "nt":
        return False
    try:
        protect(b"t")
        return True
    except Exception:
        return False

def _blob_cls():
    import ctypes
    from ctypes import wintypes as w
    class BLOB(ctypes.Structure):
        _fields_ = [("cbData", w.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]
    return ctypes, BLOB

def _call(fn_name, data, entropy=b"ClaudyBot-accounts"):
    ctypes, BLOB = _blob_cls()
    crypt32, kernel32 = ctypes.WinDLL("crypt32", use_last_error=True), ctypes.WinDLL("kernel32")
    buf = ctypes.create_string_buffer(data, len(data)); ebuf = ctypes.create_string_buffer(entropy, len(entropy))
    src = BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    ent = BLOB(len(entropy), ctypes.cast(ebuf, ctypes.POINTER(ctypes.c_char)))
    out = BLOB()
    fn = getattr(crypt32, fn_name)
    if fn_name == "CryptProtectData":
        ok = fn(ctypes.byref(src), "ClaudyBot", ctypes.byref(ent), None, None, 0x1, ctypes.byref(out))   # CRYPTPROTECT_UI_FORBIDDEN
    else:
        ok = fn(ctypes.byref(src), None, ctypes.byref(ent), None, None, 0x1, ctypes.byref(out))
    if not ok:
        raise OSError(f"{fn_name} a échoué (code {ctypes.get_last_error()})")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        kernel32.LocalFree(out.pbData)

def protect(data: bytes) -> bytes:
    return _call("CryptProtectData", data)

def unprotect(data: bytes) -> bytes:
    return _call("CryptUnprotectData", data)
