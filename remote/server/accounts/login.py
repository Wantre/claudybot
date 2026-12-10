"""Relay of the official subscription sign-in (`claude auth login --claudeai`) to the phone/PC app.
The CLI runs headless in the account's own CLAUDE_CONFIG_DIR, prints the claude.ai sign-in URL and waits on
"Paste code here if prompted >". The app shows the URL, Monsieur signs in on his phone or PC, copies the code and sends it;
ClaudyBot writes it to the CLI's stdin. The PC's own account is never involved (different config dir)."""
import os, re, secrets, subprocess, threading, time
from core import common
from . import get, update, home, seed_home, seal, journal, cli_status, _status_cache

FLOWS = {}
URL = re.compile(r"https://(?:claude\.ai|claude\.com|console\.anthropic\.com|platform\.claude\.com)/\S*oauth/authorize\S*")
TTL = 600

class Flow:
    def __init__(self, acct):
        self.id, self.acct = secrets.token_hex(8), acct
        self.out, self.url, self.state, self.error = "", None, "starting", None
        self.started, self.proc = time.time(), None

    def public(self):
        return {"flow": self.id, "account": self.acct["id"], "state": self.state, "url": self.url, "error": self.error,
                "expires_in": max(0, int(TTL - (time.time() - self.started)))}

def start(aid, email=None):
    from core import runner
    a = get(aid)
    if not a or a["kind"] != "login":
        raise ValueError("compte de connexion inconnu")
    for f in list(FLOWS.values()):
        if f.acct["id"] == aid and f.state in ("starting", "waiting_code", "checking"):
            return f.public()
    seed_home(a)
    env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")}
    env.update(CLAUDE_CONFIG_DIR=str(home(a)), BROWSER="none", CLAUDE_CODE_ARTIFACT_AUTO_OPEN="0")
    cmd = [*runner.claude_argv(), "auth", "login", "--claudeai"]
    if email and re.fullmatch(r"[^@\s]{1,64}@[^@\s]{1,190}", email):
        cmd += ["--email", email]
    fl = Flow(a); FLOWS[fl.id] = fl
    try:
        fl.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, text=True,
                                   encoding="utf-8", errors="replace", bufsize=1, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except Exception as e:
        fl.state, fl.error = "error", f"lancement impossible : {type(e).__name__}"
        return fl.public()

    def reader():
        buf = ""
        while True:
            ch = fl.proc.stdout.read(1)
            if not ch:
                break
            buf += ch
            if not fl.url:
                m = URL.search(buf)
                if m and (ch.isspace()):
                    fl.url, fl.state = m.group(0).strip(), "waiting_code"
            if re.search(r"Login successful|Logged in|Signed in", buf, re.I) and fl.state != "done":
                fl.state = "checking"
                try:
                    fl.proc.stdin.write("\n"); fl.proc.stdin.flush()   # "press Enter to continue"
                except Exception:
                    pass
            if re.search(r"(invalid|expired) (code|authorization)|OAuth error|failed to", buf, re.I) and fl.state == "checking_code":
                fl.state, fl.error = "waiting_code", "code refusé : recopiez-le en entier (ou relancez la connexion)"
                buf = buf[-200:]
            fl.out = buf[-4000:]
        rc = fl.proc.wait()
        _finish(fl, rc)
    threading.Thread(target=reader, daemon=True).start()
    threading.Thread(target=_expire, args=(fl,), daemon=True).start()
    for _ in range(60):
        if fl.url or fl.state in ("error", "done"):
            break
        time.sleep(0.25)
    journal("login-start", id=aid)
    return fl.public()

def _finish(fl, rc):
    if fl.state in ("expired", "cancelled"):
        return
    _status_cache.pop(fl.acct["id"], None)
    st = cli_status(fl.acct, force=True)
    if st.get("loggedIn"):
        fl.state = "done"
        update(fl.acct["id"], {"enabled": True, "pending": False, "email_hint": st.get("email_hint"), "plan_detected": st.get("planTier")})
        seal(fl.acct); journal("login-ok", id=fl.acct["id"])
    else:
        fl.state = "error"; fl.error = fl.error or f"connexion non aboutie (code {rc})"

def _expire(fl):
    time.sleep(TTL)
    if fl.state not in ("done", "error") and fl.proc and fl.proc.poll() is None:
        fl.state = "expired"; fl.proc.terminate()   # only our own `claude auth login` child

def submit(flow_id, code):
    fl = FLOWS.get(flow_id)
    if not fl:
        raise KeyError("connexion inconnue ou expirée")
    code = (code or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_\-#.~]{8,600}", code):
        raise ValueError("code invalide : collez le code affiché par Claude après la connexion")
    if fl.state not in ("waiting_code",) or not fl.proc or fl.proc.poll() is not None:
        raise ValueError(f"la connexion n'attend pas de code (état : {fl.state})")
    fl.state, fl.error = "checking_code", None
    fl.proc.stdin.write(code + "\n"); fl.proc.stdin.flush()
    for _ in range(80):
        if fl.state in ("done", "error", "waiting_code"):
            break
        time.sleep(0.25)
    return fl.public()

def cancel(flow_id):
    fl = FLOWS.get(flow_id)
    if fl and fl.proc and fl.proc.poll() is None:
        fl.state = "cancelled"; fl.proc.terminate()
    return {"ok": True}

def status(flow_id):
    fl = FLOWS.get(flow_id)
    if not fl:
        raise KeyError("connexion inconnue")
    return fl.public()
