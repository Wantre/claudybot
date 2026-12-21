<p align="center"><a href="https://wantre.github.io/claudybot/"><img src="docs/og.png" alt="ClaudyBot : Claude Code sur vos PC, dans votre poche" width="100%"></a></p>

<h1 align="center">ClaudyBot</h1>

<p align="center">Claude Code travaille sur vos PC. Vous décidez depuis votre téléphone.<br>
  <a href="https://wantre.github.io/claudybot/"><b>Voir le site</b></a> · <a href="https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot-Setup.exe"><b>Télécharger pour Windows</b></a> · <a href="https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot.apk"><b>Télécharger l’APK</b></a> · <a href="docs/REMOTE.md">Guide</a> · <a href="SECURITY.md">Sécurité</a> · <a href="CHANGELOG.md">Nouveautés</a> · <a href="README.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/Wantre/claudybot/releases/latest"><img alt="Version" src="https://img.shields.io/github/v/release/Wantre/claudybot?style=flat-square&labelColor=150d09&label=version&color=ee8a4e"></a>
  <img alt="Windows" src="https://img.shields.io/badge/Windows-10%C2%B7%2011-bda391?style=flat-square&labelColor=150d09">
  <img alt="Android" src="https://img.shields.io/badge/Android-8%2B-bda391?style=flat-square&labelColor=150d09">
  <img alt="Tailscale" src="https://img.shields.io/badge/r%C3%A9seau-Tailscale%20seul-f6eadf?style=flat-square&labelColor=150d09">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/licence-MIT-ee8a4e?style=flat-square&labelColor=150d09"></a>
</p>

---

