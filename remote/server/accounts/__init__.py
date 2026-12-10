"""ClaudyBot — several Claude accounts on one PC, without ever touching the PC's own login.

Kinds (all run the official `claude` CLI; ClaudyBot never speaks to Anthropic's OAuth endpoints itself):
  system : the account already signed in on this PC (~/.claude). Never logged out, never modified.
  login  : subscription sign-in WITHOUT API key — `claude auth login --claudeai` in a dedicated CLAUDE_CONFIG_DIR.
           The sign-in URL is relayed to the phone/PC, Monsieur signs in, pastes the code back (documented "Log in with
           multiple accounts" route). Its .credentials.json is sealed with Windows DPAPI between turns.
  token  : long-lived (1 year) token made by `claude setup-token` -> CLAUDE_CODE_OAUTH_TOKEN (Credential Manager).
  apikey : Anthropic Console API key -> ANTHROPIC_API_KEY (Credential Manager), billed per token.
Secrets never leave the vault/DPAPI: they are injected into the child process environment only, never returned by the API,
never logged, never put on a command line.

History: ClaudyBot owns the transcripts. The PC's ~/.claude/projects is the canonical store the app lists; a turn on another
account copies the session jsonl into that account's config dir before `--resume`, then copies it back after the turn
(sessions.find works unchanged), so a thread continues with full context on any account (see history.py)."""
import datetime as dt, json, os, pathlib, re, secrets, shutil, subprocess, threading, time
from core import common
from . import dpapi, plans

SYSTEM_ID = "principal"
KINDS = ("system", "login", "token", "apikey")
_lock = threading.RLock()
_TEST_SECRETS = {}          # only when CLAUDYBOT_TEST=1 (Linux test box has no Credential Manager)
_status_cache = {}

def _file():
    return common.state("claudybot-accounts.json")

def _default():
    return {"accounts": [{"id": SYSTEM_ID, "label": "Compte du PC", "kind": "system", "priority": 0, "enabled": True,
                          "created": common.iso(), "plan_override": None}],
            "settings": {"auto_switch": True, "notify_switch": True, "active": "auto", "opus_account": None,
                         "retry_after_switch": True},
            "limited": {}}

def load():
    with _lock:
        d = common.load_json(_file(), None) or _default()
        base = _default()
        d.setdefault("settings", {}); [d["settings"].setdefault(k, v) for k, v in base["settings"].items()]
        d.setdefault("limited", {})
        if not any(a["id"] == SYSTEM_ID for a in d.get("accounts", [])):
            d.setdefault("accounts", []).insert(0, base["accounts"][0])
        return d

def save(d):
    with _lock:
        common.save_json(_file(), d)

def journal(action, **kw):
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "account-" + action, **kw})

def get(aid):
    return next((a for a in load()["accounts"] if a["id"] == aid), None)

def home(acct):
    """Config dir used by `claude` for this account (system = the PC's own, untouched)."""
    if acct["kind"] == "system":
        return pathlib.Path(os.environ.get("CLAUDE_CONFIG_DIR") or (pathlib.Path.home() / ".claude"))
    return common.state("accounts", acct["id"], "claude")

# ------------------------------------------------------------------ secrets (vault / DPAPI only)
def _vault_name(aid, what):
    return f"ACCOUNT_{aid.upper().replace('-', '_')}_{what}"

def secret_set(aid, what, value):
    if os.environ.get("CLAUDYBOT_TEST") == "1" and os.name != "nt":
        _TEST_SECRETS[(aid, what)] = value; return
    from core import vault
    try:
        vault.set_secret(_vault_name(aid, what), value)
    except BaseException as e:   # vault raises SystemExit when no backend exists
        raise ValueError("coffre Windows indisponible (session sans profil chargé ?) : secret non enregistré") from e

