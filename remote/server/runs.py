"""Turn runner: `claude -p` stream-json, live events, cancel, permission relay to the phone.
Permissions: claude is started with --permission-prompt-tool mcp__cbremote__approve; perm_mcp.py forwards each
request to this server (/internal/perm, localhost + per-run token) and blocks until the phone answers (or 10 min -> deny)."""
import collections, json, os, re, secrets, subprocess, sys, threading, time, pathlib
from core import common, router, runner as core_runner, redact
from remote.server import logs, models, turncost

RUNS = {}
PERMS = {}   # perm_id -> {run, tool, input, decision, event}
_lock = threading.Lock()

class Run:
    def __init__(self, rid, meta):
        self.id, self.meta = rid, meta
        self.events, self.cv = [], threading.Condition()
        self.proc, self.done, self.session_id = None, False, meta.get("session_id")
        # 2.30 : entrée continue (stream-json) : un message peut entrer dans le tour sans l'arrêter
        self.live, self.accepting, self.live_lock = False, False, threading.Lock()
        self.first_text, self.first_pending, self.queued, self.held = "", False, [], None
        self.token = secrets.token_urlsafe(24)
        self.started = time.time()
        self.message = (meta.get("message") or "")[:4000]

    def emit(self, ev):
        with self.cv:
            ev["i"] = len(self.events)
            self.events.append(ev)
            self.cv.notify_all()

    def wait_from(self, i, timeout=25):
        with self.cv:
            if len(self.events) <= i and not self.done:
                self.cv.wait(timeout)
            return self.events[i:], self.done

def _mcp_config(run, port):
    py = sys.executable
    return json.dumps({"mcpServers": {"cbremote": {"type": "stdio", "command": py,
        "args": ["-X", "utf8", str(pathlib.Path(__file__).with_name("perm_mcp.py"))],
        "env": {"CBR_URL": f"http://127.0.0.1:{port}/internal/perm", "CBR_RUN": run.id, "CBR_TOKEN": run.token,
                "CLAUDYBOT_ROOT": str(common.root())}, "alwaysLoad": True}}})

def emit_up(run, ev):
    """Émet l'événement dans le tour, et dans les tours appelants : une autorisation demandée par un agent appelé
    doit apparaître dans la conversation que Monsieur regarde, pas seulement dans Notifications."""
    run.emit(dict(ev))
    seen, cur = {run.id}, run
    while True:
        parent = RUNS.get(cur.meta.get("parent_run") or "")
        if not parent or parent.id in seen or parent.done:
            return
        seen.add(parent.id)
        parent.emit({**ev, "from_agent": run.meta.get("agent_name") or run.meta.get("agent")})
        cur = parent

MODES = ("default", "acceptEdits", "plan")

def live_enabled():
    """2.30 : les tours de l'application parlent à Claude par l'entrée standard (stream-json), pour qu'un message puisse y entrer
    pendant le travail. Réglage `remote.live_input` (vrai par défaut) : faux = ancien mode, le message en argument."""
    try:
        return (common.config().get("remote") or {}).get("live_input", True) is not False
    except Exception:
        return True

def build_cmd(run, port, message, session_id=None, model=None, effort=None, agent=None, fork=False, add_dirs=(), mode=None, extra=(), live=False):
    cmd = [*core_runner.claude_argv(), "-p", *([] if live else [message]), *(["--input-format", "stream-json", "--replay-user-messages"] if live else []),
           "--output-format", "stream-json", "--verbose", "--include-partial-messages",
           "--mcp-config", _mcp_config(run, port), "--permission-prompt-tool", "mcp__cbremote__approve"]
    if session_id:
        cmd += ["--resume", session_id]
        if fork:
            cmd += ["--fork-session"]   # new session id, original conversation untouched
    if mode in MODES and mode != "default":
        cmd += ["--permission-mode", mode]
    for d in add_dirs:
        cmd += ["--add-dir", str(d)]
    if model:
        cmd += ["--model", model]
    if effort and models.family(model) != "haiku":
        cmd += ["--effort", effort]
    if agent:
        cmd += ["--agent", agent]
    cmd += list(extra or ())   # ClaudyBot: --autocompact <window> (context module)
    try:   # connecteurs coupés dans l'app : leurs outils sont retirés du tour
        from remote.server import connectors
        cmd += connectors.disallowed_args()
    except Exception as e:
        logs.exc("connecteurs", e)
    return cmd

