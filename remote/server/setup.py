"""ClaudyBot Remote setup (run by Monsieur himself — inputs are typed, masked, never echoed).
python -m remote.server.setup pin        -> choose the PIN (6+ digits), stored as PBKDF2 hash in the vault
python -m remote.server.setup vapid      -> generate Web Push VAPID keys into the vault
python -m remote.server.setup proxy      -> set the shared multi-PC proxy token (same on every PC; masked input or generate)
python -m remote.server.setup proxy-gen  -> generate the proxy token if absent (silent, nothing printed)
python -m remote.server.setup proxy-export | ssh <autre-pc> "... setup proxy-import"
                                         -> copy the token PC-to-PC through a pipe (refuses to print to a terminal)
python -m remote.server.setup check      -> what's configured (no values printed)
python -m remote.server.setup serve      -> prints the `tailscale serve` command to run (tailnet HTTPS, never funnel)
"""
import getpass, secrets, sys, os, pathlib
ROOT = pathlib.Path(__file__).resolve().parents[2]
os.environ.setdefault("CLAUDYBOT_ROOT", str(ROOT)); sys.path.insert(0, str(ROOT))
from core import common, vault  # noqa
from remote.server import auth, push  # noqa

def main(a):
    cmd = a[0] if a else "check"
    port = common.config().get("remote", {}).get("port", 8791)
    if cmd == "pin":
        p1 = getpass.getpass("Nouveau PIN (6 chiffres ou plus, masqué) : ")
        if len(p1) < 6 or not p1.isdigit():
            print("PIN refusé : 6 chiffres minimum."); return 1
        if getpass.getpass("Confirmer : ") != p1:
            print("Les deux saisies diffèrent."); return 1
        where = auth.set_pin(p1); auth.audit("pin-set", store=where)
        print("PIN enregistré (" + ("empreinte PBKDF2 dans le coffre Windows)." if where == "vault" else "empreinte scrypt dans state/remote-pin.json, lisible par vous seul)."))
    elif cmd == "vapid":
        print(push.generate())
    elif cmd == "proxy":
        v = getpass.getpass("Jeton partagé entre PC (laisser vide pour en générer un) : ") or None
        if not v:
            v = secrets.token_urlsafe(32)
            print("Jeton généré. Pour le recopier sur l'autre PC sans l'afficher : lancez la même commande là-bas et collez-le depuis le presse-papiers.")
            try:
                import subprocess; subprocess.run(["clip"], input=v, text=True, timeout=5)  # Windows clipboard only
                print("(copié dans le presse-papiers de ce PC)")
            except Exception:
                print("(presse-papiers indisponible : définissez la même valeur via `python -m core.vault set REMOTE_PROXY_TOKEN`)")
        vault.set_secret("REMOTE_PROXY_TOKEN", v)
        print("Jeton de proxy enregistré dans le coffre.")
    elif cmd == "proxy-gen":
        if not vault.get("REMOTE_PROXY_TOKEN"):
            vault.set_secret("REMOTE_PROXY_TOKEN", secrets.token_urlsafe(32)); auth.audit("proxy-token-generated")
        print("jeton de proxy : présent")
    elif cmd == "proxy-export":
        if sys.stdout.isatty():
            print("Refusé : à utiliser uniquement dans un tube (| ssh ...), jamais affiché à l'écran."); return 1
        v = vault.get("REMOTE_PROXY_TOKEN")
        if not v:
            return 1
        sys.stdout.write(v); sys.stdout.flush(); auth.audit("proxy-token-exported")
    elif cmd == "proxy-import":
        v = sys.stdin.read().strip()
        if len(v) < 32:
            print("jeton invalide"); return 1
        vault.set_secret("REMOTE_PROXY_TOKEN", v); auth.audit("proxy-token-imported"); print("jeton de proxy importé (non affiché)")
    elif cmd == "check":
        for k in ("REMOTE_PIN_HASH", "REMOTE_VAPID_PUBLIC", "REMOTE_VAPID_PRIVATE", "REMOTE_PROXY_TOKEN"):
            print(f"{k:22} {'présent' if vault.get(k) else 'absent'}")
        print("allowed_logins :", common.config().get("remote", {}).get("allowed_logins", []) or "VIDE — à remplir (config/claudybot.local.json)")
    elif cmd == "serve":
        print(f"tailscale serve --bg --https=443 http://127.0.0.1:{port}")
        print("(jamais `tailscale funnel` : funnel publierait le service sur Internet)")
    else:
        print(__doc__)
    return 0

if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except OSError as e:   # e.g. WinError 1312 : Credential Manager unavailable in a non-interactive (ssh) logon
        print(f"coffre Windows indisponible dans cette session ({type(e).__name__}) : relancer depuis une session ouverte sur le PC")
        sys.exit(3)
