"""Secrets vault: Windows Credential Manager via `keyring` (service 'ClaudyBot') or, without keyring, directly via advapi32 (ctypes); fallback to env vars.
Secrets NEVER go into files, chat, logs or command lines. `set` reads the value with getpass (hidden input).
CLI: python -m core.vault set NOM | has NOM | list | delete NOM
In code: from core.vault import get; tok = get("DISCORD_TOKEN")  # never print it
"""
import os, sys, getpass
from . import common

# CLAUDYBOT_VAULT_SERVICE : coffre séparé (serveurs de test). Sans lui, un serveur de test sur le même PC écrit dans le
# coffre du vrai serveur (PIN, jeton d'arrêt, comptes) : incident du 9 déc. 2026, PIN du Serveur écrasé par un test.
SERVICE = os.environ.get("CLAUDYBOT_VAULT_SERVICE") or "ClaudyBot"
LEGACY_SERVICE = "ClaudeBot" if SERVICE == "ClaudyBot" else SERVICE   # ancien nom : lu en repli, jamais réécrit (jamais pour un coffre de test)

def _kr():
    try:
        import keyring  # optional dependency (pip install --user keyring)
        return keyring
    except Exception:
        return None

class _WinCred:
    """Windows Credential Manager through ctypes (advapi32) — used when the `keyring` module is absent: zero dependency."""
    def __init__(self):
        import ctypes
        from ctypes import wintypes as w
        class CRED(ctypes.Structure):
            _fields_ = [("Flags", w.DWORD), ("Type", w.DWORD), ("TargetName", w.LPWSTR), ("Comment", w.LPWSTR),
                        ("LastWritten", w.FILETIME), ("CredentialBlobSize", w.DWORD), ("CredentialBlob", ctypes.POINTER(ctypes.c_char)),
                        ("Persist", w.DWORD), ("AttributeCount", w.DWORD), ("Attributes", ctypes.c_void_p),
                        ("TargetAlias", w.LPWSTR), ("UserName", w.LPWSTR)]
        self.c, self.CRED, self.a = ctypes, CRED, ctypes.WinDLL("advapi32", use_last_error=True)
    def _t(self, service, name):
        return f"{service}/{name}"
    def get_password(self, service, name):
        c = self.c; p = c.POINTER(self.CRED)()
        if not self.a.CredReadW(self._t(service, name), 1, 0, c.byref(p)):
            return None
        try:
            return c.string_at(p.contents.CredentialBlob, p.contents.CredentialBlobSize).decode("utf-16-le")
        finally:
            self.a.CredFree(p)
    def set_password(self, service, name, value):
        c = self.c; blob = value.encode("utf-16-le"); buf = c.create_string_buffer(blob, len(blob))
        cr = self.CRED(Type=1, TargetName=self._t(service, name), CredentialBlobSize=len(blob),
                       CredentialBlob=c.cast(buf, c.POINTER(c.c_char)), Persist=2, UserName=name)
        if not self.a.CredWriteW(c.byref(cr), 0):
            raise OSError(f"CredWrite a échoué (code {c.get_last_error()})")
    def delete_password(self, service, name):
        self.a.CredDeleteW(self._t(service, name), 1, 0)

def _backend():
    kr = _kr()
    if kr:
        return kr
    if os.name == "nt":
        try:
            return _WinCred()
        except Exception:
            return None
    return None

def delete(name):
    for b in (_kr(), _WinCred() if os.name == "nt" else None):
        try:
            b and b.delete_password(SERVICE, name)
            b and b.delete_password(LEGACY_SERVICE, name)
        except Exception:
            pass

def _index():
    return common.load_json(common.state("vault-index.json"), {"names": []})

def get(name):
    kr = _backend()
    if kr:
        for svc in (SERVICE, LEGACY_SERVICE):
            try:
                v = kr.get_password(svc, name)
            except Exception:
                v = None
            if v:
                return v
    if SERVICE != "ClaudyBot":   # coffre de test : jamais de repli sur les variables d'environnement du vrai serveur
        return None
    return os.environ.get(f"CLAUDYBOT_{name}") or os.environ.get(f"CLAUDEBOT_{name}") or os.environ.get(name)

def set_secret(name, value):
    kr = _backend()
    if not kr:
        raise SystemExit("keyring absent : définissez la variable d'environnement utilisateur "
                         f"CLAUDYBOT_{name} (setx) ou installez keyring (pip install --user keyring).")
    kr.set_password(SERVICE, name, value)
    idx = _index()
    if name not in idx["names"]:
        idx["names"].append(name); common.save_json(common.state("vault-index.json"), idx)

if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        print(__doc__); sys.exit(0)
    if a[0] == "set":
        set_secret(a[1], getpass.getpass(f"Valeur de {a[1]} (masquée) : ")); print("enregistré (valeur non affichée)")
    elif a[0] == "has":
        print("oui" if get(a[1]) else "non")
    elif a[0] == "list":
        print("\n".join(_index()["names"]) or "(aucun)")
    elif a[0] == "delete":
        delete(a[1]); print("supprimé")