def _norm(run, d):
    t = d.get("type")
    if t == "system" and d.get("subtype") == "init":
        run.session_id = d.get("session_id") or run.session_id
        try:
            from remote.server import connectors
            connectors.note_init(d.get("mcp_servers"))
        except Exception as e:
            logs.exc("connecteurs", e)
        if run.meta.get("group") and run.session_id:   # conversation d'un groupe : retenue dès le début
            try:
                from remote.server import groups
                groups.set_session(run.meta["group"], run.session_id)
            except Exception as e:
                logs.exc("groupe", e)
        run.meta["model_id"] = d.get("model")
        return [{"t": "init", "session_id": run.session_id, "model": d.get("model")}]
    if t == "rate_limit_event":   # exact usage pushed by the CLI during the turn (same values as /usage)
        try:
            from remote.server.accounts import usage as _usage
            _usage.pushed(run.meta.get("account") or _usage.SYSTEM_ID, d.get("rate_limit_info"))
        except Exception:
            pass
        info = d.get("rate_limit_info") or {}
        return [{"t": "limits", "status": info.get("status"), "type": info.get("rateLimitType"), "resets_at": info.get("resetsAt")}]
    if t == "stream_event":
        e = d.get("event") or {}
        dl = e.get("delta") or {}
        if e.get("type") == "content_block_delta" and dl.get("type") == "text_delta":
            return [{"t": "delta", "text": dl.get("text", "")}]
        if e.get("type") == "content_block_delta" and dl.get("type") == "thinking_delta":
            run._think = getattr(run, "_think", "") + dl.get("thinking", "")
            return [{"t": "thinking_delta", "text": dl.get("thinking", "")}]
        return []
    if t == "assistant":
        out = []
        for b in (d.get("message") or {}).get("content") or []:
            if b.get("type") == "text":
                out.append({"t": "text", "text": b.get("text", "")})
            elif b.get("type") == "thinking":
                # the final block may be empty (redacted) while the deltas carried the text: use the buffer
                txt = (b.get("thinking") or "").strip() or getattr(run, "_think", "").strip()
                run._think = ""
                if txt:
                    out.append({"t": "thinking", "text": txt[:6000]})
            elif b.get("type") == "tool_use":
                out.append({"t": "tool", "name": b.get("name"), "input": json.dumps(b.get("input"), ensure_ascii=False)[:1200], "id": b.get("id")})
        return out
    if t == "user":
        out = []
        for b in (d.get("message") or {}).get("content") or []:
            if isinstance(b, dict) and b.get("type") == "tool_result":
                c = b.get("content")
                txt = c if isinstance(c, str) else " ".join(x.get("text", "") for x in (c or []) if isinstance(x, dict))
                ev = {"t": "tool_result", "text": redact.redact(txt or "")[:1200], "id": b.get("tool_use_id")}
                n = sum(1 for x in c if isinstance(x, dict) and x.get("type") == "image") if isinstance(c, list) else 0
                if n:   # image renvoyée à Claude : l'app la demande à la conversation (sessions.image_bytes, « tool:<id>.<n> »)
                    ev["imgs"] = min(n, 8)
                out.append(ev)
        return out
    if t == "result":
        run.session_id = d.get("session_id") or run.session_id
        res = d.get("result") or ""
        lim = bool(d.get("is_error")) and bool(re.search(r"hit your .*limit|usage limit|rate.?limit", res, re.I))
        if d.get("is_error"):
            logs.log("warn" if lim else "error", ("limite d'usage Claude atteinte : " if lim else "tour en erreur : ") + res[:200], run=run.id)
        total, source = d.get("total_cost_usd"), run.meta.get("session_id")
        spent = None
        if total is not None:   # le total annoncé est celui de la conversation : on garde la part de ce tour (2.28.1)
            run.meta["session_cost"] = total
            spent = round(turncost.turn(total, d.get("usage"), run.meta.get("model_id") or run.meta.get("model"),
                                        turncost.previous(source), bool(source)), 6)
        return [{"t": "done", "result": d.get("result"), "is_error": d.get("is_error"), "cost": spent,
                 "secs": round(time.time() - run.started), "error": d.get("result") if d.get("is_error") else None,
                 "session_id": run.session_id, "limit": lim, "turns": d.get("num_turns"), "usage": d.get("usage")}]
    return []

