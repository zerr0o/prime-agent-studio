# Développement et fonctionnement

[English](en/development.md) · **Français** · [← Retour au README](../README.fr.md)

## Installation et développement

Prérequis : **Node.js 22.13 ou ultérieur** et, sous Windows, **Git pour Windows**. Prime Agent n’est pas à installer : `npm run setup:runtime` télécharge le moteur. Configurez un fournisseur avant le premier message, dans Prime Agent ou dans le panneau local **Fournisseurs**. Le GUI réutilise les comptes existants sans redemander leurs clés.

```powershell
npm ci
npm run setup:runtime
npm start
```

Il n’y a pas d’étape de compilation. Les bibliothèques Markdown sont servies localement depuis `node_modules`, sans CDN. `npm start` garde le serveur dans votre terminal ; utilisez le lanceur VBS pour un démarrage entièrement silencieux.

Dans **Un projet à explorer.**, **Choisir un dossier** ouvre le sélecteur Windows et remplit le chemin, sans ajouter le projet avant validation. Le helper PowerShell reste masqué ; PowerShell 7 fournit le sélecteur moderne lorsqu’il est installé, avec repli sur Windows PowerShell. Ce sélecteur est réservé au Studio local sur Windows. `npm run test:folders` vérifie la sélection, l’annulation, les erreurs et les réponses tardives. Pour ce test et `scripts/test-commands-ui.mjs`, `PRIME_STUDIO_TEST_BROWSER=chrome` permet d’utiliser Chrome à la place d’Edge.

`npm run setup:runtime` exécute `scripts/prepare-engine.mjs` : il place dans `engine/` les releases officielles de **Prime Agent 0.10.10** et de **uv 0.8.22**, vérifiées contre les empreintes SHA-256 épinglées dans ce script, puis prépare le Python du moteur. Pour changer de version, changez aussi ses empreintes. Le Studio prend le programme désigné par `PRIME_AGENT_CLI` (Prime Agent 0.10 ou ultérieur), sinon celui de `engine/`, sinon celui du `PATH`.

Le moteur construit lui-même son environnement Python avec uv, sous `.local/`. Le serveur le demande à son démarrage ; la première installation nécessite Internet. `lib/engine.mjs` prépare l’environnement du moteur et en retire les variables laissées par un autre Studio ou par un agent. Arrêtez et relancez le Studio pour charger un nouveau code du serveur ; les historiques sont conservés.

`test/engine.test.mjs` couvre le choix du moteur et son environnement. `npm run test:native` fait tourner le vrai moteur et son Python avec des modèles locaux simulés, sans compte ni coût : conversations, outils du Studio, sous-agents, navigateur, Computer Use, reprise d’une installation existante, objectifs, commandes et commandes laissées en cours.

## Sessions longues et synchronisation

Le Studio ne rejoue pas lui-même les messages ou les outils. Une erreur suivie d’une reprise native réussie ne laisse pas l’exécution en échec. D’autres coupures réseau restent possibles.

Le Studio corrige aussi le fichier d’une conversation pendant que le moteur ne la tient pas : il y écrit ce que l’agent a lu devant ses messages, pour que le fournisseur retrouve le début dans son cache. Quand Claude refuse un raisonnement antérieur, il en retire les signatures, rouvre la conversation et la fait continuer. Il réduit aussi les images que Claude refuserait et garde une copie du fichier d’origine. La synchronisation reconnaît une entrée à sa date, même modifiée sur un PC.

L’ordre des projets et les marqueurs de lecture partagés sont conservés dans `workspace.json`, sans modifier les historiques natifs. Les accusés de lecture désignent un identifiant de réponse précis, progressent uniquement sur la branche courante et sont autorisés aux appareils authentifiés en consultation. Les révisions de lecture et la fraîcheur des historiques sont traitées séparément pour supporter les réponses HTTP retardées. `npm run test:activity` vérifie deux navigateurs à stockages indépendants ; `npm run test:stability` couvre les cartes, les files protégées et l’ordre persistant sur PC/mobile. `node scripts/fixtures/session-stability.mjs` lance leur aperçu synthétique isolé.

## Processus Windows silencieux