**ClaudyBot** est un serveur léger et une application (téléphone et ordinateur) pour reprendre, depuis n’importe où, vos conversations [Claude Code](https://docs.claude.com/en/docs/claude-code) qui tournent sur **vos propres PC**. Les projets et les clés restent sur vos machines : le téléphone parle à vos PC par votre réseau privé [Tailscale](https://tailscale.com), jamais par Internet ouvert.

> Projet indépendant, non affilié à Anthropic. « Claude » et « Claude Code » sont des marques d’Anthropic. ClaudyBot pilote l’outil officiel `claude` déjà installé et connecté sur votre PC ; il ne contourne aucune limite. L’interface existe en français, anglais et espagnol. Les captures montrent des données d’exemple.

## Nouveau dans la 2.33

Dictez vos idées, laissez le téléphone écouter une réunion, suivez le travail de Claude en images, et mettez une page en ligne en deux touches.

<table><tr><td width="260" valign="top"><img src="docs/media/tel-idees.webp" alt="Dictée d’idées dans une conversation : Claude propose ce qui manque pendant que vous parlez." width="240"></td><td valign="top">
<ul>
<li><b>Les nouveaux modèles arrivent tout seuls</b> : Opus 5.6 et Sonnet 5.6 sont là, et les prochains s’ajouteront sans mise à jour de ClaudyBot : nom, prix et contexte viennent des notes de Claude Code.</li>
<li><b>Écrire ses idées, pas seulement les dire</b> : Dans la carte « Idées », un champ permet de taper ; Claude propose aussi ce que vous n’aviez pas prévu quand vous écrivez, micro coupé ou non.</li>
<li><b>Réunions</b> : Posez le téléphone sur la table : il écoute, puis Claude rend le résumé, les décisions, les actions, les questions ouvertes et des sources vérifiables. Tout se relit, se corrige et se retrouve.</li>
<li><b>Idées dictées</b> : Parlez en vrac dans la conversation. Claude sépare vos idées, les complète à part et les range par projet dans l’écran Notes.</li>
<li><b>Claude propose pendant que vous parlez</b> : Aux pauses, il glisse à voix haute ce que vous n’aviez pas prévu. Vous gardez ou vous ignorez.</li>
<li><b>Images dans le fil</b> : Ce que Claude regarde ou produit s’affiche directement dans la conversation, comme dans l’application Claude.</li>
<li><b>Liste des tâches toujours visible</b> : Au-dessus du champ de message : la tâche en cours, réduite ou dépliée, et le plan dans les artefacts.</li>
<li><b>Pages publiques</b> : Mettez un artefact en ligne gratuitement, sur GitHub Pages ou sans compte. Rien ne part sans votre accord, et une clé trouvée dans la page arrête tout.</li>
<li><b>Plus lisible sur téléphone</b> : Tableaux qui défilent sans mots coupés, barre du bas qui glisse vers d’autres sections.</li>
</ul>
</td></tr></table>

## Un seul écran pour tous vos PC

La même interface sur téléphone et sur ordinateur : le tour en cours, la reprise des conversations, vos agents et votre forfait.

<p align="center"><img src="docs/media/pc-accueil.webp" alt="Tableau d’accueil sur ordinateur." width="100%"></p>

## Ce que vous faites avec

<table>
<tr><td width="240" valign="top"><img src="docs/media/tel-conversation.webp" alt="Reprendre une conversation" width="220"></td><td valign="top">
<h3>Reprendre une conversation</h3><p>Les mêmes conversations que dans Claude Code, avec les réponses en direct.</p><ul><li>Réflexion, commandes et fichiers repliés sur une ligne.</li><li>Diff par tour : accepter, annuler, commenter une ligne.</li><li>Dupliquer, reprendre, mode plan, bouton Stop.</li><li>Images vues ou produites par Claude et liste des tâches, sans rien ouvrir.</li><li>Cartes, tableaux lisibles sur téléphone, aperçus HTML et SVG, fichiers à télécharger.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-appel.webp" alt="Appeler, montrer, laisser faire" width="220"></td><td valign="top">
<h3>Appeler, montrer, laisser faire</h3><p>Parlez à Claude pendant qu’il travaille, et montrez-lui ce que vous voyez.</p><ul><li>Écran partagé, captures annotées ou photo, dans ClaudyBot comme par-dessus vos applications.</li><li>Mode Notes à la voix : « mode notes », « fin des notes ».</li><li>PC ou téléphone prêté avec le PIN, pour un temps limité ; chaque geste demandé, sauf si vous choisissez le mode libre.</li><li>Raccrocher rend tout.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-reunion.webp" alt="Poser le téléphone pendant une réunion" width="220"></td><td valign="top">
<h3>Poser le téléphone pendant une réunion</h3><p>Il écoute, vous participez. Le compte rendu vous attend à la fin.</p><ul><li>Résumé, décisions, actions avec leur responsable et leur date, questions restées ouvertes.</li><li>Chaque ligne renvoie au passage où c’est dit ; les sources viennent d’une vraie recherche.</li><li>Un appui pose un repère, même depuis la notification, écran éteint.</li><li>Aucun son n’est gardé : seulement le texte, sur votre PC.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-idees.webp" alt="Dicter vos idées" width="220"></td><td valign="top">
<h3>Dicter vos idées</h3><p>Parlez en vrac, Claude range.</p><ul><li>Une note par idée, dans le bon projet, avec ce qu’il propose en plus bien séparé.</li><li>Propositions à voix haute pendant vos pauses, si vous le voulez.</li><li>Une note devient une tâche, ou un travail confié à Claude.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-editeur.webp" alt="Annoter une capture" width="220"></td><td valign="top">
<h3>Annoter une capture</h3><p>Entourez, fléchez, floutez avant d’envoyer.</p><ul><li>Bouton, menu « + » ou /capture.</li><li>Les fenêtres de mots de passe et de banque sont noircies par les applications Windows et Android.</li><li>La légende de vos annotations part avec l’image.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-permission.webp" alt="Autoriser, ou refuser" width="220"></td><td valign="top">
<h3>Autoriser, ou refuser</h3><p>Chaque action sensible demande votre accord, avec la commande exacte.</p><ul><li>Autoriser, refuser, « Toujours » pour une règle précise, ou « Tout autoriser » hors liste rouge.</li><li>Boutons dans la notification Android (Android 12 et plus).</li><li>Une politique par agent : toujours demander, lecture seule, autonome.</li><li>Déverrouillage de l’application par empreinte.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-coffre.webp" alt="Garder vos informations privées" width="220"></td><td valign="top">
<h3>Garder vos informations privées</h3><p>Un écran, tout le contenu, un « + » et des modèles.</p><ul><li>Carte bancaire avec adresse de facturation, identité, IBAN, identifiants, Wi-Fi, note.</li><li>Les noms que vous voulez ; copie champ par champ.</li><li>Relire un secret demande le PIN ou l’empreinte.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-plustard.webp" alt="Écrire maintenant, envoyer plus tard" width="220"></td><td valign="top">
<h3>Écrire maintenant, envoyer plus tard</h3><p>Le PC envoie à votre place, application fermée.</p><ul><li>Après la réponse en cours, au retour du quota ou à une heure choisie.</li><li>Chaque message en attente se modifie et se supprime.</li><li>Après un arrêt ou une erreur, il reste en pause.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-limites.webp" alt="Suivre vos limites" width="220"></td><td valign="top">
<h3>Suivre vos limites</h3><p>Session de 5 heures, semaine et Opus, comme la commande /usage.</p><ul><li>Version exacte du modèle, ou mode Auto qui descend d’un cran quand le quota baisse.</li><li>Dépenses par projet, par agent et par routine.</li><li>« Reprendre seul » quand la limite se réinitialise.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-comptes.webp" alt="Plusieurs comptes Claude" width="220"></td><td valign="top">
<h3>Plusieurs comptes Claude</h3><p>Un fil continue avec son contexte quand un compte atteint sa limite.</p><ul><li>Ordre de priorité, bascule automatique avec notification.</li><li>Connexion par lien, jeton ou clé, gardés dans le coffre de Windows.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-agents.webp" alt="Des agents à vous" width="220"></td><td valign="top">
<h3>Des agents à vous</h3><p>Chacun avec sa consigne, son avatar, son modèle, ses outils et sa mémoire.</p><ul><li>Studio d’agents, évaluations et retour à la version précédente.</li><li>Groupes de 2 à 6 agents et mentions @.</li><li>Navigateur dédié par agent, avec vue en direct : les mots de passe et les paiements restent pour vous.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-routines.webp" alt="Faire travailler le PC sans vous" width="220"></td><td valign="top">
<h3>Faire travailler le PC sans vous</h3><p>Des routines à l’heure ou sur événement.</p><ul><li>Missions autonomes : un objectif, une durée, et Claude enchaîne puis vérifie son travail.</li><li>Horaire, fichier modifié, webhook, fin d’un tour, PC en ligne, e-mail reçu.</li><li>Essai à blanc en lecture seule, historique, retour arrière.</li><li>Tâches en tableau, à confier à Claude.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-memoire.webp" alt="Une mémoire que vous tenez" width="220"></td><td valign="top">
<h3>Une mémoire que vous tenez</h3><p>Ce que Claude relit à chaque session, visible et modifiable.</p><ul><li>Profil, règles, préférences, projets.</li><li>Liste ou carte, recherche dans tout : conversations, fichiers, journaux.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-appareils.webp" alt="Contrôler vos machines" width="220"></td><td valign="top">
<h3>Contrôler vos machines</h3><p>Les PC ClaudyBot de votre réseau sont trouvés tout seuls.</p><ul><li>Vrai terminal sur chaque PC, fichiers, état git, tests et pull requests.</li><li>Depuis un PC, Claude peut agir sur l’autre.</li><li>Agents et mémoire synchronisés, sauvegardes chiffrées croisées.</li></ul></td></tr>
</table>

## Et aussi

| | |
| --- | --- |
| **Voix** | Dictée dans le champ de message · Appel mains libres pendant que Claude travaille · Modèles libres sur le PC, ou voix en ligne au choix · Une voix par agent |
| **Extensions** | Plugins des marketplaces, analysés avant installation · Connecteurs MCP et connecteurs du compte Claude · Skills : installer par lien, activer, modifier · Duel : deux modèles côte à côte |
| **Au quotidien** | Palette Ctrl K et six profils · « Pendant ton absence » au retour · Brouillons gardés, envoi hors ligne · Conversations éphémères |
| **Fichiers** | Lecture : texte, image, PDF, Word, Excel, PowerPoint · Passages touchés puis cités à Claude · Artefacts versionnés sur votre réseau · Pages mises en ligne gratuitement, avec votre accord, et retirables · Recherche par le sens avec Ollama, en option |
| **Entretien** | Mises à jour signées depuis GitHub, avec retour arrière · Santé de chaque PC, trace de chaque tour, journal d’audit · Veille des nouveautés de Claude Code |
| **Secrets** | Formulaires que l’IA ne voit jamais · Coffre de Windows · Secrets masqués dans les journaux et chez l’invité |

## Comment ça marche

Le serveur tourne sur votre PC et pilote l’outil claude déjà installé et connecté. Aucune clé API n’est nécessaire.

```
 Votre téléphone ──Tailscale──▶ PC 1 : ClaudyBot ──▶ claude (Claude Code)
                  └──Tailscale──▶ PC 2 : ClaudyBot ──▶ claude (Claude Code)
```

## Installer

Sur le PC : Python 3.10 ou plus et Claude Code connecté. Pour le téléphone : Tailscale sur le PC et sur le téléphone, avec le même compte.

### 1. Sur chaque PC, sous Windows

Téléchargez ClaudyBot-Setup.exe et ouvrez-le : il vérifie ce qu’il faut et installe, sans droits d’administrateur. Le programme n’est pas encore signé : Windows peut demander « Informations complémentaires », puis « Exécuter quand même ».

[**Télécharger pour Windows**](https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot-Setup.exe)

### 2. Ou en ligne de commande

PowerShell, sans redémarrage. -Serve publie le serveur dans votre seul réseau Tailscale. Retour arrière : install.ps1 -Uninstall.

```powershell
git clone https://github.com/Wantre/claudybot.git
cd claudybot
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Name MonPC -Serve
```

### 3. Ou sous Linux et macOS

Installation minimale : le terminal, le coffre et les sauvegardes chiffrées sont propres à Windows.

```bash
git clone https://github.com/Wantre/claudybot.git && cd claudybot
./scripts/install.sh --name MonPC
```

### 4. Sur le téléphone

Installez ClaudyBot.apk (empreinte SHA-256 publiée avec chaque version), ou ouvrez l’adresse du PC dans Chrome et ajoutez-la à l’écran d’accueil. Activez Tailscale, puis entrez votre PIN.

[**Télécharger l’APK**](https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot.apk)

## Configurer

`config/claudybot.local.json` (ignoré par git) surcharge `config/claudybot.config.json`. L’installeur y inscrit votre identité Tailscale (`remote.allowed_logins`) ; sans elle, ClaudyBot ne répond qu’au PC lui-même, avec le PIN.

Plusieurs PC : ajoutez `-Peers "AutrePC=http://100.x.y.z:8791"` (ou `--peer`), et `-TrustNodes autre-pc` pour que chaque PC reconnaisse l’autre par son nœud Tailscale.

Pour essayer l’interface sans aucun PC, ajoutez `?demo` à l’adresse.

## Mises à jour

Réglages › Mises à jour : ClaudyBot lit les versions publiées ici (canal stable ou bêta), vérifie leur signature, installe sur demande et garde de quoi revenir en arrière. Si une version ne démarre pas, l’ancienne est remise toute seule. Une version non signée par la clé de `remote/server/release_key.py` est ignorée : si vous publiez votre propre dépôt, mettez-y votre clé et `remote.update.repo` dans votre configuration.

## Sécurité

ClaudyBot exécute des commandes sur vos machines : il est construit pour rester fermé.

- **Aucun port ouvert sur Internet.** Le serveur écoute 127.0.0.1 et l’adresse Tailscale, jamais 0.0.0.0.
- **Identité et PIN.** Votre compte Tailscale, puis un PIN que vous créez : 5 essais, 15 minutes de blocage.
- **Pas de contournement.** Jamais --dangerously-skip-permissions. Par défaut tout est demandé ; sans réponse, c’est refusé.
- **Liste rouge.** Même si vous choisissez « Tout autoriser », le redémarrage, les droits d’administrateur, git push et les dossiers protégés restent demandés.
- **Requêtes vérifiées.** L’origine des requêtes qui modifient l’état est contrôlée, CORS reste fermé.
- **Secrets à part.** Ils restent dans le coffre du système et ne sont jamais renvoyés à l’application.
- **Mises à jour signées.** Une version qui n’est pas signée par la clé du dépôt est ignorée.

## Questions

<details><summary><b>Le coffre est-il vraiment à l’abri ?</b></summary><p>Il est chiffré par Windows pour votre session, n’est jamais envoyé à Claude et redemande le PIN ou l’empreinte. Un programme lancé sous votre compte Windows pourrait toutefois le déchiffrer : ce n’est pas un gestionnaire de mots de passe audité.</p></details>
<details><summary><b>Faut-il une clé API ?</b></summary><p>Non. ClaudyBot lance l’outil claude déjà connecté à votre abonnement sur le PC. Une clé reste possible si vous en préférez une.</p></details>
<details><summary><b>Où vont mes conversations ?</b></summary><p>Elles sont enregistrées sur vos PC, et Claude Code les envoie à Anthropic comme d’habitude. ClaudyBot n’ajoute aucun serveur au milieu. Les fonctions en option qui appellent un service extérieur (cartes et trajets, voix en ligne, connecteurs, e-mail) lui envoient ce dont elles ont besoin.</p></details>
<details><summary><b>Puis-je y accéder sans Tailscale ?</b></summary><p>Sur le PC lui-même, oui. Depuis un autre appareil, non, et c’est voulu : n’exposez jamais ce serveur à Internet.</p></details>
<details><summary><b>Où sont mes artefacts de claude.ai ?</b></summary><p>ClaudyBot reprend ceux que Claude a publiés depuis vos PC. Il ne peut pas lire la liste de votre compte claude.ai : pour les autres, ajoutez le fichier et son lien.</p></details>
<details><summary><b>Le copilote voit-il mon écran en permanence ?</b></summary><p>Seulement pendant un appel avec l’écran partagé : une capture part avec chaque phrase que vous dites. La barre le signale, un bouton l’arrête, et raccrocher coupe tout. Les fenêtres de mots de passe et de banque reconnues sont noircies.</p></details>
<details><summary><b>Claude peut-il agir sur mon téléphone sans moi ?</b></summary><p>Non. Le prêt s’ouvre pendant un appel, avec votre PIN, pour 30 minutes au plus, et finit au raccrochage. L’application refuse les champs de mot de passe, les banques, les gestionnaires de mots de passe, les réglages et ClaudyBot. Android demande d’abord d’activer le service d’accessibilité « ClaudyBot Copilote ».</p></details>
<details><summary><b>Mon PC doit-il rester allumé ?</b></summary><p>Oui : c’est lui qui travaille. Le téléphone ne fait que l’afficher et le commander.</p></details>
<details><summary><b>Y a-t-il une application iPhone ?</b></summary><p>Pas d’application native. Le navigateur fonctionne, mais l’iPhone n’a pas été essayé.</p></details>
<details><summary><b>Les limites affichées sont-elles exactes ?</b></summary><p>Elles viennent de la même source que /usage quand Claude Code la fournit. Sinon elles sont calculées sur vos journaux et marquées « estimé ».</p></details>
<details><summary><b>Est-ce un produit d’Anthropic ?</b></summary><p>Non. C’est un projet indépendant. « Claude » et « Claude Code » sont des marques d’Anthropic.</p></details>

## Limites connues

- Le compte rendu d’une réunion ne dit pas qui parle, sauf si un nom est prononcé. L’écoute d’une longue réunion réelle sur un vrai téléphone n’a pas encore été essayée.
- La barre d’appel et le partage d’écran sur Android ont été essayés sur l’émulateur Android 14 de Google, pas encore sur un vrai téléphone ; la reconnaissance vocale n’y a pas été essayée.
- Un jeu en plein écran exclusif sous Windows peut cacher la barre : choisissez « plein écran fenêtré ».
- Android installé hors Play Store peut demander « Autoriser les paramètres restreints » avant le service d’accessibilité.
- Les notifications envoyées au téléphone et les écrans d’ouverture de l’application Android restent en français.
- L’APK n’est pas sur le Play Store : c’est une coque WebView, signée par l’auteur.
- Terminal, coffre, empreinte et sauvegardes chiffrées reposent sur Windows ; le script Linux et macOS est minimal.
- L’installeur a été essayé dans un dossier vide, sans Tailscale ni historique, mais pas sur un PC neuf ; l’iPhone n’a pas été essayé.
- ClaudyBot-Setup.exe n’est pas signé : Windows SmartScreen avertit au premier lancement.
- Les conversations cloud créées ailleurs s’ajoutent par leur lien : Claude n’en donne pas la liste aux applications.
- Pas d’appairage par QR code : l’authentification repose sur l’identité Tailscale et le PIN.

## Structure du dépôt

| | |
| --- | --- |
| `remote/server` | serveur HTTP (Python, bibliothèque standard) |
| `remote/app` | application web (HTML, CSS, JavaScript sans framework) |
| `android` | coque Android, sans Gradle (`android/build-win.py` : JDK 17 et build-tools ; la clé de signature reste hors du dépôt) |
| `core` | configuration, coffre, routeur de modèles, routines, mémoire |
| `pc` | logiciel Windows (`pc/build-pc.py` : compilateur de .NET Framework et SDK WebView2) |
| `scripts` | installation |
| `docs` | ce site, le [guide](docs/REMOTE.md) et l’[API de base (v2.0)](docs/API.md) |

## Contribuer

[CONTRIBUTING.md](CONTRIBUTING.md). Pour une faille, voir [SECURITY.md](SECURITY.md) : n’ouvrez pas de ticket public.

## Licence

[MIT](LICENSE). Les polices embarquées sont sous SIL OFL 1.1 : textes dans [`remote/app/fonts`](remote/app/fonts).

---

<p align="center"><sub>© 2026 ClaudyBot · Conçu et développé par <a href="https://github.com/Wantre">Wantre</a> · MIT</sub></p>
