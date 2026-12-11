# ClaudyBot Remote — guide

Vos conversations Claude Code depuis le téléphone (et un autre PC), par votre réseau privé Tailscale.

## Ce que fait Tailscale
Tailscale crée un réseau privé chiffré (WireGuard) entre **vos** appareils. Chaque appareil reçoit une adresse `100.x.y.z` et un nom `pc.<tailnet>.ts.net`, joignables uniquement depuis vos appareils connectés à votre compte.

`tailscale serve` publie le serveur local **dans le tailnet seulement** et ajoute l’identité vérifiée de l’appelant. **Jamais `tailscale funnel`** : il publierait le service sur Internet.

## Installation (une fois par PC, sans admin)

### Avec le logiciel Windows (le plus simple)
1. Installez [Python](https://www.python.org/downloads/windows/) (cochez « Add python.exe to PATH ») et [Claude Code](https://code.claude.com/docs/en/setup), puis connectez-vous une fois dans Claude Code.
2. Pour le téléphone, installez [Tailscale](https://tailscale.com/download/windows) et connectez-le.
3. Téléchargez [`ClaudyBot-Setup.exe`](https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot-Setup.exe) et ouvrez-le. Il indique ce qui manque, puis **Installer**.
4. Le programme n’est pas encore signé : si Windows affiche « Windows a protégé votre ordinateur », choisissez **Informations complémentaires**, puis **Exécuter quand même**. Vous pouvez d’abord comparer son empreinte SHA-256 à celle de la page des versions.

Sans Tailscale, tout fonctionne sur le PC lui-même ; installez-le plus tard puis relancez le logiciel avec `--assistant` pour activer l’accès du téléphone. Désinstaller : Paramètres Windows › Applications › ClaudyBot (vos données restent).

### En ligne de commande

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Name MonPC -Serve
```

| Option | Effet |
| --- | --- |
| `-Name` | nom affiché du PC |
| `-Serve` | `tailscale serve --tcp=8792 --proxy-protocol=1` vers le serveur local (retour : `tailscale serve --tcp=8792 off`) |
| `-BindTailscale` | écoute aussi l’IP Tailscale (port 8791) |
| `-Peers "Nom=http://100.x.y.z:8791"` | autres PC à interroger |
| `-TrustNodes nom-du-noeud` | reconnaît un PC pair par son nœud Tailscale |
| `-Port`, `-ServePort`, `-Root` | ports et dossier d’installation |
| `-NoAutostart`, `-NoStart`, `-Uninstall` | pas de démarrage auto, pas de démarrage, désinstallation |

Journal : `<dossier>\state\remote-install.log` ; manifeste de retour arrière : `state\remote-install.json`. L’installeur n’installe rien d’autre ; Claude Code est pris dans le `PATH`, sinon celui de Claude Desktop.

Linux et macOS : `./scripts/install.sh --name MonPC [--systemd] [--peer Nom=http://100.x.y.z:8791]`.

### Créer votre PIN
À la première ouverture de l’application (écran « Créez votre PIN »), ou en local :

```powershell
cd $env:LOCALAPPDATA\ClaudyBotRemote
python -m remote.server.setup pin     # PIN masqué
python -m remote.server.setup check   # état, sans afficher de valeur
```

## L’accès à distance, pas à pas
1. **Même compte Tailscale** sur le PC et le téléphone : dans l’application Tailscale des deux, la liste montre les deux appareils.
2. **Le PC publie ClaudyBot dans ce réseau** : case « Accès depuis mon téléphone » du logiciel, ou `-Serve` en ligne de commande. Vérification sur le PC : `tailscale serve status` montre le port 8792.
3. **Le téléphone s’y connecte** : l’application trouve le PC ; sinon, saisissez `http://<adresse 100.x.y.z du PC>:8792`.
4. **Le PC doit rester allumé et éveillé** (menu d’une conversation › « Garder éveillé », ou les réglages d’alimentation de Windows).

Hors de chez vous, rien à changer : Tailscale relie les appareils par Internet de façon chiffrée, sans ouvrir de port sur votre box.

## Sur le téléphone
1. Installez Tailscale, connectez-le au **même compte** et laissez-le actif.
2. Installez l’APK ClaudyBot (ou ouvrez l’adresse du PC dans Chrome, menu ⋮ → « Ajouter à l’écran d’accueil »).
3. L’application détecte Tailscale, essaie les adresses connues (IP d’abord, puis noms), puis liste vos PC. Entrez votre PIN.

## Sur l’ordinateur
Le logiciel ClaudyBot ouvre l’application dans sa fenêtre et relance le serveur s’il est arrêté. Sans lui, ouvrez `http://127.0.0.1:8791`, puis Chrome ou Edge → « Installer l’application ». Le PIN est demandé comme sur le téléphone.

## Modèles et limites
- **Modèle** : Auto, famille (alias) ou version exacte (`claude-opus-5-5`…). `GET /api/models`.
- **Limites** (`GET /api/limits`) : celles de votre compte quand Claude Code les fournit (comme `/usage`) ; sinon calculées sur vos journaux et marquées « estimé ».

## Configuration (`config/claudybot.local.json`)
```json
{ "remote": { "name": "MonPC", "allowed_logins": ["you@example.com"], "peers": [],
              "project_roots": [], "never_modify": [], "allow_local": true } }
```
Clés utiles : `port`, `bind_tailscale`, `allowed_logins`, `peers` / `peer_nodes`, `project_roots`, `session_ttl_h`, `max_pin_failures`, `cors_origins`, `allow_local`, `proxy_protocol`.

## Dépannage
| Symptôme | Cause / solution |
| --- | --- |
| « accès refusé — identité absente » | Vous passez par une adresse qui ne passe ni par `tailscale serve` ni par `127.0.0.1` : utilisez l’IP du `serve` (port 8792) ou le nom `.ts.net`. |
| « identité non autorisée » | Le téléphone est sur un autre compte Tailscale : complétez `remote.allowed_logins`. |
| Page introuvable sur le téléphone | Tailscale déconnecté sur le téléphone, ou PC éteint ou en veille. |
| `tailscale serve` attend sans fin | Serve n’est pas activé pour le tailnet (console d’administration Tailscale). |
| « trop d’essais » | Attendez 15 minutes (5 essais maximum). |
| Coffre « indisponible dans cette session » | Commande lancée par ssh sans session Windows ouverte : relancez-la depuis la session du PC. |
| Rien ne démarre | Voir `state\remote-install.log` et `state\errors.jsonl`, relancez l’installeur. |

Sécurité : [`SECURITY.md`](../SECURITY.md) · API : [`API.md`](API.md).