def secret_get(aid, what):
    if os.environ.get("CLAUDYBOT_TEST") == "1" and os.name != "nt":
        return _TEST_SECRETS.get((aid, what))
    from core import vault
    try:
        return vault.get(_vault_name(aid, what))
    except BaseException:
        return None

def secret_del(aid, what):
    _TEST_SECRETS.pop((aid, what), None)
    try:
        from core import vault
        vault.delete(_vault_name(aid, what))
    except BaseException:
        pass

# ------------------------------------------------------------------ DPAPI seal for `login` accounts
_refs = {}
def _cred(acct):
    return home(acct) / ".credentials.json"

def _sealed(acct):
    return common.state("accounts", acct["id"], "credentials.dpapi")

def seal(acct):
    """Encrypt the CLI's .credentials.json with DPAPI and remove the plaintext (when no turn uses it)."""
    with _lock:
        if _refs.get(acct["id"]):
            return "en cours d'utilisation"
        f = _cred(acct)
        if not f.exists():
            return "rien à sceller"
        if not dpapi.available():
            return "DPAPI indisponible : fichier laissé sous le profil Windows (accès limité à votre compte)"
        _sealed(acct).write_bytes(dpapi.protect(f.read_bytes()))
        f.unlink()
        return "scellé"

def unseal(acct):
    with _lock:
        _refs[acct["id"]] = _refs.get(acct["id"], 0) + 1
        s, f = _sealed(acct), _cred(acct)
        if s.exists() and not f.exists() and dpapi.available():
            f.write_bytes(dpapi.unprotect(s.read_bytes()))

def release(acct):
    with _lock:
        _refs[acct["id"]] = max(0, _refs.get(acct["id"], 1) - 1)
        if _refs[acct["id"]] == 0 and acct["kind"] == "login":
            f = _cred(acct)
            if f.exists() and dpapi.available():
                _sealed(acct).write_bytes(dpapi.protect(f.read_bytes()))   # the CLI may have refreshed the token
                f.unlink()

# ------------------------------------------------------------------ environment for a turn
SECRET_ENV = ("CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN")

def env_for(acct):
    """(set, unset) for the child `claude` process. Raises ValueError when the account cannot run."""
    k = acct["kind"]
    if k == "system":
        return {}, list(SECRET_ENV) if acct.get("strip_env", True) else []
    h = home(acct); seed_home(acct)
    env = {"CLAUDE_CONFIG_DIR": str(h)}
    unset = [x for x in SECRET_ENV]
    if k == "token":
        tok = secret_get(acct["id"], "TOKEN")
        if not tok:
            raise ValueError(f"jeton absent du coffre pour « {acct['label']} »")
        env["CLAUDE_CODE_OAUTH_TOKEN"] = tok; unset.remove("CLAUDE_CODE_OAUTH_TOKEN")
    elif k == "apikey":
        key = secret_get(acct["id"], "APIKEY")
        if not key:
            raise ValueError(f"clé API absente du coffre pour « {acct['label']} »")
        env["ANTHROPIC_API_KEY"] = key; unset.remove("ANTHROPIC_API_KEY")
    return env, unset

SEED_FILES = ("settings.json", "CLAUDE.md", "keybindings.json")
SEED_DIRS = ("agents", "skills", "commands", "plugins", "output-styles", "hooks")

def _link_dir(src, dst):
    if dst.exists() or dst.is_symlink():
        return
    try:
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(src), str(dst))   # junction: no admin right, no UAC
        else:
            os.symlink(src, dst, target_is_directory=True)
    except OSError:
        shutil.copytree(src, dst, dirs_exist_ok=True)

