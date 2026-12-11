# Changelog

Format inspiré de [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versions [SemVer](https://semver.org/lang/fr/).

## [Non publié]

## [2.28.2] — 2026-12-11
Serveur 2.28.2, APK 1.14.2.

### Corrigé
- **Application Android bloquée sur l'ancien numéro** : après l'installation de la 1.14.1, l'écran « Mises à jour » affichait toujours 1.14.0 et reproposait la même mise à jour. L'installation avait réussi, mais le numéro était aussi écrit dans le code de l'application. Il est maintenant lu à un seul endroit.

## [2.28.1] — 2026-12-11
Serveur 2.28.1, APK 1.14.1.

### Corrigé
- **Accents et caractères spéciaux abîmés** (« redÃ©marrÃ© ») dans les notifications, les questions de Claude et les demandes d'accord. Le relais des autorisations lisait Claude avec le mauvais encodage Windows. Plus grave : la demande abîmée était ensuite exécutée telle quelle, donc **une commande ou un fichier écrit depuis ClaudyBot pouvait contenir ces caractères abîmés**. Même correction pour la notification Windows, les crochets, les noms de disques et de dossiers.
- **« Budget du jour atteint » à tort** : pour une conversation reprise, Claude annonce le coût de toute la conversation, et il était ajouté à chaque message. Chaque message ne compte plus que sa part ; les anciens relevés sont recomptés une fois au démarrage (copie gardée à côté).
- ✨ (améliorer la demande), la remise au propre des notes et le résumé d'absence ne sont plus bloqués par le garde-fou de budget. Seule une vraie limite de Claude peut les refuser, avec un message clair.

### Changé
- Le garde-fou de budget ne compte plus que ce qui tourne tout seul (routines, résumés automatiques) : vos propres messages restent affichés dans « Coûts » mais ne coupent plus les routines et n'abaissent plus le modèle « Auto ».

## [2.28.0] — 2026-12-11
Serveur 2.28.0, APK 1.14.0. (La 2.27 n'a pas été publiée : son contenu est ici.)

### Ajouté
- **Envoyer plus tard** : appui long sur « Envoyer » (clic droit ou Ctrl+Maj+Entrée sur PC) : après la réponse en cours, à la réinitialisation du quota, ou à l'heure choisie. Le PC envoie, application fermée. Chaque message en attente se modifie et se supprime, dans la conversation et dans « Limites ».
- **Quota atteint** : le message est gardé par le PC et part tout seul ; un tour coupé par la limite est remis en file.
- **Coffre personnel** : un écran avec tout son contenu, un « + » et des modèles (identifiant, carte bancaire, identité et adresse, IBAN, Wi-Fi, note), noms libres, copie champ par champ. Relire un secret demande le PIN ou l'empreinte.
- **Partager un projet** (Projets → « Partager ») : envoyer le lien du dépôt GitHub, inviter des comptes précis, retirer un accès. Chaque invitation montre qui, quel dépôt et quels droits, puis demande le PIN.
- **Dessin sur les images** : toucher une image jointe ou déjà envoyée, « Dessin », annoter : l'image annotée remplace l'originale, qui reste gardée à part sur le PC.
- **Effort « Extra »**, et « Auto » placé au-dessus des cinq niveaux.
- **Copilote partout** : « Continuer hors de ClaudyBot » pendant un appel. La barre suit sur vos sites, vos jeux et vos autres applications ; la réponse, le passage noté et les erreurs s'affichent à côté ; les demandes d'accord ont leurs boutons « Autoriser » et « Refuser ».
- **Démarrer de n'importe où** : tuile des réglages rapides et raccourcis « Copilote » / « Note vocale » sur Android ; Ctrl+Alt+C, Ctrl+Alt+N et icône près de l'horloge sur Windows.
- **Barre réductible** en pastille, pour les jeux.
- Fiche « Copilote partout » dans les réglages : les autorisations utiles, cochées au fur et à mesure.

### Changé
- Après une capture annotée, retour à l'application ou au programme où vous étiez.
- Logiciel Windows : la dictée utilise un modèle installé sur le PC quand il y en a un.
- Les bulles de conversation n'affichent plus les chemins des pièces jointes.
- La file d'attente est tenue par le PC (et non plus par l'application) : après un arrêt ou une erreur, le message reste en pause au lieu de revenir dans le champ.
- Les clés des agents se trouvent dans le coffre, avec le nom que vous voulez ; la variable d'environnement en est déduite.

### Corrigé
- Le niveau d'effort « Max » envoyait en réalité « xhigh » (désormais « Extra ») ; « Max » envoie maintenant « max ».
- Une ligne d'outils repliée pouvait être écrasée et laisser un grand vide.
- La page pouvait s'endormir quand l'appel passait en arrière-plan ; recharger la page ne relance plus un appel.
- La barre d'appel débordait sur les petits écrans.
- Windows : au démarrage, le serveur ne réécrit plus les raccourcis qui existent déjà.

### Sécurité et vie privée
- Coffre : chiffré par Windows (DPAPI) pour votre session, jamais envoyé à Claude ni aux agents, jamais relayé vers un autre PC, jamais gardé sur le téléphone. Un programme lancé sous votre compte Windows pourrait le déchiffrer.
- Écran partagé : une capture part avec chaque phrase dite. La case « Montrer mon écran à chaque phrase » la coupe, comme le bouton écran de la barre.
- Corrigé : une conversation pouvait rester sur « Chargement… » jusqu'au redémarrage de l'application (PIN expiré ou PC injoignable à l'ouverture), sans que le PIN soit redemandé.

## [2.26.0] — 2026-12-11
Serveur 2.26.0, APK 1.13.0.

### Ajouté
- **Copilote pendant l'appel** : partage d'écran (chaque phrase part avec une capture), prêt du PC ou du téléphone Android avec le PIN, rendu au raccrochage.
- **Mode Notes** : dictez, Claude remet chaque passage au propre au-dessus du champ ; les captures restent liées au passage ; envoi au fil quand vous voulez.
- **Captures annotées** façon ShareX (formes, flèches, crayon, texte, bulles, numéros d'étape, surligneur, flou, pixelisation, recadrage), avec une légende écrite pour Claude. Bouton, menu « + » et `/capture`.
- **Barre d'appel hors de l'application** (Windows et Android) : micro, notes, capture, écran, raccrocher ; raccourcis Ctrl+Alt+M, N, S sur PC.
- **Bouton ✨** : réécrit la demande en mieux, avec animation et retour au texte d'origine.
- **Logiciel Windows** : barre de titre aux couleurs de ClaudyBot.

### Sécurité
- Le prêt du téléphone demande le PIN, dure 30 minutes au plus et pose une question à chaque geste (mode « libre » au choix). L'application Android refuse d'elle-même les champs de mot de passe ou de paiement, les banques, les gestionnaires de mots de passe, les réglages et ClaudyBot.
- Les fenêtres de mots de passe et de banque sont noircies sur les captures.

## [2.25.0] — 2026-12-11
Serveur 2.25.0, APK 1.12.0.

### Ajouté
- **Citer** : sélectionner du texte ouvre un menu (copier, citer, retenir, lire) ; glisser un message vers la droite (ou le bouton de réponse sur PC) y répond. La demande reprend le passage et son moment.
- **Mises à jour automatiques** (option, par PC) : notification quand une version sort ; installation quand le PC est libre, retour arrière si elle ne démarre pas.
- **Anglais et espagnol**, selon la langue de l'appareil ou au choix dans les réglages.
- **Ouverture hors ligne** : l'application et les écrans déjà vus s'ouvrent sans attendre le PC.

### Changé
- Écran Agents et listes affichés tout de suite avec ce qui est déjà sur l'appareil ; liste des conversations bien plus rapide à relire côté PC.

### Corrigé
- Plusieurs libellés placés après une icône n'étaient pas traduisibles.

## [2.24.0] — 2026-12-11
Serveur 2.24.0, APK 1.11.0 (inchangé), premier logiciel Windows.

### Ajouté
- **ClaudyBot pour Windows** (`ClaudyBot-Setup.exe`) : installe sans droits d'administrateur, puis ouvre l'application dans sa fenêtre. Désinstallation depuis Windows.
- **Artefacts** : galerie des pages publiées par Claude sur vos PC, par ClaudyBot (outil `artifact_publish`) et ajoutées à la main ; carte dans la conversation.
- **Cloud Claude** : lancer, ajouter par un lien, écrire à une conversation ; conversations de vos PC visibles sur claude.ai.
- **Menu de conversation** : épingler, renommer, dupliquer, partager, archiver, section, non lu, style de réponse, PC éveillé, corbeille restaurable.
- **Nouveau projet** depuis l'application ; **recherche par le sens** si Ollama est présent sur le PC.

### Corrigé
- Sans Tailscale, le PC lui-même refusait tout : l'application s'utilise maintenant sur ce PC avec le PIN.
- Un nouvel utilisateur sans historique n'avait aucun projet à choisir.
- Le faux `python` du Microsoft Store n'est plus pris pour Python ; Claude Code est trouvé même hors du PATH.
- Relancer l'installeur ne remet plus à zéro le port, le nom et l'écoute Tailscale.
- Sur ordinateur, Entrée pendant un tour lançait un second tour en parallèle : le message attend désormais la fin du tour.
- Pendant que Claude écrivait, la conversation ramenait tout en bas : on peut remonter et lire, le suivi ne reprend qu'une fois revenu en bas.

## [2.23.1] — 2026-12-11
### Ajouté
- **Tout arrêter sur ce PC** (écran Bureau) : reprend les fenêtres prêtées, interrompt les tours de Claude en cours et ferme les navigateurs des agents.
- Sur le PC, Ctrl+Alt+F12 et le bandeau rouge font désormais la même chose.

## [2.23.0] — 2026-12-11
Serveur 2.23.0, APK 1.11.0 (inchangé).

### Ajouté
- **Contrôle du bureau** (Windows) : Réglages › Contrôle du bureau. Vous prêtez une à trois fenêtres, de 5 à 60 minutes, avec votre PIN ; Claude les voit et y clique ou écrit (outils `desktop_*`).
- Chaque geste est demandé sur le téléphone, sauf si vous choisissez de le laisser faire ; une boîte de dialogue ouverte reste toujours demandée.
- Vue en direct, journal des gestes, arrêt depuis l'application, par Ctrl+Alt+F12 ou le bandeau sur le PC ; bouger la souris met en pause.
- Jamais prêtés : navigateurs, terminaux, éditeurs de code, Explorateur, réglages Windows, mots de passe, jeux en plein écran, programmes lancés en administrateur, prise en main à distance, Claude et ClaudyBot.

### Corrigé
- Un message de réussite qui remplaçait un message d'erreur en gardait la couleur rouge.

## [2.22.0] — 2026-12-10
Serveur 2.22.0, APK 1.11.0.

### Ajouté
- **Menu « + »** à la place du trombone : appareil photo, galerie, fichiers ; jusqu'à 10 pièces envoyées ensemble, avec la progression.
- **Mises à jour depuis GitHub** : canal stable ou bêta, versions signées, retour arrière, application Android à télécharger depuis ClaudyBot.
- **Notifications avec boutons** Autoriser et Refuser (Android 12 et plus).
- **Déverrouillage par empreinte**.
- **Entre vos PC** : synchronisation des agents, de la mémoire et des skills ; sauvegardes chiffrées croisées.
- **Invité en lecture seule** sur une conversation, par un lien à durée limitée.
- **Routines sur e-mail reçu** (boîte IMAP lue sans rien marquer).
- **Carte de la mémoire** et recherche tolérante aux accents et aux pluriels.
- Depuis la 2.2.0 : agents, groupes, routines, voix sur le PC, navigateur des agents, connecteurs, pages, duel de modèles, santé des PC.

### Corrigé
- Android : le choix de plusieurs images ou fichiers n'en gardait aucun (une photo vide partait à la place).
- Windows avec Claude Code installé par npm : un message de plusieurs lignes était coupé par le lanceur `.cmd`.
- Le contenu reçu d'un webhook ou d'un tour ne peut plus sortir de son bloc de données dans la consigne d'une routine.

## [2.2.0] — 2026-12-09
Première version publique. Serveur 2.2.0, APK 1.1.0 (`fr.wantre.claudybot`).

### Ajouté
- **Modèle précis** : catalogue `GET /api/models` (versions exactes, prix, « utilisé ici »), sélecteur dans le composeur et les réglages, Auto conservé ; tout identifiant `claude-*` bien formé est accepté.
- **Limites** : `GET /api/limits`, écran « Limites » et carte d’accueil (session de 5 h, semaine, Opus semaine, jetons et coût par jour), valeurs estimées signalées, exactes avec `remote/tools/statusline-dump.py`.
- **Bureau** : même interface à partir de 1000 px (barre latérale), installable en PWA à `http://127.0.0.1:8791`, mode navigateur local avec PIN.
- **Appareils** et **Journaux** : détection des PC ClaudyBot du tailnet, journal du serveur et audit.
- **Création du PIN au premier lancement** (aucun PIN par défaut), stockage dans le coffre ou fichier scrypt.
- **APK 1.1.0** : détection de Tailscale, adresses essayées IP d’abord puis noms MagicDNS, bouton « Tester », liste des PC via `/api/devices`.
- `tailscale serve` en TCP + protocole PROXY (accès par IP, sans certificat ni pare-feu).
- Mode démo `?mock`, scripts d’installation Windows et Linux/macOS, modèles de tickets, CI de syntaxe et gitleaks.

### Sécurité
- Écoute `127.0.0.1` + IP Tailscale uniquement ; pas de contournement des permissions ; délai de permission = refus ; PIN limité à 5 essais ; contrôle de `Origin` sur les flux SSE et les requêtes qui modifient l’état, CORS fermé ; secrets jamais renvoyés. Détails : [SECURITY.md](SECURITY.md).

[Non publié]: https://github.com/Wantre/claudybot/compare/v2.22.0...HEAD
[2.22.0]: https://github.com/Wantre/claudybot/releases/tag/v2.22.0
[2.2.0]: https://github.com/Wantre/claudybot/releases/tag/v2.2.0
