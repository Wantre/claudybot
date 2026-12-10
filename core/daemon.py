"""ClaudyBot daemon (24/7, like OpenBot): scheduler + health + peers + Discord bridge + dashboard server.
Start: pythonw -m core.daemon   (installed by daemon/install-daemon.ps1: Startup shortcut + Watchdog task, no admin/UAC)
Options: --once (one tick, for tests)  --dry (never call claude)  --no-http
Never reboots, never kills other processes. Single instance via state/daemon.lock heartbeat.
"""
import sys, os, pathlib, time, json, threading, datetime, subprocess, http.server, socketserver, urllib.request
from . import common, routines, runner, budget, dashboard

TICK = 30

def _lock_ok():
    hb = common.load_json(common.state("daemon.json"), {}) or {}
    if hb.get("mode") == "daemon" and hb.get("pid") and hb.get("pid") != os.getpid():
        try:
            age = (common.now() - datetime.datetime.fromisoformat(hb["heartbeat"])).total_seconds()
        except Exception:
            age = 9999
        if age < 3 * TICK:
            return False
    return True

def heartbeat(extra=None):
    st = {"pid": os.getpid(), "host": common.hostname(), "heartbeat": common.iso(),
          "role": common.config().get("machine_role", "main"), "version": (common.p("VERSION").read_text().strip() if common.p("VERSION").exists() else "?")}
    if extra:
        st.update(extra)
    common.save_json(common.state("daemon.json"), st)

def check_peers():
    out = {}
    for peer in common.config().get("peers", []):
        url = f"http://{peer['host']}:{peer.get('port', 8790)}/health"
        try:
            with urllib.request.urlopen(url, timeout=5) as r:
                out[peer["name"]] = json.loads(r.read().decode()).get("heartbeat", "ok")
        except Exception as e:
            out[peer["name"]] = f"DOWN ({type(e).__name__})"
            restart = peer.get("restart_cmd")  # e.g. ["ssh","serveur","schtasks","/Run","/TN","ClaudyBot\\Watchdog"]
            if restart:
                last = common.load_json(common.state("peer-restart.json"), {}) or {}
                prev = last.get(peer["name"])
                if not prev or (common.now() - datetime.datetime.fromisoformat(prev)).total_seconds() > 900:
                    subprocess.run(restart, capture_output=True, timeout=60,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                    last[peer["name"]] = common.iso(); common.save_json(common.state("peer-restart.json"), last)
    common.save_json(common.state("peers.json"), {"checked": common.iso(), "peers": out})
    return out

def internal(r):
    """Non-LLM routines (cost 0)."""
    act = r.get("action")
    if act == "health":
        return {"ok": True, "result": json.dumps(check_peers(), ensure_ascii=False)}
    if act == "router-tune":
        from . import learn
        return {"ok": True, "result": json.dumps(learn.tune(), ensure_ascii=False)}
    if act == "skills-index":
        from . import skills
        return {"ok": True, "result": f"{len(skills.build_index())} skills"}
    if act == "registry":
        from . import learn
        return {"ok": True, "result": f"{len(learn.registry())} agents"}
    return {"ok": False, "error": f"action inconnue {act}"}

_running = set()

def _exec(r, dry):
    try:
        if r.get("kind") == "internal":
            res = internal(r); res.update(ts=common.iso(), routine=r["id"])
            common.append_jsonl(common.state("runs.jsonl"), res)
        else:
            res = runner.run_routine(r, dry=dry)
            txt = (res.get("result") or "").strip()
            if res.get("ok") and txt and txt.upper() != "RIEN" and not dry:
                common.append_jsonl(common.state("notifications.jsonl"), {"ts": common.iso(), "routine": r["id"], "text": txt[:1500]})
    finally:
        _running.discard(r["id"])

MODE = {"v": "once"}

def ensure_remote(dry=False):
    """ClaudyBot Remote supervision: (re)start `remote/server/server.py` when enabled and its heartbeat is stale.
    Only ever starts OUR server (hidden pythonw, user-level); never kills anything."""
    rc = common.config().get("remote", {})
    if not rc.get("enabled") or not common.p("remote", "server", "server.py").exists():
        return None
    hb = common.load_json(common.state("remote.json"), {}) or {}
    try:
        age = (common.now() - datetime.datetime.fromisoformat(hb["heartbeat"])).total_seconds()
    except Exception:
        age = 1e9
    if age < 120:
        return "ok"
    if dry:
        return "would-start"
    import subprocess, sys, shutil
    py = sys.executable
    if os.name == "nt":
        pw = pathlib.Path(py).with_name("pythonw.exe")
        py = str(pw) if pw.exists() else py
    subprocess.Popen([py, str(common.p("remote", "server", "server.py"))], cwd=str(common.root()),
                     stdout=subprocess.DEVNULL, stderr=open(common.state("remote-stderr.log"), "a"), stdin=subprocess.DEVNULL,
                     creationflags=(getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)) if os.name == "nt" else 0,
                     start_new_session=os.name != "nt")
    common.append_jsonl(common.state("changes.jsonl"), {"ts": common.iso(), "action": "remote-start", "target": "remote.server"})
    return "started"