def seed_home(acct):
    """Give another account the same agents, skills, commands, plugins and settings as the PC account (shared, not copied)."""
    if acct["kind"] == "system":
        return
    h = home(acct); h.mkdir(parents=True, exist_ok=True)
    sysh = home({"kind": "system"})
    for n in SEED_FILES:
        s, d = sysh / n, h / n
        if s.is_file() and (not d.exists() or s.stat().st_mtime > d.stat().st_mtime):
            txt = s.read_text(encoding="utf-8", errors="replace")
            if n == "settings.json":
                try:
                    j = json.loads(txt)
                    for key in ("apiKeyHelper", "awsCredentialExport", "awsAuthRefresh"):
                        j.pop(key, None)
                    if isinstance(j.get("env"), dict):
                        j["env"] = {k: v for k, v in j["env"].items() if k not in SECRET_ENV and "KEY" not in k and "TOKEN" not in k}
                    txt = json.dumps(j, ensure_ascii=False, indent=2)
                except ValueError:
                    continue
            d.write_text(txt, encoding="utf-8")
    for n in SEED_DIRS:
        if (sysh / n).is_dir():
            _link_dir(sysh / n, h / n)

# ------------------------------------------------------------------ CRUD
def _new_id(label):
    base = re.sub(r"[^a-z0-9]+", "-", (label or "compte").lower()).strip("-")[:20] or "compte"
    return f"{base}-{secrets.token_hex(2)}"

def _clean_label(label):
    label = " ".join(str(label or "").split())[:40]
    if not label:
        raise ValueError("nom du compte requis")
    if re.search(r"sk-ant-|@", label):
        raise ValueError("le nom ne doit contenir ni adresse mail ni secret")
    return label

def create(label, kind, plan=None):
    if kind not in ("login", "token", "apikey"):
        raise ValueError("type de compte inconnu")
    d = load()
    a = {"id": _new_id(label), "label": _clean_label(label), "kind": kind, "enabled": False, "pending": True,
         "priority": max([x.get("priority", 0) for x in d["accounts"]] + [0]) + 1, "created": common.iso(),
         "plan_override": plan if plan in plans.PLANS else None}
    d["accounts"].append(a); save(d); journal("create", id=a["id"], kind=kind, undo=f"supprimer le compte {a['id']}")
    return a

def add_token(label, token, plan=None):
    token = (token or "").strip()
    if not re.fullmatch(r"sk-ant-oat\d\d-[A-Za-z0-9_\-]{20,400}", token):
        raise ValueError("jeton invalide : collez la valeur affichée par « claude setup-token » (commence par sk-ant-oat)")
    a = create(label, "token", plan)
    secret_set(a["id"], "TOKEN", token)
    return update(a["id"], {"enabled": True, "pending": False, "token_created": common.iso(),
                            "expires": (dt.datetime.now().astimezone() + dt.timedelta(days=365)).isoformat(timespec="seconds")})

def add_apikey(label, key):
    key = (key or "").strip()
    if not re.fullmatch(r"sk-ant-api\d\d-[A-Za-z0-9_\-]{20,400}", key):
        raise ValueError("clé API invalide (commence par sk-ant-api)")
    a = create(label, "apikey", "api")
    secret_set(a["id"], "APIKEY", key)
    return update(a["id"], {"enabled": True, "pending": False})

EDITABLE = {"label", "enabled", "priority", "plan_override", "reserve_opus", "note", "pending", "token_created", "expires",
            "email_hint", "plan_detected"}
def update(aid, patch):
    d = load()
    a = next((x for x in d["accounts"] if x["id"] == aid), None)
    if not a:
        raise KeyError("compte inconnu")
    old = {k: a.get(k) for k in patch}
    for k, v in patch.items():
        if k not in EDITABLE:
            continue
        if k == "label":
            v = _clean_label(v)
        if k == "plan_override" and v not in plans.PLANS and v is not None:
            raise ValueError("abonnement inconnu")
        if k == "enabled" and aid == SYSTEM_ID and not v and not any(x["enabled"] for x in d["accounts"] if x["id"] != aid):
            raise ValueError("au moins un compte doit rester actif")
        a[k] = v
    save(d); journal("update", id=aid, undo=old)
    return public(a)

