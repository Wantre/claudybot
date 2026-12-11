# Sécurité · Security

*Français d’abord, English below.*

## Signaler une faille
**N’ouvrez pas de ticket public.** Utilisez « Report a vulnerability » dans l’onglet *Security* du dépôt (signalement privé GitHub). Indiquez la version (`GET /api/hello`), les étapes pour reproduire et l’impact. Réponse visée sous 7 jours. Seule la dernière version publiée reçoit des correctifs.

## Modèle de menace
ClaudyBot donne à un appareil le pouvoir de lancer Claude Code (donc des commandes et des modifications de fichiers) sur un PC. Il est conçu pour **un seul propriétaire** et **un réseau privé Tailscale** :

- protégé : un tiers sur le même Wi-Fi ou sur Internet, un autre membre du tailnet non autorisé, une page web malveillante ouverte dans le navigateur du téléphone ou du PC ;
- non protégé : un appareil du propriétaire déjà compromis, un compte Tailscale compromis **et** le PIN connu, un administrateur du PC.

## Les six garde-fous

| # | Garde-fou | Où |
| --- | --- | --- |
| 1 | **Écoute limitée.** Le serveur écoute `127.0.0.1` et l’IP Tailscale uniquement, jamais `0.0.0.0` (une autre adresse est ignorée au démarrage). `tailscale funnel` n’est jamais utilisé. | `remote/server/server.py` (liaison), `scripts/install.ps1 -Serve` |
| 2 | **Pas de contournement des permissions.** Ni `--dangerously-skip-permissions`, ni mode `bypassPermissions`. Par défaut, chaque action sensible vous est demandée. Vous pouvez choisir depuis l’application une règle « Toujours », « Tout autoriser sans demander » ou un agent « autonome » ; la **liste rouge** (arrêt et redémarrage du PC, formatage, droits administrateur, `git push`, création et fusion de pull requests, programmes et dossiers protégés) reste demandée à chaque fois, et chaque accord automatique est journalisé. Les exécutions sans surveillance utilisent `dontAsk` (tout ce qui demanderait un accord est refusé). | `remote/server/permrules.py`, `remote/server/codespace.py` (`RED`), `core/runner.py` |
| 3 | **Délai = refus.** Une demande de permission sans réponse est refusée au bout de 10 minutes. | `remote/server/runs.py` (`perm_request`) |
| 4 | **PIN limité.** Le PIN est créé par vous, jamais par défaut ; seule son empreinte (PBKDF2 dans le coffre du système, ou scrypt dans un fichier à droits restreints) est gardée. 5 essais par identité et par adresse, puis blocage de 15 minutes (`429`). | `remote/server/auth.py` |
| 5 | **Origine vérifiée, CORS fermé.** Les flux SSE et toutes les requêtes qui modifient l’état refusent un en-tête `Origin` qui n’est pas le serveur lui-même. Aucun en-tête CORS n’est émis sauf pour une origine listée dans `remote.cors_origins` (vide par défaut). | `remote/server/server.py` (`origin_ok`, `cors`) |
| 6 | **Secrets jamais renvoyés.** Les secrets (empreinte du PIN, jeton de proxy, clé VAPID privée) vivent dans le coffre du système ; l’API ne renvoie que la clé VAPID **publique**. Les fichiers `.env`, clés et identifiants ne sont jamais servis. | `core/vault.py`, `remote/server/server.py` |

### Contrôle du bureau (2.23)
Désactivé tant que vous n'avez pas prêté de fenêtre. Le prêt exige le PIN, dure 60 minutes au plus et ne survit pas au redémarrage. Seules les fenêtres choisies sont capturées et touchées ; navigateurs, terminaux, éditeurs, Explorateur, réglages Windows, gestionnaires de mots de passe, jeux en plein écran, programmes élevés, Claude et ClaudyBot sont refusés. « Tout autoriser » et les agents autonomes ne s'y appliquent pas. En mode « sans question », Claude peut tout faire de ce que permet le programme prêté : prêtez seulement ce que vous accepteriez de lui confier. Code : `remote/server/desktop.py`.

*Desktop control: off until you lend a window; needs the PIN, 60 minutes at most. Only the chosen windows are captured and touched; browsers, terminals, editors, password managers, full-screen games, elevated programs, Claude and ClaudyBot are refused. “Allow everything” never applies. In “no question” mode Claude can do whatever the lent program allows.*

