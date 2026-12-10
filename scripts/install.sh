#!/usr/bin/env bash
# ClaudyBot — installation Linux / macOS (utilisateur, sans sudo). Volontairement minimale.
#   ./scripts/install.sh --name MonPC [--port 8791] [--peer Nom=http://100.x.y.z:8791] [--trust nœud] [--systemd] [--no-start]
# Copie core/ remote/ config/ dans ~/.local/share/claudybot (CLAUDYBOT_HOME pour changer), écrit config/claudybot.local.json
# sans écraser l'existant, puis démarre le serveur (127.0.0.1 + IP Tailscale, jamais 0.0.0.0).
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
NAME="$(hostname -s 2>/dev/null || echo pc)"; PORT=8791; HOME_DIR="${CLAUDYBOT_HOME:-$HOME/.local/share/claudybot}"
PEERS=(); TRUST=(); SYSTEMD=0; START=1
while [ $# -gt 0 ]; do case "$1" in
  --name) NAME="$2"; shift 2;; --port) PORT="$2"; shift 2;; --prefix) HOME_DIR="$2"; shift 2;;
  --peer) PEERS+=("$2"); shift 2;; --trust) TRUST+=("$2"); shift 2;;
  --systemd) SYSTEMD=1; shift;; --no-start) START=0; shift;;
  -h|--help) sed -n 2,5p "$0"; exit 0;; *) echo "option inconnue : $1" >&2; exit 2;; esac; done
command -v python3 >/dev/null || { echo "python3 introuvable" >&2; exit 1; }
python3 - <<'PY' || { echo "Python 3.10+ requis" >&2; exit 1; }
import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)
PY
mkdir -p "$HOME_DIR/config" "$HOME_DIR/state"
for d in core remote; do rm -rf "$HOME_DIR/$d"; cp -R "$SRC/$d" "$HOME_DIR/$d"; done
find "$HOME_DIR" -name __pycache__ -type d -prune -exec rm -rf {} + 2>/dev/null || true
[ -f "$HOME_DIR/config/claudybot.config.json" ] || cp "$SRC/config/claudybot.config.json" "$HOME_DIR/config/"
export CB_NAME="$NAME" CB_PORT="$PORT" CB_LF="$HOME_DIR/config/claudybot.local.json" CB_PEERS="$(printf '%s\n' "${PEERS[@]:-}")" CB_TRUST="$(printf '%s\n' "${TRUST[@]:-}")"
python3 - <<'PY'
import json, os, subprocess
lf = os.environ["CB_LF"]
try: local = json.load(open(lf, encoding="utf-8"))
except Exception: local = {}
rc = local.setdefault("remote", {})
rc.update({"enabled": True, "port": int(os.environ["CB_PORT"]), "name": os.environ["CB_NAME"]})
try:   # identité Tailscale du propriétaire (si Tailscale est installé et connecté)
    st = json.loads(subprocess.run(["tailscale", "status", "--json"], capture_output=True, text=True, timeout=8).stdout)
    me = st["User"][str(st["Self"]["UserID"])]["LoginName"]
    if not rc.get("allowed_logins"): rc["allowed_logins"] = [me]
except Exception: print("Tailscale introuvable ou déconnecté : renseignez remote.allowed_logins à la main.")
peers = [p for p in os.environ.get("CB_PEERS", "").split("\n") if p]
if peers:
    rc["peers"] = []
    for p in peers:
        n, _, u = p.partition("="); urls = u.split("|"); rc["peers"].append({"name": n, "url": urls[0], "urls": urls})
trust = [t for t in os.environ.get("CB_TRUST", "").split("\n") if t]
if trust: rc["peer_nodes"] = trust
os.makedirs(os.path.dirname(lf), exist_ok=True); json.dump(local, open(lf, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("config :", lf)
PY
if [ "$SYSTEMD" = 1 ]; then
  U="$HOME/.config/systemd/user"; mkdir -p "$U"
  cat > "$U/claudybot.service" <<UNIT
[Unit]
Description=ClaudyBot (serveur distant Claude Code)
After=network-online.target

[Service]
Environment=CLAUDYBOT_ROOT=$HOME_DIR
WorkingDirectory=$HOME_DIR
ExecStart=$(command -v python3) -m remote.server.server
Restart=on-failure

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload && systemctl --user enable --now claudybot.service && echo "service utilisateur démarré (retour : systemctl --user disable --now claudybot)"
elif [ "$START" = 1 ]; then
  ( cd "$HOME_DIR" && CLAUDYBOT_ROOT="$HOME_DIR" nohup python3 -m remote.server.server >"$HOME_DIR/state/server.out" 2>&1 </dev/null & )
  sleep 2; echo "serveur lancé (journal : $HOME_DIR/state/server.out)"
fi
echo "Étape suivante, vous-même : créer votre PIN dans l'application (ou : cd $HOME_DIR && python3 -m remote.server.setup pin)"
echo "Publier dans le tailnet : tailscale serve --bg --tcp=8792 --proxy-protocol=1 tcp://127.0.0.1:$PORT   (jamais funnel)"