# ---- 2.30 : entrée continue. Le tour tourne avec `--input-format stream-json` : un message envoyé pendant le travail est écrit sur
# l'entrée de Claude, qui le lit à la prochaine pause (après un outil) et poursuit. Rien n'est arrêté : consoles, tâches et
# outils en cours continuent.
HOLD_SECS = 10   # un message écrit sans que Claude confirme l'avoir lu : on n'attend pas plus longtemps pour finir le tour

def _write_user(run, text):
    """Un message utilisateur sur l'entrée de Claude (appelé avec run.live_lock)."""
    line = json.dumps({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}}, ensure_ascii=False)
    run.proc.stdin.write(line + "\n")
    run.proc.stdin.flush()

def _close_stdin(run):
    """Ferme l'entrée : Claude termine et quitte (sinon il attend un autre message)."""
    with run.live_lock:
        run.accepting = False
        p = run.proc.stdin if run.proc else None
    if p:
        try:
            p.close()
        except (OSError, ValueError):
            pass

def _replayed(run, d):
    """Claude a lu un message de l'entrée (écho `isReplay`) : le premier, ou un message envoyé en cours de route."""
    c = (d.get("message") or {}).get("content")
    txt = c if isinstance(c, str) else "".join(b.get("text", "") for b in c or [] if isinstance(b, dict) and b.get("type") == "text")
    with run.live_lock:
        if run.first_pending and txt == run.first_text:
            run.first_pending = False
        elif txt in run.queued:
            run.queued.remove(txt)
        elif run.first_pending:
            run.first_pending = False
        elif run.queued:
            run.queued.pop(0)

HANDOFF = None   # branché par agentlink : passage de la conversation sur un autre PC, décidé par Claude (pc_switch)

def _handoff(run):
    """Fin d'un tour où Claude a demandé pc_switch : la conversation est complète, le passage a lieu juste avant `done`."""
    h = run.meta.get("handoff")
    if not h:
        return
    if not HANDOFF or run.meta.get("cancelled"):
        run.meta.pop("handoff", None)
        run.emit({"t": "error", "text": f"Passage sur {h['pc']} annulé : le tour a été arrêté."})
        return
    try:
        HANDOFF(run)
    except Exception as e:
        logs.exc("changement d'appareil", e)

def _live_done(run, ev):
    """Fin d'un tour. Si un message envoyé en cours de route n'a pas encore été lu, Claude va en faire un autre tour tout de suite :
    on garde cette fin et on attend la suivante (au plus HOLD_SECS). Sinon on ferme l'entrée et la fin part."""
    with run.live_lock:
        if run.queued:
            run.held = ev
            threading.Timer(HOLD_SECS, _release_held, (run, ev)).start()
            return None
        run.held = None
    _close_stdin(run)
    return ev

def _release_held(run, ev):
    with run.live_lock:
        if run.held is not ev or run.done:
            return
        run.held, run.queued = None, []
    logs.log("warn", "message envoyé en cours de route : Claude ne l'a pas relu à temps, le tour se termine", run=run.id)
    run.emit(ev)
    _close_stdin(run)

def can_inject(run):
    return bool(run and run.live and run.accepting and not run.done and run.proc is not None and run.proc.poll() is None)

def inject(run, text):
    """Fait entrer `text` dans le tour en cours, sans l'arrêter. Faux si ce tour ne peut plus (ou ne sait pas) recevoir de message."""
    text = (text or "").strip()
    if not text:
        return False
    with run.live_lock:
        if not can_inject(run):
            return False
        try:
            _write_user(run, text)
        except (OSError, ValueError):
            return False
        run.queued.append(text)
    run.emit({"t": "injected", "text": text[:4000]})
    return True

# aussi les outils qui agissent sans demander : planifications, envois, sous-agents, worktrees
WRITE_TOOLS = ("Edit,Write,MultiEdit,NotebookEdit,Bash,PowerShell,Task,Agent,SendMessage,CronCreate,CronDelete,"
               "RemoteTrigger,ScheduleWakeup,EnterWorktree,ExitWorktree,PushNotification,DesignSync,Monitor,Workflow")