La gestion des fournisseurs utilise `lib/provider-service.mjs` et un processus masqué `scripts/provider-auth-worker.mjs`. `lib/provider-auth.mjs` compose le catalogue (les modèles du moteur et de `models.json`, `lib/provider-registry.mjs`) et les flux OAuth du module généré `lib/vendor/prime-accounts.mjs`. Les clés passent par stdin ; seules les informations d’affichage et les étapes de connexion reviennent au navigateur. Les écritures utilisent `FileAuthStorageBackend` et `AuthStorage`, avec une révision du fournisseur vérifiée sous verrou. La fermeture d’un parcours n’arrête que son processus de connexion. Les routes `/api/providers` et leurs sous-routes ne figurent pas dans la liste d’accès de la passerelle distante.

`npm run test:providers` vérifie l’ajout et le retrait de clés dans un stockage natif temporaire, l’actualisation des modèles, le parcours OAuth simulé, la conservation du brouillon et le refus des routes sur mobile et PC distant. `test/providers.test.mjs` couvre les verrous, conflits, clés invalides, commandes de secrets non exécutées, annulations et délais OAuth. Aucun compte personnel n’est connecté ou déconnecté par ces tests.

Le serveur lance directement le programme du moteur, fenêtre masquée, sans passer par un lanceur `.cmd` ni une console PowerShell.

Le Studio démarre son propre démon du moteur en arrière-plan, sur une adresse de communication privée. Il ne réutilise pas celui d’un terminal externe. Chaque conversation a sa propre connexion (protocole de démon v7, `lib/daemon-client.mjs`). **Arrêter** interrompt le tour, garde la réponse partielle, puis ferme la session et ses sous-agents.

La réponse du parent ne coupe pas les tâches qu’il a déléguées : le Studio garde la conversation ouverte jusqu’à la fin de ses sous-agents et des commandes laissées en cours. Un message d’un autre agent réveille une conversation gardée au repos ; elle s’affiche alors comme une exécution.

Le moteur garde les réveils des agents (`rlm_heartbeat`) avec la session, mais il ne les déclenche que dans une session ouverte. Comme le Studio ferme la session à la fin du tour, `lib/wake-ups.mjs` retient les réveils que le moteur annonce, dans `.local/wake-ups.json`, et rouvre la conversation quand l’un d’eux est dû : le moteur lance alors le tour lui-même. Le moteur reste la seule référence, et la liste du Studio est remplacée à chaque ouverture. À la fermeture, seuls les réveils restent programmés : le Studio annule la reprise que le moteur prévoit de lui-même après une limite d’utilisation. `lib/agent-commands.mjs` suit de même les commandes des agents d’un tour, que le moteur ne signale pas. `node scripts/test-activity-native.mjs` vérifie l’ensemble avec le vrai moteur, et `node scripts/test-activity-ui.mjs` l’onglet **Activité**.

Le Studio applique les règles des objectifs (`lib/goal.mjs`) : un objectif interrompu est relu en pause, il peut repartir après une erreur, trois relances sans action le mettent en pause et son texte garde ses retours à la ligne. `npm run test:goal` vérifie l’interface et `npm run test:native` le moteur, avec un fournisseur local simulé.

La fermeture d’un onglet ne tue pas l’agent. Le bouton **Arrêter**, lui, ferme l’exécution et ses descendants. Une fermeture ou un redémarrage du serveur interrompt les exécutions en cours ; les messages déjà enregistrés restent consultables et la conversation peut être reprise.

## Développement des préférences sans interruption

L’application native et son installateur se construisent avec `npm run desktop:build` : voir [le guide Windows](desktop.md). Les tests natifs utilisent un dossier temporaire et un port dédié. L’interface ne possède aucun accès générique au shell Tauri ; les commandes du lanceur vérifient leur origine locale, et les liens externes s’ouvrent dans le navigateur.

Le Studio sert directement les fichiers du dépôt. Pour travailler pendant des sessions actives, utilisez un worktree séparé : modifier le checkout servi pourrait changer l’interface de ces sessions. `node scripts/preview-preferences.mjs --serve` lance un aperçu avec dossiers temporaires, moteur simulé et écoute exclusivement loopback ; les adresses affichées sont de démonstration. Ce script ne lance aucun agent et ne modifie aucun compte ou accès réel.

`lib/remote-network.mjs` gère séparément les passerelles et leur cycle de vie. Les modifications réseau et du PIN utilisent la même file d’écriture et une révision de configuration. Une nouvelle écoute doit réussir avant l’enregistrement et le remplacement de l’ancienne ; un échec annule les écoutes préparées. La fermeture d’une passerelle détruit ses connexions proxy, sans appeler l’annulation des agents. La passerelle distante ne relaie aucune route de configuration réseau ou système.