def reorder(ids):
    d = load(); pos = {i: n for n, i in enumerate(ids)}
    for a in d["accounts"]:
        a["priority"] = pos.get(a["id"], 100 + a.get("priority", 0))
    d["accounts"].sort(key=lambda a: a["priority"]); save(d); journal("reorder", order=ids)
    return [public(a) for a in d["accounts"]]

def remove(aid):
    """Forget an extra account: vault secrets + sealed credentials removed, transcripts are NOT deleted (copied back first)."""
    if aid == SYSTEM_ID:
        raise ValueError("le compte du PC ne peut pas être retiré ici (ClaudyBot ne le déconnecte jamais)")
    d = load(); a = next((x for x in d["accounts"] if x["id"] == aid), None)
    if not a:
        raise KeyError("compte inconnu")
    from . import history
    history.sync_all_back(a)
    for w in ("TOKEN", "APIKEY"):
        secret_del(aid, w)
    p = common.state("accounts", aid)
    if p.exists():
        arch = common.state("accounts-removed", f"{aid}-{int(time.time())}")
        arch.parent.mkdir(parents=True, exist_ok=True)
        cred = home(a) / ".credentials.json"
        if cred.exists():
            cred.unlink()
        sealed = _sealed(a)
        if sealed.exists():
            sealed.unlink()
        for n in SEED_DIRS:   # junctions: unlink only, never follow
            j = home(a) / n
            if j.is_symlink() or (os.name == "nt" and j.exists() and _is_junction(j)):
                os.unlink(j) if j.is_symlink() else os.rmdir(j)
        shutil.move(str(p), str(arch))
    d["accounts"] = [x for x in d["accounts"] if x["id"] != aid]
    if d["settings"].get("active") == aid:
        d["settings"]["active"] = "auto"
    if d["settings"].get("opus_account") == aid:
        d["settings"]["opus_account"] = None
    save(d); journal("remove", id=aid, undo="dossier archivé sous state/accounts-removed (secrets non conservés)")
    return {"ok": True}

def _is_junction(p):
    try:
        return bool(os.lstat(p).st_file_attributes & 0x400)
    except (AttributeError, OSError):
        return False

def settings_set(patch):
    d = load(); s = d["settings"]; old = dict(s)
    ids = {a["id"] for a in d["accounts"]}
    for k, v in patch.items():
        if k in ("auto_switch", "notify_switch", "retry_after_switch"):
            s[k] = bool(v)
        elif k == "active":
            if v != "auto" and v not in ids:
                raise ValueError("compte inconnu")
            s[k] = v
        elif k == "opus_account":
            if v not in ids and v is not None:
                raise ValueError("compte inconnu")
            s[k] = v
    save(d); journal("settings", undo=old)
    return s

# ------------------------------------------------------------------ status / plan / health
def _claude_env(acct):
    env = dict(os.environ)
    try:
        st, un = env_for(acct)
    except ValueError:
        return None
    for k in un:
        env.pop(k, None)
    env.update(st)
    return env