LOOK_ONLY = ("Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch", "ToolSearch", "TodoWrite") + tuple("mcp__cbremote__" + x for x in (
    "agents_list", "agent_history", "agent_ask", "ask_user", "routine_list", "routine_suggest", "pc_list", "pc_read", "skill_search", "skill_read",
    "geo_search", "geo_route", "trajet", "web_page", "browser_open", "browser_look", "browser_scroll", "browser_back", "browser_close", "desktop_look", "phone_look"))   # permis à un tour en lecture seule


def policy_of(agent):
    """Droits propres à un agent (fiche › Droits) : "" = comme le réglage général, « ask », « read » ou « auto »."""
    if not agent or not re.fullmatch(r"[a-z0-9-]{2,47}", agent):
        return ""
    p = (common.load_json(common.p("agents", agent, "agent.json"), {}) or {}).get("policy")
    return p if p in ("ask", "read", "auto") else ""


def start(port, message, cwd, session_id=None, model="auto", effort=None, agent=None, on_done=None, login=None,
          fork=False, add_dirs=(), mode=None, account=None, boost=None, boost_args=(), agent_args=(), side=False, readonly=None, live=False):
    """account: optional ClaudyBot hooks object (accounts.runtime.TurnAccount) giving env / extra args / failover.
    live (2.30) : le message part par l'entrée standard et reste ouvert aux messages envoyés pendant le travail (`inject`)."""
    rclass, auto = None, model in (None, "", "auto")
    if auto:
        r = router.route(message, session_id)
        model, effort, rclass = r["model"], effort or r["effort"], r.get("class")
    note = None
    if auto:   # quota réel du compte : un cran plus bas quand il s'épuise (2.19)
        try:
            from remote.server import quota
            model, effort, note = quota.adjust(model, effort, rclass, account.id if account else None)
        except Exception as e:
            logs.exc("quota", e)
    policy = policy_of(agent)
    readonly = readonly or ("droits de l'agent" if policy == "read" else None)
    if readonly:   # les outils qui écrivent sont retirés du tour ; le reste est refusé à la demande
        agent_args, mode = list(agent_args or ()) + ["--disallowedTools", WRITE_TOOLS], "default"
    elif policy == "ask":
        mode = "default" if mode == "acceptEdits" else mode
    live = bool(live) and live_enabled()
    rid = secrets.token_hex(8)
    run = Run(rid, {"message": message, "cwd": cwd, "session_id": session_id, "model": model, "effort": effort, "agent": agent, "login": login, "side": side,
                    "auto": auto, "class": rclass, "fork": bool(fork), "mode": mode or "default",
                    "account": account.id if account else None, "switches": [], "boost": boost, "auto_note": note,
                    "readonly": readonly, "policy": policy})
    with _lock:
        RUNS[rid] = run
        for old in [k for k, v in RUNS.items() if v.done and time.time() - v.started > 6 * 3600]:
            RUNS.pop(old, None)   # keep memory bounded on a 24/7 daemon
    def spawn(msg, sid, frk):
        extra = (account.extra_args(sid, model) if account else []) + list(agent_args or ()) + list(boost_args or ())
        cmd = build_cmd(run, port, msg, sid, model, None if boost_args else effort, agent, frk, add_dirs, mode, extra, live)
        # Outils chargés à la demande (ENABLE_TOOL_SEARCH) : avec les connecteurs claude.ai (des centaines d'outils), tout charger
        # d'emblée coûtait des centaines de milliers de jetons par message. Les outils de ClaudyBot restent toujours visibles (alwaysLoad).
        env = dict(os.environ, CLAUDYBOT_ROOT=str(common.root()), CLAUDYBOT_REMOTE="1", ENABLE_TOOL_SEARCH="true")
        try:   # secrets des connecteurs MCP (coffre) référencés par ${CBR_MCP_...}
            from remote.server import extensions, agentlink
            env.update(extensions.secret_env()); env.update(agentlink.secret_env())
        except Exception:
            pass
        if account:
            st, un = account.env()
            for k in un:
                env.pop(k, None)
            env.update(st)
            account.before(sid)
        if run.proc is not None:
            _close_stdin(run)
        run.proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.PIPE if live else subprocess.DEVNULL,
                                    env=env, text=True, encoding="utf-8", errors="replace", bufsize=1,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if live:
            with run.live_lock:
                run.live, run.accepting, run.queued, run.held = True, True, [], None
                run.first_text, run.first_pending = msg, True
                _write_user(run, msg)
    run.emit({"t": "start", "run": rid, "model": model, "effort": effort, "agent": agent, "auto": auto, "class": rclass, "auto_note": note,
              "fork": bool(fork), "mode": run.meta["mode"], "account": account.public() if account else None})
    try:   # instantané du dépôt avant le tour (diff par tour, annulation) : ne modifie rien
        from remote.server import codespace
        run.meta["snap"] = codespace.snapshot(cwd)
    except Exception:
        run.meta["snap"] = None
    try:
        spawn(message, session_id, fork)
    except Exception as e:
        logs.log("error", f"lancement de claude impossible : {redact.redact(str(e))}"); run.emit({"t": "error", "text": f"lancement impossible : {redact.redact(str(e))}"}); run.done = True
        if account:
            account.after(run.session_id)
        return run

    def reader():
        nonlocal account
        got_done = False
        while True:
            held = None
            for line in run.proc.stdout:
                line = line.strip()
                if not line:
                    continue
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if run.live and d.get("type") == "user" and d.get("isReplay"):   # Claude vient de lire un message de l'entrée
                    _replayed(run, d)
                    continue
                for ev in _norm(run, d):
                    if ev["t"] == "done" and run.live:
                        ev = _live_done(run, ev)
                        if ev is None:
                            continue
                    if ev["t"] == "done" and account:
                        held = ev; continue   # emitted after the transcript is copied back (and maybe continued on another account)
                    got_done = got_done or ev["t"] == "done"
                    if ev["t"] == "done" and run.meta.get("handoff") and not ev.get("is_error"):
                        _handoff(run)
                    run.emit(ev)
            rc = run.proc.wait()
            if not held:
                break
            if not held.get("limit") or run.meta.get("cancelled"):
                account.after(run.session_id); account = None
                if run.meta.get("handoff") and not held.get("is_error"):
                    _handoff(run)
                run.emit(held); got_done = True
                break
            nxt = account.failover(held.get("result") or held.get("error") or "", run.session_id)
            if account:
                account.after(run.session_id)
            if not nxt:
                run.emit(held); got_done = True; break
            prev = account.public(); account = nxt
            run.meta["switches"].append({"from": prev["id"], "to": nxt.id, "at": common.iso()}); run.meta["account"] = nxt.id
            run.emit({"t": "account_switch", "from": prev, "to": nxt.public(), "reason": "limite atteinte", "text": (held.get("result") or "")[:200]})
            try:
                spawn(nxt.resume_message(run.meta["message"]), run.session_id, False)
            except Exception as e:
                run.emit({"t": "error", "text": f"bascule impossible : {redact.redact(str(e))}"}); run.emit(held); got_done = True; break
        if account:
            account.after(run.session_id)
        err = run.proc.stderr.read()[-800:] if run.proc.stderr else ""
        _close_stdin(run)
        if not got_done and not any(e.get("t") == "done" for e in run.events):
            run.emit({"t": "done", "result": None, "is_error": True, "cancelled": run.meta.get("cancelled", False),
                      "error": redact.redact(err) or f"code {rc}", "session_id": run.session_id})
        with run.cv:
            run.done = True; run.cv.notify_all()
        for p in [p for p in PERMS.values() if p["run"] == rid and p["decision"] is None]:
            p["decision"] = "deny"; p["event"].set()
        last = next((e for e in reversed(run.events) if e["t"] == "done"), {})
        cost = last.get("cost") or 0
        if run.meta.get("snap"):
            try:
                from remote.server import codespace
                run.meta["snap_after"] = codespace.snapshot(run.meta.get("cwd"))
            except Exception:
                run.meta["snap_after"] = None
        common.append_jsonl(common.state("remote-runs.jsonl"), {"ts": common.iso(), "run": rid, "session": run.session_id,
                            "model": model, "effort": effort, "agent": agent, "class": rclass, "secs": round(time.time() - run.started),
                            "rc": rc, "cost": cost, "session_cost": run.meta.get("session_cost"), "turn": True,
                            "cancelled": run.meta.get("cancelled", False), "login": login,
                            "account": run.meta.get("account"), "switches": run.meta.get("switches") or None, "limit": bool(last.get("limit")),
                            "cwd": run.meta.get("cwd"), "snap": run.meta.get("snap"), "snap_after": run.meta.get("snap_after"),
                            "tokens": sum((last.get("usage") or {}).get(k) or 0 for k in ("input_tokens", "output_tokens", "cache_creation_input_tokens")),
                            "tools": dict(collections.Counter(str(e.get("name")) for e in run.events if e.get("t") == "tool").most_common(12)), "auto_note": note})
        try:
            from core import budget
            budget.record(cost, "remote-routine" if login == "routine" else "remote",
                          {"session": run.session_id, "model": model, "turn": True})
        except Exception:
            pass
        if on_done:
            try:
                on_done(run)
            except Exception:
                pass
        try:   # messages en attente (2.28) : envoyer le suivant, mettre en pause, ou attendre le quota
            if not run.meta.get("side"):
                from remote.server import resume
                resume.on_turn_end(rid, run.session_id, not last.get("is_error"), bool(last.get("limit")), bool(run.meta.get("cancelled")),
                                   run.meta.get("chat_body"), any(e.get("t") == "tool" for e in run.events), seen=lambda: run.meta.__setitem__("queue_seen", True))
        except Exception as e:
            logs.exc("messages en attente", e)
        run.meta["queue_seen"] = True
        try:   # routines « à la fin d'un tour »
            from remote.server import triggers
            triggers.on_turn_end(run)
        except Exception as e:
            logs.exc("déclencheurs", e)
    threading.Thread(target=reader, daemon=True).start()
    return run

