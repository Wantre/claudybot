"""Headless execution of a prompt/routine with Claude Code (`claude -p`) or, optionally, the Agent SDK.
Model/effort come from the routine or from core.router when model == 'auto'.
Unattended runs use --permission-mode dontAsk: anything that would need Monsieur's OK is denied, never silently done.
"""
import pathlib, json, os, shutil, subprocess, time, re
from . import common, router, budget, redact

def _bundled_claude():
    """Claude Code shipped inside Claude Desktop (Windows), Store or classic install.
    Used when no `claude` is on PATH, so nothing has to be installed. Newest version wins."""
    import os, glob
    def ver(p):
        v = pathlib.Path(p).parents[1].name
        return tuple(int(x) if x.isdigit() else 0 for x in v.split("."))
    c = []
    if os.environ.get("LOCALAPPDATA"):   # Microsoft Store install of Claude Desktop
        c += glob.glob(os.path.join(os.environ["LOCALAPPDATA"], "Claude-Data", "*", "claude-code", "*", "*", "claude.exe"))
        c += glob.glob(os.path.join(os.environ["LOCALAPPDATA"], "Packages", "Claude_*", "LocalCache", "Roaming", "Claude", "claude-code", "*", "*", "claude.exe"))
    if os.environ.get("APPDATA"):        # classic installer of Claude Desktop
        c += glob.glob(os.path.join(os.environ["APPDATA"], "Claude", "claude-code", "*", "*", "claude.exe"))
    return max(c, key=ver) if c else None

def _native_claude():
    """Installeur officiel de Claude Code : parfois pas encore sur le PATH de la session."""
    p = pathlib.Path.home() / ".local" / "bin" / "claude.exe"
    return str(p) if p.is_file() else None

def claude_bin():
    return (common.config().get("claude_bin") or shutil.which("claude") or shutil.which("claude.cmd")
            or _native_claude() or _bundled_claude() or "claude")

def claude_argv():
    """Commande à lancer, sans passer par cmd.exe : un lanceur .cmd ou .bat (installation npm) coupe les arguments à la
    première ligne et interprète « & » ou « | » qu'ils contiennent. On appelle directement ce qu'il lance."""
    exe = claude_bin()
    if os.name != "nt" or not exe.lower().endswith((".cmd", ".bat")):
        return [exe]
    shim = pathlib.Path(exe)
    for line in reversed(shim.read_text(encoding="utf-8", errors="replace").splitlines()):
        if "%*" not in line:
            continue
        argv = []
        for token in re.findall(r'"([^"]+)"', line):
            if token.lower() == "%_prog%":
                local = shim.parent / "node.exe"
                argv.append(str(local) if local.is_file() else shutil.which("node") or "")
                continue
            path = pathlib.Path(re.sub(r"(?i)%~?dp0%?\\?", lambda _: str(shim.parent) + os.sep, token))
            if path.is_file():
                argv.append(str(path))
        if argv and all(argv) and not argv[0].lower().endswith((".js", ".cmd", ".bat")):
            return argv
    raise RuntimeError(f"lanceur {shim.name} non reconnu : installez Claude Code avec son installeur officiel, ou indiquez claude.exe dans claude_bin")

def build_cmd(prompt, model, effort, agent=None, max_turns=25, max_budget=None, extra_system=None):
    cmd = [*claude_argv(), "-p", prompt, "--output-format", "json", "--model", model,
           "--permission-mode", "dontAsk", "--max-turns", str(max_turns)]
    if effort and model != "haiku":
        cmd += ["--effort", effort]
    if agent:
        cmd += ["--agent", agent]
    if max_budget:
        cmd += ["--max-budget-usd", str(max_budget)]
    if extra_system:
        cmd += ["--append-system-prompt", extra_system]
    return cmd

def full_result(data):
    """Réponse complète : quand un travail d'arrière-plan a relancé Claude, les réponses d'avant sont dans `earlier_results` (Claude Code 2.1.353)."""
    last, old = str(data.get("result") or ""), data.get("earlier_results")
    parts = [x if isinstance(x, str) else str((x or {}).get("result") or "") if isinstance(x, dict) else "" for x in (old if isinstance(old, list) else [])]
    parts = [x.strip() for x in parts if x.strip() and x.strip() not in ("RIEN", last.strip())]
    if last.strip() in ("", "RIEN") and parts:
        return "\n\n".join(parts)
    return "\n\n".join([*parts, last]) if parts else last

def run_prompt(prompt, label, model="auto", effort=None, agent=None, max_turns=25, max_budget=None,
               timeout=1200, dry=False, essential=False, extra_system=None):
    if model in (None, "auto"):
        r = router.route(prompt)
        model, effort = r["model"], effort or r["effort"]
    effort = effort or "medium"
    if not budget.allowed(essential):
        return {"ok": False, "skipped": "budget", "label": label}
    cfg = common.config()
    max_budget = max_budget or cfg.get("budget", {}).get("per_run_usd", 1.0)
    sysmsg = ("Exécution autonome ClaudyBot (routine « %s »). Aucun envoi à un tiers, aucun achat, aucune suppression hors "
              "ClaudyBot sans OK de Monsieur : prépare un brouillon dans state/drafts/ et signale-le. Si rien de nouveau, réponds exactement RIEN." % label)
    if extra_system:
        sysmsg += "\n" + extra_system
    cmd = build_cmd(prompt, model, effort, agent, max_turns, max_budget, sysmsg)
    rec = {"ts": common.iso(), "routine": label, "model": model, "effort": effort, "agent": agent}
    if dry:
        rec.update(ok=True, dry=True, cmd=[c if c != prompt else "<prompt>" for c in cmd])
        return rec
    env = dict(os.environ, CLAUDYBOT_HEADLESS="1", CLAUDYBOT_ROOT=str(common.root()), ENABLE_TOOL_SEARCH="true")
    t0 = time.time()
    try:
        cp = subprocess.run(cmd, cwd=str(common.root()), capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=timeout, env=env,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        data = {}
        try:
            data = json.loads(cp.stdout.strip().splitlines()[-1]) if cp.stdout.strip() else {}
        except Exception:
            data = {"result": cp.stdout[-2000:]}
        result = redact.redact(full_result(data))
        usd = data.get("total_cost_usd", 0) or 0
        rec.update(ok=cp.returncode == 0 and not data.get("is_error"), usd=usd, secs=round(time.time() - t0),
                   result=result[:4000], error=redact.redact(cp.stderr[-500:]) if cp.returncode else "")
        budget.record(usd, label, {"model": model})
    except subprocess.TimeoutExpired:
        rec.update(ok=False, error="timeout")
    except FileNotFoundError:
        rec.update(ok=False, error="claude CLI introuvable")
    common.append_jsonl(common.state("runs.jsonl"), rec)
    return rec

def run_routine(r, dry=False):
    return run_prompt(r["prompt"], r["id"], r.get("model", "auto"), r.get("effort"), r.get("agent"),
                      r.get("max_turns", 25), r.get("max_budget_usd"), r.get("timeout_s", 1200), dry,
                      r.get("essential", False))

def run_sdk(prompt, model="sonnet", effort="medium"):
    """Optional Agent SDK path (pip install claude-agent-sdk). Not used by default."""
    import anyio
    from claude_agent_sdk import query, ClaudeAgentOptions
    opts = ClaudeAgentOptions(model=model, effort=effort, cwd=str(common.root()), permission_mode="dontAsk",
                              setting_sources=["project"], max_turns=25)
    async def _go():
        out = []
        async for m in query(prompt=prompt, options=opts):
            out.append(str(m))
        return out[-1] if out else ""
    return anyio.run(_go)