def cli_status(acct, force=False):
    """`claude auth status --json` for this account (no network call is needed by the CLI for this)."""
    key = acct["id"]
    c = _status_cache.get(key)
    if c and not force and time.time() - c[0] < 600:
        return c[1]
    from core import runner
    env = _claude_env(acct)
    if env is None:
        return {"loggedIn": False, "error": "secret absent"}
    if acct["kind"] == "login":
        unseal(acct)
    try:
        cp = subprocess.run([*runner.claude_argv(), "auth", "status", "--json"], capture_output=True, text=True, timeout=25, env=env,
                            stdin=subprocess.DEVNULL, encoding="utf-8", errors="replace",
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        j = json.loads(cp.stdout[cp.stdout.find("{"):]) if "{" in cp.stdout else {"loggedIn": False, "error": f"code {cp.returncode}"}
    except Exception as e:
        j = {"loggedIn": False, "error": type(e).__name__}
    finally:
        if acct["kind"] == "login":
            release(acct)
    keep = {k: j.get(k) for k in ("loggedIn", "authMethod", "apiProvider", "loginExpiresAt", "subscriptionType", "planTier", "error")}
    em = j.get("email") or ""
    keep["email_hint"] = (em[:2] + "…@" + em.split("@")[-1]) if "@" in em else None   # masked, never the full address
    _status_cache[key] = (time.time(), keep)
    return keep

def health(acct, st=None):
    st = st or cli_status(acct)
    now = dt.datetime.now(dt.timezone.utc)
    exp = acct.get("expires") if acct["kind"] == "token" else (st.get("loginExpiresAt") or acct.get("expires"))
    days = None
    if exp:
        try:
            days = round((dt.datetime.fromisoformat(exp.replace("Z", "+00:00")) - now).total_seconds() / 86400, 1)
        except ValueError:
            pass
    lim = load()["limited"].get(acct["id"])
    limited = bool(lim and lim.get("until", "") > now.isoformat())
    state = "ok"
    if not st.get("loggedIn"):
        state = "deconnecte"
    elif limited:
        state = "limite"
    elif days is not None and days < 7 and acct["kind"] == "token":
        state = "expire_bientot"
    # Note: for `login`/`system` the CLI refreshes the short-lived access token itself; loginExpiresAt moves forward.
    return {"state": state, "logged_in": bool(st.get("loggedIn")), "expires_at": exp, "days_left": days,
            "limited_until": lim.get("until") if limited else None, "limited_reason": lim.get("reason") if limited else None}

def plan_of(acct, st=None):
    if acct.get("plan_override"):
        return acct["plan_override"]
    if acct["kind"] == "apikey":
        return "api"
    st = st or cli_status(acct)
    return plans.normalize(st.get("planTier") or st.get("subscriptionType"), st.get("authMethod"))

def public(a, deep=False):
    """What the app may see: never a secret, never a full email, never a filesystem path of credentials."""
    out = {k: a.get(k) for k in ("id", "label", "kind", "enabled", "pending", "priority", "created", "plan_override", "reserve_opus",
                                 "note", "expires")}
    out["system"] = a["kind"] == "system"
    out["has_secret"] = a["kind"] in ("system", "login") or bool(secret_get(a["id"], "TOKEN" if a["kind"] == "token" else "APIKEY"))
    if deep:
        st = cli_status(a)
        out["status"] = {k: st.get(k) for k in ("loggedIn", "authMethod", "subscriptionType", "planTier", "email_hint", "error")}
        out["plan"] = plan_of(a, st); out["plan_info"] = plans.PLANS.get(out["plan"])
        out["health"] = health(a, st)
    return out

def listing(deep=True):
    d = load()
    accts = sorted(d["accounts"], key=lambda a: a.get("priority", 0))
    return {"accounts": [public(a, deep) for a in accts], "settings": d["settings"], "kinds": [
        {"id": "login", "label": "Connexion à l'abonnement (sans clé API)", "how": "Lien Claude à ouvrir, puis code à coller ici"},
        {"id": "token", "label": "Jeton longue durée (claude setup-token)", "how": "Valable 1 an, collé une seule fois"},
        {"id": "apikey", "label": "Clé API Console", "how": "Facturée à l'usage, sans limite 5 h ni hebdo"}],
        "plans": plans.PLANS}

# ------------------------------------------------------------------ choice, quota, failover
def is_limited(aid, d=None):
    d = d or load(); lim = d["limited"].get(aid)
    return bool(lim and lim.get("until", "") > dt.datetime.now(dt.timezone.utc).isoformat())

def exhausted(aid):
    """True when the last EXACT usage read (CLI get_usage / pushed event) shows a full or locked window not yet reset."""
    try:
        from . import usage as _u
        c = _u._cache.get(aid)
    except Exception:
        return False
    if not c:
        return False
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    for w in ((c[1] or {}).get("windows") or {}).values():
        if (w.get("pct") or 0) >= 100 or w.get("locked"):
            if not w.get("resets_at") or str(w["resets_at"]) > now:
                return True
    return False

def usable(a, d=None):
    return a.get("enabled") and not a.get("pending") and not is_limited(a["id"], d) and not exhausted(a["id"])

def pick(model=None, requested=None, exclude=()):
    """Account for the next turn: explicit > manual active > Opus reservation > priority order (auto-switch skips limited ones)."""
    d = load(); s = d["settings"]
    accts = sorted([a for a in d["accounts"] if a["id"] not in exclude], key=lambda a: a.get("priority", 0))
    by = {a["id"]: a for a in accts}
    from remote.server import models as _m
    want = requested or (s.get("active") if s.get("active") != "auto" else None)
    if not want and _m.family(model or "") == "opus" and s.get("opus_account") in by:
        want = s["opus_account"]
    if want and want in by:
        a = by[want]
        if usable(a, d) or not s.get("auto_switch"):
            return a
    for a in accts:
        if usable(a, d) and not (a.get("reserve_opus") and _m.family(model or "") != "opus"):
            return a
    for a in accts:
        if usable(a, d):
            return a
    return by.get(SYSTEM_ID) or (accts[0] if accts else None)

_RESET = re.compile(r"\|(\d{9,10})")
def parse_reset(text):
    m = _RESET.search(text or "")
    if m:
        return dt.datetime.fromtimestamp(int(m.group(1)), dt.timezone.utc)
    m = re.search(r"resets?\s+(?:at\s+)?(\d{1,2})(?::(\d\d))?\s*(am|pm)?", text or "", re.I)
    if m:
        h = int(m.group(1)) % 12 + (12 if (m.group(3) or "").lower() == "pm" else 0) if m.group(3) else int(m.group(1))
        now = dt.datetime.now().astimezone()
        t = now.replace(hour=h % 24, minute=int(m.group(2) or 0), second=0, microsecond=0)
        if t <= now:
            t += dt.timedelta(days=1)
        return t.astimezone(dt.timezone.utc)
    return None

def mark_limited(aid, text=""):
    until = parse_reset(text) or (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1))
    kind = "hebdo" if re.search(r"week|hebdo", text or "", re.I) else ("5 h" if re.search(r"5.?hour|session", text or "", re.I) else "limite")
    d = load(); d["limited"][aid] = {"until": until.isoformat(timespec="seconds"), "reason": kind, "at": common.iso()}; save(d)
    journal("limited", id=aid, until=d["limited"][aid]["until"], undo="POST /api/accounts/<id>/clear-limit")
    return d["limited"][aid]

def clear_limit(aid):
    d = load(); d["limited"].pop(aid, None); save(d)

def next_after_limit(aid, model=None):
    """The account to continue on after `aid` hit its quota (None when auto-switch is off or none is free)."""
    d = load()
    if not d["settings"].get("auto_switch"):
        return None
    a = pick(model, exclude=(aid,))
    return a if a and a["id"] != aid and usable(a) else None

def usage_by_account(days=7):
    cut = (dt.datetime.now().astimezone() - dt.timedelta(days=days)).isoformat()
    out = {}
    for r in common.read_jsonl(common.state("remote-runs.jsonl"), 5000):
        if (r.get("ts") or "") < cut:
            continue
        k = r.get("account") or SYSTEM_ID
        x = out.setdefault(k, {"turns": 0, "cost": 0.0, "tokens": 0, "limits": 0, "switches": 0})
        x["turns"] += 1; x["cost"] = round(x["cost"] + (r.get("cost") or 0), 4); x["tokens"] += r.get("tokens") or 0
        x["limits"] += 1 if r.get("limit") else 0; x["switches"] += len(r.get("switches") or [])
    return out