def cancel(rid):
    run = RUNS.get(rid)
    if not run or not run.proc or run.done:
        return False
    run.meta["cancelled"] = True
    run.proc.terminate()  # only our own child `claude -p` process
    try:
        run.proc.wait(5)
    except subprocess.TimeoutExpired:
        run.proc.kill()
    return True

def perm_request(rid, token, tool, tool_input, timeout=600):
    run = RUNS.get(rid)
    if not run or not secrets.compare_digest(run.token, token or ""):
        return {"behavior": "deny", "message": "run inconnu"}
    if run.meta.get("readonly") and tool not in LOOK_ONLY:
        emit_up(run, {"t": "perm_auto", "tool": tool, "input": "", "why": "refusé : lecture seule"})
        return {"behavior": "deny", "message": f"Ce tour est en lecture seule ({run.meta['readonly']}) : cette action n'est pas permise."}
    from . import agentlink
    if tool in agentlink.AUTO_ALLOW:   # lecture seule entre agents : pas de question sur le téléphone
        return {"behavior": "allow", "updatedInput": tool_input}
    if tool == "mcp__cbremote__agent_ask" and run.meta.get("allow_agents"):
        # Monsieur a lui-même désigné ces agents (mention @ ou membres du groupe) : les appeler ne se redemande pas.
        # Leurs propres actions sensibles restent soumises à autorisation.
        a = agentlink._find((tool_input or {}).get("agent"))
        if a and a["slug"] in run.meta["allow_agents"]:
            return {"behavior": "allow", "updatedInput": tool_input}
    from . import permrules
    try:
        auto, why = permrules.auto_decision(tool, tool_input, run.meta.get("cwd"), run.meta.get("policy"))
    except Exception as e:   # jamais d'autorisation automatique sur une erreur : on demande
        auto, why = False, None
        common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "permrules", "error": repr(e)[:300]})
    shown, buy = tool_input, None
    if tool.startswith("mcp__cbremote__browser_"):   # la carte dit sur quoi on agit, pas seulement « e12 »
        try:
            from remote.server import browser
            shown = {**tool_input, **browser.describe(run.meta.get("agent"), tool_input)}
            if tool.endswith(("click", "type")) and (re.search(r"(?i)\b(payer|paiement|acheter|commander|passer la commande|checkout|buy|pay now|virement|supprimer|delete)\b", shown.get("element", ""))
                                                     or (tool.endswith("click") and not tool_input.get("ref") and auto)):
                auto, buy = False, "achat, paiement, suppression ou clic à l'aveugle dans le navigateur"   # jamais automatique
        except Exception as e:
            auto = False; logs.exc("navigateur", e)
    if auto:   # « Toujours autoriser » ou « Tout autoriser » : rien à demander, mais tout est tracé
        emit_up(run, {"t": "perm_auto", "tool": tool, "input": json.dumps(tool_input, ensure_ascii=False)[:300], "why": why})
        from . import auth
        auth.audit("permission-auto", run=rid, tool=tool, why=why, login=run.meta.get("login"))
        return {"behavior": "allow", "updatedInput": tool_input}
    pid = secrets.token_hex(6)
    rule = None if why else permrules.rule_for(tool, tool_input, run.meta.get("cwd"))
    if buy:
        why, rule = buy, None
    p = {"id": pid, "run": rid, "tool": tool, "input": shown, "decision": None, "event": threading.Event(), "ts": common.iso(),
         "red": why, "rule": rule}
    PERMS[pid] = p
    emit_up(run, {"t": "perm", "id": pid, "tool": tool, "input": json.dumps(shown, ensure_ascii=False)[:1500],
                  "red": why, "always": rule["label"] if rule else None})
    try:   # le téléphone peut être fermé : on prévient toujours (réglable par type dans Réglages › Notifications)
        from . import push
        text, whole = plain_action(tool, shown)
        quick = {"id": pid, "allow": bool(whole and not why)}   # « Autoriser » seulement si tout est visible et hors liste rouge
        if run.meta.get("depth"):
            push.notify(f"Permission · {run.meta.get('agent')}", f"Appelé par {run.meta.get('parent_agent') or 'un agent'} · {tool} : {text}", "/#/notifications", kind="perm", perm=quick)
        else:
            push.notify("Autorisation demandée", f"{run.meta.get('agent') or 'Claude'} · {tool} : {text}", f"/#/chat/{run.session_id or ''}", kind="perm", perm=quick)
    except Exception:
        pass
    p["event"].wait(timeout)
    dec = p["decision"] or "deny"
    # « Toujours » reste « Toujours » à l'écran (la carte, et la relecture du fil), même si l'action passe comme « allow »
    emit_up(run, {"t": "perm_done", "id": pid, "decision": "always" if dec == "allow" and p.get("always_set") else dec})
    if dec == "allow":
        return {"behavior": "allow", "updatedInput": tool_input}
    return {"behavior": "deny", "message": "Refusé par Monsieur depuis le téléphone." if p["decision"] else "Pas de réponse (délai dépassé)."}