`lib/tailscale-https.mjs` prépare et vérifie Tailscale Serve avec `execFile`, sans shell ni fenêtre Windows. La passerelle loopback doit écouter avant toute modification Serve. L’annulation restaure uniquement la redirection préparée si elle appartient encore au Studio ; les services tiers et Funnel ne sont jamais remplacés. Les liens d’autorisation sont limités aux pages Serve/DNS HTTPS de `login.tailscale.com`. Désactiver HTTPS ferme la passerelle locale et conserve la redirection privée pour la prochaine activation.

`npm run test:https` vérifie l’autorisation, la nouvelle tentative, l’état d’attente, le PIN, le QR et les options HTTPS sur PC/mobile. `test/https-settings.test.mjs` vérifie les conflits, l’annulation et la continuité des agents. Ces tests et l’aperçu utilisent un émulateur Tailscale : aucune commande réelle de configuration n’est exécutée.

`npm run test:settings` vérifie la navigation, le focus, les changements réseau, le QR, les langues et les largeurs 390/320 px. `test/remote-network.test.mjs` vérifie la conservation du PIN, les échecs, les révisions concurrentes, les permissions et les agents toujours actifs. Les tests utilisent uniquement des données temporaires et des ports loopback. Définissez `PRIME_STUDIO_TEST_BROWSER=chrome` pour Chrome à la place d’Edge dans les tests d’interface concernés.

## Version pour serveur

Le code est le même que celui de l’application Windows. Sans bureau (Linux sans écran), `createApp` a `desktop: false`, `bootstrap` annonce `nativeFileOpen: false` et la page porte `data-server` : tout ce qui est propre à un serveur dépend de l’un des trois. Sur un PC, rien ne doit en paraître ; `test/server.test.mjs` et `test/pwa.test.mjs` le vérifient. Le dossier `docker/`, `Dockerfile` et `compose.yaml` ne sont pas dans l’installateur Windows.

`.github/workflows/docker-image.yml` construit l’image quand une release est publiée, sans modifier cette release : les tests sous Linux x86-64 et Arm64, une vraie installation suivie de vraies mises à jour (`scripts/test-server-install.sh`), puis l’envoi sur `ghcr.io`. Une version stable prend les étiquettes `latest` et `beta`, une bêta seulement `beta`. Lancez-le à la main sur une étiquette pour refaire son image avec un système à jour. Pour essayer vos changements : `docker build -t studio-essai .`, puis `STUDIO_IMAGE=studio-essai docker compose up -d`.

`lib/server-updates.mjs` compare le numéro de construction de l’image à celui du registre et laisse une demande vide dans un dossier partagé. `docker/update.sh`, dans un autre conteneur, est seul à commander Docker.

Le navigateur suit le même gestionnaire que sous Windows, `lib/browser.mjs`. `lib/browser-chromium.mjs` y remplace l’application, avec les mêmes commandes et les mêmes événements : il pilote Chromium par CDP, que `docker/browser.mjs` lance dans un conteneur sans réseau. Les deux conteneurs partagent `/run/browser` : `in`, où seul Studio écrit, et `out`, où seul le navigateur écrit. `lib/browser-screen.mjs` envoie les images de la page à l’appareil et reçoit ses gestes, que `public/browser-server.js` lit et écrit. Les commandes qui ouvrent une page trouvent `docker/open.mjs` sous le nom `xdg-open`. `node scripts/test-server-browser-ui.mjs` essaie l’ensemble avec le Chrome de votre machine, sans conteneur ; `scripts/test-server-browser.mjs` essaie un Studio installé.

## Vérifications

```powershell
npm run check
npm test
npm run test:ui
npm run test:i18n
npm run test:mobile
npm run test:layout
npm run test:attachments
npm run test:inspector
npm run test:reasoning
npm run test:remote-access
npm run test:native
npm run test:pwa
npm run test:machines
```

## Traductions de l’interface

`public/translations.js` contient la liste des langues et une table unique : une ligne par identifiant, avec toutes ses traductions. `public/i18n-core.js` fournit les paramètres, pluriels natifs `Intl`, la sélection de langue et le repli français, utilisables aussi par le serveur. `public/i18n.js` applique le choix du navigateur et actualise uniquement les textes et attributs liés à une traduction. Les champs de formulaire et les contenus des conversations ne sont pas remplacés lors du changement.

