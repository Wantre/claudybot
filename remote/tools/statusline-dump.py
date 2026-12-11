#!/usr/bin/env python3
"""Statusline Claude Code -> limites exactes pour ClaudyBot Remote.
Claude Code envoie un JSON sur stdin à sa statusline (quand son abonnement expose ses limites : `rate_limits`).
Ce script en garde uniquement les limites dans <racine>/state/statusline.json (écriture atomique, aucun secret) et affiche une ligne courte.
Réglage (~/.claude/settings.json) :  "statusLine": {"type": "command", "command": "python /chemin/vers/remote/tools/statusline-dump.py"}
Rien n'est modifié automatiquement : c'est à vous d'ajouter cette ligne."""
import json, os, sys, time, pathlib, tempfile

root = pathlib.Path(os.environ.get("CLAUDYBOT_ROOT") or os.environ.get("CLAUDEBOT_ROOT") or pathlib.Path(__file__).resolve().parents[2])
try:
    d = json.load(sys.stdin.buffer)
except Exception:
    d = {}
rl = d.get("rate_limits") or d.get("rateLimits")
if isinstance(rl, dict):
    out = root / "state" / "statusline.json"
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=out.parent, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"rate_limits": rl, "ts": time.time()}, f)
        os.replace(tmp, out)
    except OSError:
        pass
five = (rl or {}).get("five_hour") or {}
sys.stdout.reconfigure(encoding="utf-8")
m = (d.get("model") or {}).get("display_name") if isinstance(d.get("model"), dict) else ""
print(f"{m or 'Claude'}" + (f" · 5 h {five.get('used_percentage')} %" if five.get("used_percentage") is not None else ""))