def plain_action(tool, inp):
    """(action en clair, vrai si elle est montrée en entier) pour la notification."""
    inp = inp if isinstance(inp, dict) else {}
    if tool in ("Bash", "PowerShell") and inp.get("command"):
        text = str(inp["command"])
        extra = {k for k in inp if k not in ("command", "description", "timeout")}
    else:
        text = " · ".join(f"{k}={v}" if isinstance(v, str) else f"{k}={json.dumps(v, ensure_ascii=False)}" for k, v in inp.items())
        extra = set()
    clean = redact.redact(text)
    return clean[:150], bool(text) and not extra and clean == text and len(text) <= 150


def perm_decide(pid, decision, login=None):
    p = PERMS.get(pid)
    if not p or p.get("kind") in ("ask", "secret") or p["decision"] is not None or decision not in ("allow", "deny", "always"):
        return False
    if decision == "always":   # « Toujours autoriser » : cette demande passe, et les suivantes du même genre aussi
        from . import permrules
        if p.get("red") or not p.get("rule"):
            return False
        permrules.add(p["rule"], login)
        p["always_set"] = True
        decision = "allow"
    p["decision"] = decision; p["event"].set()
    from . import auth
    auth.audit("permission", id=pid, tool=p["tool"], decision="always" if p.get("always_set") else decision, login=login)
    return True

def running_for(session_id):
    """The live (not finished) run of a session, if any — lets a reopened chat rebuild the current turn exactly once."""
    for r in list(RUNS.values()):
        if not r.done and session_id and r.session_id == session_id and not r.meta.get("side") and not any(e.get("t") == "done" for e in r.events[-3:]):
            return r
    return None

def pending():
    out = []
    for p in list(PERMS.values()):
        if p["decision"] is not None:
            continue
        r = RUNS.get(p["run"])
        d = {"id": p["id"], "run": p["run"], "tool": p["tool"], "kind": p.get("kind") or "perm", "agent": r.meta.get("agent") if r else None,
             "session_id": r.session_id if r else None, "input": json.dumps(p["input"], ensure_ascii=False)[:800],
             "red": p.get("red"), "always": (p.get("rule") or {}).get("label")}
        if p.get("kind") in ("ask", "secret"):
            d.update(p["input"])
        out.append(d)
    return out