def tick(dry=False):
    cfg = common.config()
    role, host = cfg.get("machine_role", "main"), common.hostname()
    now = common.now().replace(second=0, microsecond=0)
    last_f = common.state("routine-last.json")
    last = common.load_json(last_f, {}) or {}
    started = []
    max_par = int(cfg.get("max_parallel_runs", 1))
    for r in routines.load_all():
        if not r.get("enabled") or not routines.runs_here(r, role, host) or r["id"] in _running:
            continue
        lr = last.get(r["id"])
        lr_dt = datetime.datetime.fromisoformat(lr) if lr else None
        if lr_dt and lr_dt.replace(second=0, microsecond=0) == now:
            continue
        if not routines.due(r, now, lr_dt):
            continue
        if r.get("kind") != "internal" and len([x for x in _running]) >= max_par:
            continue
        last[r["id"]] = common.iso(); _running.add(r["id"]); started.append(r["id"])
        threading.Thread(target=_exec, args=(r, dry), daemon=True).start()
    common.save_json(last_f, last)
    if cfg.get("discord", {}).get("enabled"):
        try:
            from . import discord_bridge
            discord_bridge.poll(dry=dry)
        except Exception as e:
            common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "discord", "error": str(e)[:300]})
    try:
        ensure_remote(dry)
    except Exception as e:
        common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "remote-supervise", "error": str(e)[:300]})
    budget.refresh()
    heartbeat({"running": sorted(_running), "last_started": started, "mode": MODE["v"]})
    try:
        dashboard.write()
    except Exception as e:
        common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "dashboard", "error": str(e)[:300]})
    return started

class _H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass
    def do_GET(self):
        if self.path.startswith("/health"):
            body = json.dumps(common.load_json(common.state("daemon.json"), {}), ensure_ascii=False).encode()
            ctype = "application/json"
        else:
            f = common.state("dashboard.html")
            body = f.read_bytes() if f.exists() else b"no dashboard yet"
            ctype = "text/html; charset=utf-8"
        self.send_response(200); self.send_header("Content-Type", ctype); self.end_headers(); self.wfile.write(body)

def serve():
    cfg = common.config().get("http", {})
    for host in cfg.get("bind", ["127.0.0.1"]):
        try:
            srv = socketserver.ThreadingTCPServer((host, int(cfg.get("port", 8790))), _H)
            srv.daemon_threads = True
            threading.Thread(target=srv.serve_forever, daemon=True).start()
        except OSError as e:
            common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": f"http {host}", "error": str(e)})

def main(argv):
    dry = "--dry" in argv
    if "--once" in argv:
        print(json.dumps({"started": tick(dry)}, ensure_ascii=False)); return 0
    if not _lock_ok():
        print("déjà en cours"); return 0
    MODE["v"] = "daemon"
    if "--no-http" not in argv:
        serve()
    while True:
        try:
            tick(dry)
        except Exception as e:
            common.append_jsonl(common.state("errors.jsonl"), {"ts": common.iso(), "where": "tick", "error": str(e)[:500]})
        time.sleep(TICK - (time.time() % TICK) + 1)

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
