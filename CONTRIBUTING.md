# Contribuer · Contributing

Merci de votre intérêt ! · Thanks for your interest!

## Avant de commencer
- Ouvrez un ticket (bug ou idée) avant un gros changement.
- Une faille de sécurité : **pas de ticket public**, voir [SECURITY.md](SECURITY.md).
- Les messages de commit suivent [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `chore:`…).

## Environnement
- Python 3.10+ (serveur, bibliothèque standard seulement : n’ajoutez pas de dépendance sans en discuter).
- Node 18+ (facultatif : notifications Web Push, vérification de syntaxe de la PWA).
- JDK 17 + Android build-tools 34 pour l’APK (voir `android/build-win.py`).

## Lancer et vérifier
```bash
python3 -m compileall -q core remote          # syntaxe Python
for f in $(find remote/app -name '*.js'); do node --check --input-type=module < "$f"; done
CLAUDYBOT_ROOT=$PWD python3 -m remote.server.server   # serveur sur 127.0.0.1:8791 (port réglable : remote.port)
```
Ouvrez `http://127.0.0.1:8791/?mock` pour l’interface en mode démo (sans PC ni Claude Code).

## Règles du projet
- **Défensif d’abord** : n’affaiblissez aucun des six garde-fous de [SECURITY.md](SECURITY.md). Un changement qui touche l’authentification, les permissions ou la liaison réseau doit expliquer pourquoi il reste sûr.
- **Aucun secret, aucune donnée personnelle** dans le code, les tests, les captures ou les exemples : utilisez `100.64.0.x`, `you@example.com`, `PC-Bureau`. Lancez `gitleaks detect` avant de pousser.
- Pas de script, de style ni de ressource en ligne dans la PWA (la CSP les bloque) ; pas de dépendance JavaScript.
- Les captures du README se prennent en **mode démo** (`?mock`).
- Mettez à jour `CHANGELOG.md` (section *Non publié*) et la documentation concernée.

## Pull request
1. Une branche par sujet, partie de `main`.
2. Décrivez le problème, la solution et comment vous l’avez testée (modèle de PR fourni).
3. Les vérifications automatiques (syntaxe, gitleaks) doivent passer.

## English summary
Open an issue first for big changes; security reports go through private reporting (see SECURITY.md). Python stdlib only, no JS dependencies, no inline scripts/styles (strict CSP), never weaken the six guarantees, no secrets or personal data anywhere (use `100.64.0.x`, `you@example.com`), take README screenshots in demo mode (`?mock`), use Conventional Commits and update the changelog.