`npm run check` inclut la vérification des langues, des paramètres, des pluriels et des références du code et du HTML. `test/i18n.test.mjs` teste aussi volontairement une traduction absente pour vérifier le repli réel. `npm run test:i18n` teste le changement dans un vrai navigateur, la synchronisation entre onglets, les brouillons de connexion fournisseur et MCP, une réponse en cours sans annulation, les pièces jointes, la connexion mobile et la PWA hors ligne. Les autres tests graphiques déclarent explicitement leur langue française.

Pour ajouter un texte ou une langue, suivez [le guide de traduction](translations.md). Les textes du serveur restent dans la langue de référence dans les données natives ; le navigateur traduit uniquement les libellés et diagnostics appartenant au Studio. Aucun service de traduction externe n’est utilisé.

La documentation dispose également de deux versions. `npm run check:docs`, inclus dans `npm run check`, vérifie le registre des paires, les liens, les ancres et les empreintes de relecture. Après une modification, relisez les deux langues puis utilisez `npm run docs:sync -- identifiant` ; [le guide des traductions](translations.md#maintenir-la-documentation-bilingue) décrit cette procédure. Ce contrôle n’évalue pas automatiquement la qualité linguistique.

Les tests automatiques utilisent des données temporaires et un faux moteur, sans consommation de modèle. Les tests Windows vérifient également les paramètres natifs de création des processus, le lancement VBS, la réutilisation du serveur et l’arrêt des descendants. Les tests de navigateur utilisent Microsoft Edge installé localement et produisent des captures dans `test-results/`. `test/desktop-components.test.mjs` vérifie la version de Node acceptée, la recherche de Git Bash et l’état des composants, sans téléchargement.

`npm run test:native` demande d’abord `npm run setup:runtime`. Il utilise le vrai moteur et son Python avec un fournisseur HTTP local simulé, sans compte ni appel payant. Pour les sous-agents, il vérifie le modèle et le niveau de réflexion de chaque niveau, un modèle nommé explicitement, un changement par projet, les skills de l’agent principal, les consignes personnelles et les agents en direct.

Les mesures d’utilisation viennent de `lib/metrics.mjs`. Il note le début, la fin et la durée de chaque exécution, le délai du premier jeton et chaque outil terminé. En arrière-plan, au démarrage puis après chaque run, il lit aussi l’historique des sessions natives et de leurs sous-agents (`session-artifacts`), à partir de la consommation propre de chaque requête, et range les résumés de compaction à part. Il n’écrit que des métadonnées, jamais de prompt, de réponse ni d’argument d’outil, dans un journal quotidien sous `.local/metrics/`, et supprime les données de plus de 90 jours. `GET /api/metrics/summary?from=AAAA-MM-JJ&to=AAAA-MM-JJ&groupBy=day|model|project&project=<id>` renvoie les agrégats, consultables à distance en lecture : un projet y est désigné par un identifiant opaque et son nom, jamais par son chemin. La lecture est plafonnée ; un résultat tronqué ou calculé pendant une reprise de l’historique est marqué incomplet. Le panneau Session invalide son cache serveur à chaque message, compaction ou fin de run, et garde en mémoire jusqu’à 200 historiques de sous-agents conservés hors du dossier des sessions, tant qu’ils ne changent pas.

Les réponses `/api/bootstrap` et `/api/overview` ajoutent `metricsId` à chaque projet : le même identifiant opaque que le filtre `project` des mesures. Les agrégats ajoutent `failedRuns`, qui exclut les arrêts volontaires. Le panneau Performance ne sonde pas le serveur périodiquement ; il lit les regroupements jour et modèle, plus projet pour le périmètre global.


Le module Python `prime_studio`, que chaque agent charge, complète `rlm.spawn`, `rlm.spawn_many` et la factory avec le modèle et le niveau de réflexion choisis pour ce niveau, sauf si l’agent les nomme (`runtime/subagent-policy.mjs`). L’instruction de délégation est ajoutée au prompt système de l’agent principal. Le moteur reçoit, sous `.local/`, une copie de ses propres fichiers avec le module du Studio (`PI_PACKAGE_DIR`) : ni le dossier du moteur ni les réglages de l’utilisateur ne changent. Après un changement de ce module, redémarrez le Studio une fois les sessions actives terminées.

`test:reasoning` vérifie les trois modes d’affichage, le Markdown nettoyé, le suivi des deux dernières lignes à chaque delta et à la rotation, les valeurs du panneau Agents et la configuration globale/par projet. L’ancien booléen de préférence migre vers Masqué ou Détaillé ; une nouvelle installation utilise Aperçu.

## Panneau Session, Agents et Fichiers

`lib/session-inspector.mjs` reconstruit les délégations depuis les liens du registre natif (`lib/spawn-ledger.mjs`), sans en créer ni en réparer. Pour une exécution active, `get_state`, `get_rlm_children` et la liste des sessions du moteur enrichissent l’historique ; le client vérifie le propriétaire, le projet et l’en-tête de session avant toute lecture. Aucun `attach`, `detach` ou arrêt n’est émis. Les instantanés sont partagés pendant deux secondes et le navigateur suspend le rafraîchissement quand le panneau est masqué.

`lib/project-files.mjs` limite les chemins aux projets enregistrés, vérifie les cibles réelles des liens et masque les dossiers techniques et privés. Git est exécuté sans shell ni fenêtre, avec limites de temps et de volume, sans verrouillage facultatif, diff externe ou textconv. Les routes `GET /api/inspector*` et `GET /api/project-files*` utilisent les protections d’origine et l’authentification existantes, y compris pour les téléchargements.

Les références de documents passent par `GET /api/project-files/resolve` et la même vérification du projet. `GET /api/project-files/check` vérifie en une requête les références d’un message rendu (au plus 50) ; les noms de fichiers et fins de chemin sont cherchés dans `git ls-files --cached --others --exclude-standard`, avec un parcours borné hors Git. `public/file-links.js` relie les liens Markdown et les chemins en code au visualiseur, sans navigation du navigateur. `public/web-links.js` donne un menu aux liens vers un site. L’ouverture native utilise exclusivement `POST /api/project-files/open`, autorisé aux accès distants en contrôle complet. `lib/open-file.mjs` et le helper Windows transmettent le chemin comme donnée à `ShellExecuteW` avec une fenêtre visible pour l’application, depuis un helper PowerShell masqué. Les scripts qui s’exécuteraient à l’ouverture (`.js`, `.ps1`, `.bat`, `.py`, …) sont envoyés au Bloc-notes, les pages web et le code non exécutable s’ouvrent avec l’application associée, et les exécutables sont refusés. Le serveur réserve `POST /api/project-files/run` aux clients locaux et refuse les demandes à distance, même en contrôle complet. Après confirmation dans un dialogue du Studio, `lib/run-file.mjs` et le helper Windows ouvrent une nouvelle console visible, qui reste ouverte, dans le dossier du script (`.bat` via `cmd`, `.ps1` via Windows PowerShell avec `-ExecutionPolicy Bypass` limité au processus, `.py` via `py`/`python`, `.js` via `node`, `.sh` via Git Bash, `.vbs`/`.wsf` via `cscript`, `.rb`/`.pl`/`.php`/`.lua` via leur interpréteur) ; un interpréteur manquant est signalé par une erreur traduite. La console est `cmd /d /s /v:off /k "…"` : `cmd` retire exactement la paire de guillemets extérieure, si bien que les espaces, `&`, `^` et parenthèses des chemins restent littéraux. Comme `cmd` remplace `%VAR%` même entre guillemets, un chemin contenant `%` est refusé. `npm run test:open-run` couvre la classification, la construction des commandes, leur analyse réelle par `cmd` sous Windows (sonde masquée qui n’affiche que ses arguments) et le dialogue de confirmation.

`npm run test:inspector` couvre une hiérarchie imbriquée, l’activité d’un agent réutilisé, les fichiers et diffs, le téléchargement exact, le mode distant en lecture seule, le clavier, les thèmes et les formats 1440, 390 et 320 pixels. Il vérifie que les fichiers natifs, l’index Git et le brouillon restent intacts. `npm run test:native` vérifie aussi la lecture de cet instantané auprès du vrai moteur pendant un outil Python, sans appel à un fournisseur payant.

## Messages pendant une exécution

Pendant une exécution, le champ permet **Réorienter** (après les outils de l’étape courante) ou **À la suite** (après la réponse courante). Les messages en attente peuvent être modifiés, réordonnés, retirés ou déplacés entre ces deux modes. Le carré d’arrêt reste une commande distincte. Une confirmation d’envoi signifie que le moteur a accepté le message ; sa transmission apparaît ensuite dans la conversation.

`lib/live-session-client.mjs` utilise les commandes du daemon existant, sans créer ni relancer de session. Les routes `/api/live/sessions/:id` restent protégées par l’authentification et les permissions de l’accès mobile habituel.

## Pièces jointes

`lib/images.mjs` valide les images PNG/JPEG/GIF/WebP. Le Studio les envoie directement au moteur dans la commande `prompt`, comme pour `steer` et `follow_up` (blocs `ImageContent`), après avoir réduit celles de plus de 2000 pixels. Le moteur enregistre les pixels dans les messages natifs. Les éditions de file omettent volontairement le champ `images`, ce qui conserve les images attachées.

`lib/files.mjs` conserve les autres fichiers sous des identifiants aléatoires dans `.local/attachments/`. Les noms d’origine sont des métadonnées ; leurs octets ne sont pas interprétés comme du texte. Le message contient un bloc `prime_studio_files` listant les chemins locaux accessibles aux outils. L’historique affiche des liens de téléchargement authentifiés via `GET /api/files/:id`. L’édition d’un message en attente conserve ses références de fichiers.

Le navigateur propose deux sélecteurs, le dépôt dans la conversation et le collage des objets `File` du presse-papiers. Un chemin copié sous forme de simple texte n’est pas importé automatiquement. Les brouillons de pièces jointes utilisent IndexedDB et sont retirés après acceptation seulement. Le serveur annonce cette capacité dans le bootstrap pour éviter un envoi silencieusement ignoré par un ancien serveur encore en cours d’exécution.

`npm run test:attachments` vérifie les sélecteurs réels, le collage, le dépôt, les brouillons, les téléchargements, les deux modes d’envoi et la disposition mobile/PC via la passerelle authentifiée.

## PWA et HTTPS privé

`public/manifest.webmanifest` décrit l’application autonome et ses icônes. `public/pwa.js` propose le dialogue natif d’installation ou une aide adaptée au navigateur, sur la page de connexion et dans le menu. Le service worker `/service-worker.js` conserve uniquement une liste fixe d’icônes, le manifeste, une feuille de style, les ressources de traduction, l’écran de reconnexion et la liste des machines, avec le décodeur QR `/vendor/jsqr.js` après sa première utilisation. Les API, les flux SSE, les soumissions et les fichiers utilisateur sont exclus. Les pages authentifiées ne sont jamais enregistrées dans Cache Storage.

`lib/pwa.mjs` définit les seules ressources publiques nécessaires à l’installation et valide l’origine HTTPS Tailscale. `lib/lan.mjs` accepte cette origine uniquement sur la passerelle loopback dédiée, conserve les contrôles Host/Origin et émet un cookie Secure. Les en-têtes de proxy ne définissent pas l’origine de confiance. `scripts/enable-pwa.mjs` préserve la configuration existante et pointe Tailscale Serve vers cette passerelle, jamais directement vers l’API locale.

`npm run test:pwa` utilise un profil Edge temporaire pour vérifier les critères d’installation via CDP, le service worker, l’absence de données privées dans le cache, le retour hors ligne, la conservation des brouillons et les instructions iPhone. Le dialogue d’installation est simulé pour ne pas installer réellement une application sur le PC pendant les tests. Les tests HTTP dans `test/pwa.test.mjs` couvrent l’authentification HTTPS, les ressources publiques, les origines et les conflits de configuration Serve.

`public/machines.html` est le niveau au-dessus du Studio. La liste est enregistrée dans le `localStorage` de l’adresse de la PWA. `public/machine-list.js` accepte seulement les noms `*.ts.net` en HTTPS et les IPv4 privées ou Tailscale en HTTP (port 3089 par défaut). Le scan lit la caméra avec jsQR, ou une photo quand la caméra est indisponible. Le manifeste démarre sur cette page : elle renvoie vers `/` tant qu’aucune autre machine n’est enregistrée, sauf avec `#list`. Le service worker sert cette page et les fichiers qu’elle charge depuis le cache, puis les actualise en arrière-plan : elle s’ouvre même quand le PC ne répond pas. Les autres pages gardent le réseau en priorité. Une machine s’ouvre sur `/?from-machines=1` : sur la page de connexion, `public/pwa.js` recharge une seule fois `/` depuis cette origine, car le cookie `SameSite=Strict` n’est pas envoyé après une arrivée depuis un autre site. `lib/lan.mjs` traite cette page statique comme l’accueil pour les métadonnées de navigation cross-site. `npm run test:machines` vérifie la validation des adresses, le décodage des QR du panneau Accès distant, la caméra simulée, les photos, le cache hors ligne, la reprise de session et l’affichage FR/EN.

`public/viewport.js` ajuste la hauteur du chat au viewport visible, y compris lorsque le clavier réduit seulement celui-ci. Le zoom tactile reste libre. Les marges système sont réservées autour de l’interface ; le pied de page secondaire est masqué sur mobile. `npm run test:layout` vérifie une longue conversation en portrait, paysage et avec des géométries simulées de clavier et de barre système. Ces simulations ne remplacent pas un test sur un téléphone physique.

Le test PWA couvre aussi une arrivée depuis un autre site suivie d’un rechargement avec le service worker actif. Ce relais conserve le mode de navigation mais peut transmettre `Sec-Fetch-Dest: empty`. La passerelle accepte ce cas uniquement pour les ouvertures GET de `/` et `/index.html`, tout en conservant les vérifications Host/Origin, l’authentification et les protections des API.

## Projets, déconnexion et MCP

`npm run test:workspace` vérifie les menus de projet et de session sur écran tactile, leur stabilité lors du redimensionnement, le retrait confirmé avec conservation des fichiers, les formulaires MCP et la déconnexion d’un navigateur pendant une exécution simulée. Les captures PC/mobile sont conservées dans `test-results/`.

Sous Windows, `lib/open-directory.mjs` utilise un assistant PowerShell masqué et une demande ShellExecute explicitement visible pour l’Explorateur. Une fenêtre existante du même dossier est réutilisée, y compris si un ancien lancement l’avait masquée. La notification de succès attend la confirmation d’une fenêtre visible et non minimisée ; les processus des agents conservent leur lancement silencieux. Le chemin est transmis comme donnée, sans construction de commande PowerShell.

`npm run test:explorer` est un test Windows facultatif qui ouvre réellement un dossier temporaire dans l’Explorateur depuis un processus masqué, vérifie sa visibilité, reproduit une fenêtre invisible et vérifie sa restauration sans doublon. Il ferme uniquement la fenêtre du dossier temporaire créé par le scénario. Ce test de bureau est séparé de `npm test`, qui ne doit pas ouvrir de dossiers pendant ses vérifications ordinaires.

`lib/mcp-config.mjs` valide le format natif, masque les secrets renvoyés au navigateur et écrit uniquement `mcpServers` avec `FileSettingsStorage.withLock`. Les valeurs par défaut des modèles utilisent le même verrou. Chaque modification MCP vérifie la révision de la configuration pour refuser un écrasement depuis un écran périmé. `lib/prime-native.mjs` charge `lib/vendor/prime-accounts.mjs`, un module généré pour les comptes et les connexions MCP, qui lit et verrouille les mêmes fichiers que le moteur. Le Studio renouvelle ce que le moteur ne renouvelle pas : la clé Muse Code et les serveurs MCP connectés avec un secret.

`lib/mcp-service.mjs` possède uniquement ses processus de découverte et d’autorisation. `scripts/mcp-probe-worker.mjs` et `scripts/mcp-probe.py` utilisent le stockage OAuth et le client Python `rlm.mcp`, avec le Python du moteur. `scripts/mcp-oauth-worker.mjs` utilise le fournisseur OAuth du module généré, avec saisie de l’URL complète depuis un autre appareil. Les délais, annulations et arrêts sont limités aux processus du gestionnaire. Aucun arrêt de daemon ni rechargement d’une session utilisateur n’est déclenché.

`test/mcp.test.mjs` couvre les écritures concurrentes avec les réglages de modèles, les secrets, les conflits, les serveurs réservés, une connexion stdio et une connexion HTTP avec le véritable client Python, ainsi qu’un parcours OAuth HTTPS complet avec PKCE et retour mobile. Ces tests utilisent uniquement des serveurs, fichiers et certificats temporaires ; ils n’utilisent aucun compte de fournisseur. Les connexions avec le vrai client Python demandent `npm run setup:runtime` ; sans lui, ces tests sont ignorés.

Les routes MCP sont `/api/mcp` (GET/POST/PATCH/DELETE), `/api/mcp/test`, `/api/mcp/login`, `/api/mcp/disconnect`, `/api/mcp/login/complete` (POST), et `/api/mcp/login/:id` (GET/DELETE). La passerelle les refuse en lecture seule. `POST /lan/logout` révoque le cookie courant et ses connexions de proxy, y compris SSE, sans arrêter les exécutions. `DELETE /api/projects` retire les métadonnées de projet ; un marqueur persistant empêche leur réimportation immédiate depuis les sessions natives.

## Organisation du code

`public/composer.js` garde tout le message en texte ordinaire dans le textarea, commandes et skills compris. Une couche miroir peint les capsules derrière les caractères exacts : `capsuleRanges()` les trouve avec la grammaire de `public/skill-tokens.js` et le catalogue du projet. `leadingCommand()` et `setLeadingCommand()` lisent et changent la commande de tête. Seuls les éléments du navigateur intégré restent des puces séparées ; `composerText()` les ajoute au texte pour les brouillons et les deux chemins d’envoi. Les événements de collage des pièces jointes restent attachés au même textarea. Les raccourcis immédiats sont partagés entre interface et serveur dans `public/command-definitions.js`.

Le navigateur précharge le catalogue, mutualise les requêtes, conserve un cache par contexte pendant 30 secondes et invalide les réponses tardives lors d’un changement de session. La validation serveur reste native. Le menu propose les raccourcis sans attendre le réseau et le catalogue détaillé affiche des lots de 30 résultats. `scripts/test-command-chips.mjs`, inclus dans `npm run test:commands`, retient volontairement la réponse HTTP pour vérifier l’ouverture immédiate et utilise 801 skills pour tester pagination et recherche, puis les brouillons, le presse-papiers, les pièces jointes et les envois pendant un tour sur PC et mobile.

`lib/commands.mjs` expose le catalogue et valide les envois slash avant leur admission. Le catalogue vient du moteur (`get_commands`, dans une session jamais enregistrée) : une liste par dossier, gardée cinq secondes.

Les commandes natives de session passent par `prompt` avec `streamingBehavior` et `queueIfBusy` : `steer` et `follow_up` seuls ne déclenchent pas leur analyse native. Les skills et prompts conservent ces chemins d’envoi ordinaires et sont développés par le moteur. Les résultats natifs `custom` avec `display: true` sont projetés comme messages de contexte. Le remplacement d’un message ordinaire par une commande en attente est refusé, car leur type d’action native est différent.

`npm run test:commands` vérifie les parcours PC/mobile via une passerelle authentifiée, le catalogue, la complétion clavier, les raccourcis, les contenus non fiables et la disposition du composeur. `npm run test:native` utilise le vrai moteur, son outil Python et un fournisseur factice local, dans des dossiers temporaires. Il vérifie les expansions de skills, les arguments de prompts, les commandes en cours de tour, leur historique et l’absence d’interruption des outils. Aucun compte ou daemon utilisateur n’est utilisé.

`server.mjs` expose l’API locale et les flux SSE. `lib/store.mjs` lit les sessions natives et conserve les préférences. `lib/agent.mjs` gère les modèles, les événements et l’arrêt ; Studio parle au moteur par son protocole de démon (`lib/daemon.mjs`, `lib/daemon-client.mjs`). `public/` contient l’interface. `runtime/` contient le pilote Computer Use et les outils que Studio donne aux agents : des extensions exécutées dans le serveur, que les agents appellent en Python avec le module `prime_studio`, par un port loopback privé (`lib/studio-tools.mjs`). `scripts/` contient les lanceurs et outils de vérification.

Les principales routes sont `GET /api/bootstrap`, `GET /api/overview`, `GET /api/history?id=…`, les routes locales `/api/model-config` et `/api/model-defaults`, `POST /api/projects`, `PATCH /api/projects`, `PATCH /api/sessions`, `POST /api/runs`, `GET /api/runs/:id/events` et `POST /api/runs/:id/stop`. Les flux SSE acceptent `Last-Event-ID` pour reprendre les événements après une déconnexion. Avec `replay=recent`, une page reçoit ce qui lui manque en un seul événement `replay`, pour le dessiner une fois. Au-delà de 256 Ko, elle reçoit seulement la fin, à partir de la dernière réponse entière de l’agent, avec son heure dans `from` : la conversation enregistrée donne le reste. `replay=whole` envoie tout, en plusieurs morceaux. `lib/run-events.mjs` garde ces événements.

Les fichiers de l’interface sont servis avec un `ETag` tiré de leur contenu, et compressés avec gzip si le navigateur l’accepte. `Cache-Control: no-cache` impose une vérification à chaque ouverture : une mise à jour se voit aussitôt.