### Artefacts et logiciel Windows (2.24)
- Un artefact est une page qui exécute du code : elle tourne dans un cadre isolé (`sandbox`), sans cookie ni accès à l'application ou à l'API, et ne charge que ses fichiers et des CDN connus. Son adresse est signée et expire.
- Sans Tailscale configuré, seul le PC lui-même est accepté (hôte `127.0.0.1`, aucun en-tête de proxy), et le PIN reste obligatoire.
- `ClaudyBot-Setup.exe` demande le niveau de l'utilisateur seulement (aucun droit d'administrateur). Il n'est pas signé : vérifiez son empreinte SHA-256, publiée avec chaque version.

### Autres couches
- **Identité** : l’en-tête `Tailscale-User-Login` n’est cru que s’il vient de `tailscale serve` en local ; une connexion venant du tailnet est vérifiée par `tailscale whois`. Seules les identités de `remote.allowed_logins` passent ; refus par défaut.
- **Navigateur local** : sur `127.0.0.1`, sans en-tête Tailscale, sans en-tête de proxy et avec un `Host` local (anti DNS rebinding), l’identité est celle du propriétaire ; le PIN reste exigé. Désactivable : `remote.allow_local: false`.
- **Anti-CSRF** : en-tête `X-CBR` obligatoire sur les requêtes qui modifient l’état. Cookie de session `HttpOnly`, `SameSite=Strict`.
- **Contenu** : `Content-Security-Policy` stricte (`default-src 'self'`, sans script ni style en ligne), `frame-ancestors 'none'`.
- **Audit** : `state/remote-audit.jsonl` (connexions, créations de PIN, permissions, refus). Les secrets sont masqués dans les journaux.
- **Projets en lecture seule** : listez des dossiers dans `never_modify` (config) ; tout tour y est refusé.

## Bonnes pratiques
- Ne publiez jamais ce serveur sur Internet (pas de `funnel`, pas de redirection de port, pas de tunnel).
- Gardez la clé de signature de l’APK **hors du dépôt**, et ne commitez jamais `config/claudybot.local.json` ni `state/`.
- Avant de pousser, analysez avec [gitleaks](https://github.com/gitleaks/gitleaks) (`.gitleaks.toml`).

---

## Reporting a vulnerability
**Do not open a public issue.** Use "Report a vulnerability" under the repository's *Security* tab (GitHub private reporting). Include the version (`GET /api/hello`), reproduction steps and impact. Target response: 7 days. Only the latest release gets fixes.

## Threat model
ClaudyBot lets a device run Claude Code (hence commands and file edits) on a PC. It is built for **one owner** and **one private Tailscale network**. Protected: other people on the same Wi-Fi or the Internet, unauthorised tailnet members, a malicious web page in the phone or PC browser. Not protected: an already-compromised owner device, a compromised Tailscale account **and** a known PIN, a PC administrator.

## The six guarantees
1. **Restricted listening**: only `127.0.0.1` and the Tailscale IP, never `0.0.0.0`; `tailscale funnel` is never used.
2. **No permission bypass**: no `--dangerously-skip-permissions`, no `bypassPermissions`. By default every sensitive action is asked. From the app you may choose an “Always” rule, “Allow everything” or an autonomous agent; a **red list** (shutdown and reboot, formatting, administrator rights, `git push`, creating or merging pull requests, protected programs and folders) is still asked every time, and each automatic approval is logged. Unattended runs use `dontAsk`.
3. **Timeout means refusal**: an unanswered permission request is denied after 10 minutes.
4. **Limited PIN**: created by you (no default), stored only as a hash (PBKDF2 in the OS vault or scrypt in a restricted file); 5 attempts per identity and address, then a 15-minute lockout.
5. **Origin checks, closed CORS**: SSE streams and every state-changing request reject a foreign `Origin`; no CORS header unless the origin is in `remote.cors_origins` (empty by default).
6. **Secrets never returned**: secrets stay in the OS vault; the API only returns the **public** VAPID key; `.env`, keys and credential files are never served.

Additional layers: Tailscale identity allow-list with `whois` verification, local-browser mode with DNS-rebinding protection (PIN still required, `remote.allow_local: false` to disable), `X-CBR` anti-CSRF header, `HttpOnly` `SameSite=Strict` session cookie, strict CSP, audit log, read-only projects via `never_modify`.
