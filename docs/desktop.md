# Application Windows

[English](en/desktop.md) · **Français** · [← Retour au README](../README.fr.md)

L’application **Prime Agent Studio**, construite avec Tauri 2, ouvre le Studio dans une fenêtre Windows dédiée. Son raccourci lance le serveur discrètement ou réutilise celui déjà ouvert. Aucun lancement manuel du VBS n’est nécessaire.

> Ce parcours de mise à jour et l’arrêt du serveur via la zone de notification sont disponibles à partir de la version **3.8.0**.

## Installation et premier lancement

Exécutez l’installateur `x64-setup.exe` de la [dernière version](https://github.com/zerr0o/prime-agent-studio/releases/latest). L’installation est limitée à votre utilisateur Windows et propose les raccourcis du menu Démarrer et du Bureau. Node.js est inclus. L’installateur installe WebView2 si nécessaire ; une connexion Internet peut être requise pour ce composant.

L’installateur contient aussi le moteur, **Prime Agent 0.10.10**, et **uv**. Aucune installation préalable de Node, npm ou Python, modification du PATH ou commande de terminal n’est nécessaire. Au premier démarrage, le moteur installe son Python : une connexion réseau initiale est requise. **Git Bash reste un prérequis séparé** pour les commandes shell du moteur ; son absence est signalée.

Au premier lancement, le Studio s’ouvre directement. S’il manque Git pour Windows, le lanceur le dit et propose **Télécharger Git pour Windows** : installez-le, puis cliquez sur **Vérifier à nouveau**. Configurez ensuite un fournisseur dans **Connexions**. Si vous utilisiez le dépôt avec le lanceur VBS, reprenez ses données avant que l’application démarre son propre serveur : lancez-la avec `--settings`, choisissez **Reprendre une installation existante** et sélectionnez le dossier contenant `server.mjs` et `.local`.

La reprise copie les projets, les réglages des sous-agents, les pièces jointes et les accès distants, avec leur PIN. L’installation d’origine est conservée. Si son serveur fonctionne encore, l’application s’y connecte immédiatement et reporte la copie au premier lancement où il sera arrêté. Elle ne coupe aucune exécution. Les sessions Prime Agent restent dans leur emplacement habituel. Après cette reprise, utilisez l’application pour ouvrir le Studio ; l’ancien lanceur conserve sa propre copie des réglages.

Les préférences visuelles et brouillons du navigateur ne sont pas copiés : la fenêtre Tauri dispose de son propre stockage, partagé entre ses ouvertures.

**Modèles Gemini :** configurez une clé API dans **Paramètres → Modèles → Connexions → Google**. Dans le sélecteur de conversation, choisissez ensuite un modèle du fournisseur Google. Les messages et les skills passent par le moteur Prime Agent. Google fonctionne via API uniquement, sans CLI ni suppression de profil. Les anciennes sessions `gemini/...` restent lisibles mais ne redémarrent pas : ouvrez une nouvelle conversation avec un modèle natif.

## Préparation, réparation et compatibilité

**Préférences → Mise à jour** regroupe la vérification, la mise à jour et le redémarrage. Le menu près de l’horloge et `--settings` ouvrent la même surface. Il n’y a qu’une fenêtre native : si le serveur ne répond plus ou utilise une ancienne interface, cette fenêtre affiche les contrôles locaux de récupération. Les versions, chemins et journaux sont dans les détails repliés.

Rien n’est à préparer à la main. L’installateur contient **Prime Agent 0.10.10** et **uv 0.8.22**, et le moteur installe lui-même son environnement Python au premier démarrage du serveur. Les détails repliés listent, sous **Ce que les agents utilisent**, Prime Agent, Python et Git Bash. Si des fichiers de Studio manquent, réinstallez Studio : vos conversations sont conservées.

**Git pour Windows** reste à installer séparément. Studio cherche Git Bash dans le réglage `shellPath` de Prime Agent, puis dans Git pour Windows, puis dans le `PATH`, sans le `bash.exe` de WSL. S’il manque, le lanceur propose son téléchargement, puis **Vérifier à nouveau**. **Plus tard : ouvrir le Studio** ouvre le Studio sans attendre.

`scripts/prepare-engine.mjs` télécharge les releases officielles de Prime Agent et de uv depuis GitHub et vérifie leurs empreintes SHA-256 épinglées avant de les décompresser. La construction du paquet les place dans `engine/`, à côté des fichiers du serveur. `PRIME_AGENT_CLI` peut désigner un autre Prime Agent 0.10 ou ultérieur ; sinon Studio utilise le sien, puis celui du `PATH`. La construction accepte Windows x64 avec Node 22.13 ou ultérieur.

**Redémarrer maintenant** arrête puis relance le serveur avec la version installée. L’identité du serveur doit être prouvée avant tout arrêt : marqueur, PID, instance, exécutable, arguments, génération et port Windows. Un marqueur absent peut être récupéré uniquement si ces preuves concordent ; un port ou un processus non vérifié n’est jamais arrêté. Si le moteur de la version installée manque, le serveur en cours continue. Les générations précédentes restent disponibles.

### Stockage du cache Python

Dans l’application Windows, ouvrez **Préférences → Système → Stockage** pour analyser `engine/cache/uv`. Les agents de plusieurs projets peuvent y conserver différentes versions d’un même paquet. L’analyse ne nettoie rien.

- La **taille apparente** additionne les fichiers. L’**espace occupé** ne compte qu’une fois chaque fichier physique. Le **gain estimé** exclut les données encore liées à des fichiers hors du cache. Les gains par paquet peuvent être inférieurs au total : les environnements temporaires et certains fichiers partagés ne sont attribués à aucun paquet.
- Sélectionnez les paquets à retirer du cache, puis confirmez. La sélection couvre toutes les versions en cache de chaque paquet, sans désinstaller les dépendances des projets. Le **vidage complet** inclut aussi les environnements temporaires de `uv`. Un prochain lancement peut nécessiter un téléchargement ou une reconstruction.
- Attendez la fin des agents et des tests MCP. Si le cache a changé, relancez l’analyse avant de confirmer à nouveau. Studio utilise sa propre copie vérifiée de `uv` et refuse le nettoyage si le dossier n’est pas sûr.

Les environnements installés hors du cache, les projets, les conversations, les pièces jointes et les réglages ne sont pas des cibles de cette opération.

## Port local — 4.4.5

L’application essaie le port mémorisé, ou **3088** au premier lancement. Si Windows réserve ce port (par exemple avec Hyper-V, WSL ou Docker), ou si une autre application l’utilise, Studio choisit un port disponible et le mémorise. Il n’est pas nécessaire de modifier les réservations réseau de Windows ni de lancer Studio en administrateur.

Dans **Préférences → Système**, le réglage du port local affiche l’adresse utilisée et permet de choisir un autre port. Le changement demande confirmation, arrête le serveur puis relance l’application. Si des agents sont actifs, une confirmation supplémentaire est nécessaire pour les interrompre. En cas d’échec du lancement, le lanceur propose aussi de changer le port.

Les projets et conversations sont conservés. Les préférences du navigateur et les brouillons stockés pour l’ancienne adresse peuvent ne plus être visibles, car le port fait partie de l’origine Web. Les ports d’accès distant restent indépendants et se règlent dans **Préférences → Accès distant → Options de connexion**.

La variable d’environnement `PRIME_STUDIO_DESKTOP_PORT` reste prioritaire : elle impose un port et désactive ce réglage ainsi que le repli automatique. Si vous l’avez définie comme contournement de l’issue #15, supprimez-la dans **Modifier les variables d’environnement pour votre compte**, quittez complètement Studio puis relancez-le depuis le menu Démarrer pour retrouver la sélection automatique.

## Chargement des conversations — 4.4.5

Le premier chargement crée un index léger des conversations dans les données locales du Studio. Cette première construction peut encore prendre du temps avec de gros historiques. Aux lancements suivants, seuls les fichiers modifiés sont relus ; ouvrir une conversation charge son historique, sans relire ceux des autres conversations. Les historiques restent la source de référence : un index absent ou invalide est reconstruit.

La liste des conversations s’affiche sans attendre la vérification du moteur ni le catalogue des modèles. L’envoi reste désactivé pendant leur chargement initial. Si la connexion initiale expire, Studio réessaie automatiquement, sans relancer l’application. Les étapes lentes ou bloquées sont datées dans `data/logs/server.log` sous le marqueur `[startup]`, avec leur durée, sans contenu de conversation ni identifiant secret.

## Fenêtre et arrière-plan

- **Fermer la fenêtre** la masque et conserve l’icône près de l’horloge. Les agents, le serveur et les accès mobiles continuent.
- **Panneau Agents :** Après cinq minutes de suivi sans nouvelle note de progression, une alerte apparaît sur la carte du sous-agent. Un clic ouvre son historique. L’alerte ne l’arrête pas et ne le relance pas.
- La fenêtre se rouvre là où vous l’avez laissée : même position, même taille, agrandie ou non, y compris après un redémarrage. Une fenêtre plus grande que son écran est réduite pour y tenir, et une fenêtre restée sur un écran débranché revient sur l’écran principal.
- **F11** affiche Studio en plein écran, puis revient à la fenêtre. Au prochain démarrage, la fenêtre habituelle revient.
- Un clic sur cette icône ou un nouveau lancement du raccourci retrouve la même fenêtre.
- Le menu de l’icône propose **Ouvrir le Studio**, **Préférences du Studio** et **Quitter l’application**. Quitter arrête d’abord le serveur Studio vérifié, puis ferme l’application. Une confirmation est demandée si des agents ou une opération travaillent. Si l’arrêt échoue, l’application reste ouverte et affiche la cause.
- Dans **Préférences → Système**, **Démarrer avec Windows** est désactivé par défaut. L’activer lance le Studio en arrière-plan à votre connexion, sans ouvrir sa fenêtre. Une erreur au démarrage en arrière-plan est journalisée sans ouvrir de fenêtre ; ouvrez le Studio pour accéder au secours.
- Les liens externes s’ouvrent dans votre navigateur habituel. Le LAN, Tailscale, HTTPS et la PWA mobile utilisent toujours le même serveur.

Au quotidien, la fenêtre principale affiche d’abord un état de connexion (« Votre espace se prépare »), puis ouvre le Studio : elle réutilise le serveur actif ou le démarre. Les réglages ne s’affichent qu’en cas de configuration nécessaire, d’erreur, ou d’ouverture explicite via `--settings` ou le menu. Avant un démarrage à froid, le lanceur vérifie que le moteur et Git Bash sont présents, sans les exécuter ; s’il en manque un, il le signale.

Pour retrouver un serveur arrêté, ouvrez **Préférences du Studio** depuis l’icône près de l’horloge, puis **Ouvrir le Studio** dans le secours natif. Ce bouton réutilise une instance existante et n’arrête pas les agents.

Un raccourci Windows peut utiliser l’argument `--settings` pour ouvrir directement les préférences ou le secours natif, y compris lorsqu’elle fonctionne déjà en arrière-plan.

## Espace modulable — 4.3.0

**Depuis la version 4.3.0, le mode est activé par défaut sur grand écran (plus de 1080 px).** Un choix déjà enregistré reste prioritaire. **Agencement → Espace modulable** permet de revenir au mode classique. Déplacez les onglets au centre d’une zone pour les regrouper, sur un bord pour créer une séparation, ou entre deux onglets pour les réordonner. Faites glisser les séparateurs pour redimensionner les panneaux. En demi-fenêtre, la barre d’outils modèle/effort garde une ligne lisible ; le glisser des séparateurs et les redimensionnements sont regroupés image par image.

- **Ajouter un onglet :** faites un clic droit sur un onglet. Sur écran tactile, faites un appui long ; au clavier, utilisez **Maj+F10** ou la touche Menu sur l’onglet. Le sélecteur de conversation permet de choisir un projet, une session existante, un brouillon rangé ou une conversation vide. Ajouter un outil rouvre son panneau principal si aucun exemplaire n’est affiché ; sinon, cela crée un nouvel exemplaire.
- **Conversations multiples :** jusqu’à seize panneaux de conversation peuvent être ouverts. Chaque panneau garde ses messages, son éditeur, ses contrôles de modèle, son brouillon et ses pièces jointes. Le bouton **Nouvelle conversation** et **Ctrl+N** ouvrent un onglet distinct en mode modulable. En mode classique ou mobile, ils utilisent la surface de conversation actuelle. Fermer un onglet ne supprime pas son contenu et n’arrête pas son exécution.
- **Outils multiples :** Roadmap, Session, Agents, Fichiers, Explorateur et Navigateur peuvent avoir plusieurs exemplaires, dans la limite de seize panneaux outils ouverts. Chaque exemplaire garde sa sélection, ses formulaires et ses dialogues. Les liens et les images d’une conversation inactive s’ouvrent au premier clic, sans devoir cliquer une seconde fois.
- **Verrouiller une cible :** le cadenas d’un onglet outil fixe sa conversation et son projet. Sans verrou, il suit la conversation active. Les données et les droits restent actualisés ; fermer la conversation source ne change pas la cible. Si celle-ci disparaît, le panneau indique qu’elle est indisponible, sans choisir une autre conversation. Déverrouiller reprend le suivi du focus. Les verrous sont conservés après rechargement.
- **Préférences :** elles s’ouvrent toujours dans leur propre fenêtre, au-dessus de vos onglets ou du Canvas. Le bouton **Préférences**, l’état de la synchronisation, **Mise à jour disponible** et l’icône près de l’horloge ouvrent la même fenêtre.
- **Déplacer ou fermer :** déplacez les onglets par glisser-déposer. Le menu de l’onglet permet aussi de le déplacer ou de séparer les panneaux. Un clic du milieu ferme l’onglet selon les mêmes règles que **Fermer**. **Fermer les autres** ne range que les frères du même groupe, sans toucher aux autres groupes ni aux brouillons. Les flèches redimensionnent un séparateur sélectionné ; Échap annule un déplacement.
- **Agencements :** l’icône **Agencement**, en haut à droite, montre chaque agencement en miniature. Cliquez pour l’appliquer : la conversation en cours garde une place, et celles qui n’en ont plus se rouvrent avec **Ajouter un onglet**. **Par défaut** remet la disposition d’origine. **Enregistrer l’agencement actuel** garde la vôtre sous un nom, sur cet appareil. Un agencement ne contient que les types, le nombre et la géométrie des panneaux, sans session, contenu, brouillon ni verrou. L’appliquer ne lance aucune exécution.

La disposition est conservée dans ce profil de navigateur. Sur une fenêtre étroite ou un mobile, le mode classique revient sans effacer la disposition desktop. Les fenêtres natives détachées sur plusieurs écrans ne sont pas incluses.

## Données et mises à jour

Les données se trouvent dans `%LOCALAPPDATA%\com.primeagent.studio` :

| Emplacement    | Contenu                                                                         |
| -------------- | ------------------------------------------------------------------------------- |
| `data`         | Projets, pièces jointes, PIN haché, configuration réseau et journaux du serveur |
| `.local`       | Python du moteur et fichiers que Studio lui prépare                             |
| `versions`     | Copies immuables des fichiers du serveur et de Node.js                          |
| `webview`      | Préférences visuelles et stockage de la fenêtre                                 |
| `desktop.json` | Préférences du lanceur et installation à reprendre                              |

Une mise à jour installe la nouvelle application et prépare une nouvelle copie du serveur. **Préférences → Mise à jour** distingue la version de l’application installée de celle du serveur actif.

Après un démarrage réussi du serveur, Studio conserve dans `versions` la copie active et celle du démarrage précédent. Le nettoyage s’effectue en arrière-plan. Une ancienne copie encore utilisée, non reconnue ou contenant un lien est conservée. Ce nettoyage ne vise ni les conversations, ni les pièces jointes, ni les réglages, ni le cache Python.

**Passage à la version 3.0.0 :** si l’ancien serveur reste actif après l’installation, le Studio affiche encore sa version et ses fonctions. Attendez la fin des agents, puis utilisez **Préférences → Mise à jour → Redémarrer le serveur** dans l’application Windows pour charger la V3. La [navigation par projets dépliables](navigation.md) et les [connaissances du projet](knowledge.md) deviennent alors disponibles ; les nouvelles exécutions et leurs sous-agents reçoivent les outils de recherche et de lecture de l’historique.

**Mise à jour depuis une version 5.x :** vos réglages, vos comptes, vos connexions MCP et vos conversations sont conservés. Vous pouvez revenir à la version précédente jusqu’à la mise à jour suivante.

Dans le Studio, ouvrez **Préférences → Mise à jour**. Trois actions ont un rôle distinct :

- **Vérifier les mises à jour** recherche une nouvelle version, sans installation.
- **Mettre à jour Studio** demande confirmation, télécharge le fichier, vérifie sa signature puis relance l’application. Le serveur redémarre s’il est libre ; des agents encore actifs demandent une confirmation supplémentaire.
- **Redémarrer maintenant** arrête complètement le serveur puis le relance avec les fichiers déjà installés. La confirmation décrit l’effet sur les agents et les appareils connectés.

Pour inclure les prereleases, activez l’option bêta dans ce panneau, puis cliquez sur **Vérifier les mises à jour**. Cette option est désactivée par défaut et son choix est mémorisé dans cette interface locale. Elle recherche les versions stables et les bêtas publiées, sans proposer de version plus ancienne. Changer l’option efface le résultat précédent ; cela ne lance ni recherche, ni téléchargement, ni installation. La confirmation et la vérification de signature restent obligatoires. Cette option est réservée à l’application Windows locale, pas à l’accès distant.

Le panneau peut être fermé puis rouvert sans perdre l’opération. Les étapes, octets reçus, taille totale connue, pourcentage réel, temps écoulé et erreurs sont conservés. Un téléchargement peut être annulé. Un redémarrage demandé pendant un travail interruptible attend son arrêt effectif avant de toucher au serveur. La prise en charge par l’installateur n’est pas annulable et sa raison est affichée.

L’application et le serveur actifs ont des versions distinctes, consultables dans les détails techniques. Une différence appelle un redémarrage, pas une fausse réussite. Si le serveur ne répond plus ou utilise une interface ancienne, les mêmes contrôles de récupération s’ouvrent dans la fenêtre principale, jamais dans une seconde fenêtre native. Depuis un navigateur ou un téléphone, les versions et les nouveautés restent consultables. Une demande distante d’installation exige un accès en écriture, l’application Windows active et un serveur sans agent actif ; ces conditions sont revérifiées sur le PC.

Les liens web, y compris la connexion Codex, s’ouvrent dans le navigateur habituel. Le dépôt de fichiers utilise directement le compositeur HTML ; aucune passerelle de fichiers supplémentaire n’est nécessaire. La passerelle de composants est limitée à la fenêtre principale de l’application, sur son origine locale exacte, ou au lanceur natif. Elle lit seulement l’état : la page ne fournit aucun chemin, exécutable ou URL. Le navigateur, les autres ports et les pages LAN ne reçoivent pas ces droits.

Une erreur réseau, un catalogue absent ou une signature invalide ne sont jamais présentés comme « à jour ». Vous pouvez réessayer ; les détails techniques sont dans `desktop-update-error.log`, dans le dossier de données. Le catalogue devient disponible lors de la première release contenant `latest.json`. Le Studio vérifie aussi automatiquement 10 secondes après le démarrage, puis toutes les 30 minutes, sur le canal choisi (stable, ou bêta si les préversions sont activées). Cette vérification ne télécharge et n’installe rien. Si une version est disponible, **Mise à jour disponible** s’affiche en bas à gauche, à côté de **Préférences** : ce bouton ouvre **Préférences → Mises à jour**. Les erreurs de cette vérification automatique restent silencieuses. Changer de canal masque le bouton jusqu’à la prochaine vérification.

Les mises à jour portent une signature cryptographique Tauri. Les installateurs ne possèdent pas encore de signature Windows Authenticode : celle-ci demande un certificat Windows distinct.

## Construire et vérifier

`npm run test:components` vérifie la version de Node acceptée, la recherche de Git Bash et l’état des composants, puis, dans un navigateur et sans application réelle, l’écran du lanceur et le panneau de mise à jour en FR/EN. `npm run test:native`, après `npm run setup:runtime`, fait tourner le vrai moteur avec des modèles locaux simulés, sans compte ni modèle payant.

Ces contrôles ne remplacent pas un essai du binaire Tauri empaqueté, en FR/EN, sur une VM Windows x64 vierge. Cette étape nécessite Rust/MSVC et WebView2. Vérifiez notamment Git Bash absent et le redémarrage différé pendant une session active.

Sur Windows, installez les outils Rust/MSVC et les prérequis de développement [Tauri 2](https://v2.tauri.app/start/prerequisites/), puis :

```powershell
npm ci
npm run desktop:build
```

L’installateur se trouve dans `src-tauri/target/release/bundle/nsis`. `npm run desktop:dev` prépare les ressources et lance la version de développement. `npm run desktop:icons` régénère les icônes depuis le SVG ; l’image 256 px doit rester en tête du fichier ICO utilisé par Tauri.

La construction vérifie les références des modules, workers et assistants natifs avant de créer l’installateur. `npm run test:desktop-runtime` fait répondre le paquet préparé dans `.desktop-build` à des modèles locaux simulés, avec son Node, son moteur, uv et Python, dans des dossiers isolés : skills, prompts, commandes de session, commandes laissées en cours et conversations avec Claude.

`npm run test:desktop` vérifie le binaire debug préalablement compilé : ressources extraites par l’exécutable, messages et Python du moteur avec un modèle HTTP local simulé, API des fournisseurs et commandes, réutilisation d’un serveur avec un agent simulé actif, démarrage réel du serveur inclus, instance unique et survie du serveur à la fermeture du processus Tauri. Passez le chemin du binaire après `--` pour tester une autre compilation. `npm run test:desktop-ui` vérifie les adaptations de présentation dans Chrome/Edge. Les tests ne lancent aucun appel payant à un modèle.

Pour les tests isolés, `PRIME_STUDIO_DESKTOP_DATA_ROOT` et `PRIME_STUDIO_DESKTOP_PORT` changent respectivement le dossier de données et le port. Ne les définissez pas pour un usage normal. Le VBS reste disponible pour les installations depuis les sources.

`npm run test:desktop-folder-picker` vérifie le vrai sélecteur Windows, son rattachement à la fenêtre Tauri, la sélection et l’annulation. Compilez d’abord avec `node scripts/build-desktop.mjs --debug --no-bundle --config test/fixtures/desktop-picker/tauri.conf.json`, puis définissez `PRIME_STUDIO_TEST_EXE` sur le chemin absolu du binaire obtenu. Le test refuse l’identité de production, utilise des dossiers et un port temporaires et ne ferme que son propre processus.

`npm run test:desktop-updates` et `npm run test:settings-updates` vérifient les deux panneaux en français et anglais. `npm run test:desktop-lifecycle` valide un vrai redémarrage Tauri avec serveur occupé, confirmation, conservation des données et activation de la version installée. `cargo test --manifest-path src-tauri/Cargo.toml --locked` teste le véritable client de mise à jour contre un serveur local : signature valide, fichier altéré, versions égales/antérieures et catalogue invalide. Les tests n’exécutent aucun installateur.

Pour les tests natifs en parallèle de votre application, compilez une identité de test distincte : `$env:TAURI_CONFIG = '{"identifier":"com.primeagent.studio.interaction-test"}'`, puis `cargo build --manifest-path src-tauri/Cargo.toml --locked`. Retirez ensuite la variable (`Remove-Item Env:TAURI_CONFIG`) avant une compilation de distribution. `npm run test:desktop-interactions` teste les liens web et OAuth synthétiques, les pièces jointes, le presse-papiers, l’export et les permissions dans le véritable WebView2. Il ouvre des onglets de test dans le navigateur habituel, sans connexion à un compte.

## Préparer une release avec mise à jour

La clé privée de signature reste hors du dépôt, dans `%USERPROFILE%\.tauri\prime-agent-studio.key` sur le poste de publication. Sauvegardez-la dans un emplacement sûr : les applications installées font confiance à sa clé publique intégrée et une nouvelle clé incompatible empêcherait leurs mises à jour. `desktop:build` utilise cette clé locale ou `TAURI_SIGNING_PRIVATE_KEY` (chemin ou contenu) et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Sans clé, `npm run desktop:build -- --no-bundle` permet de compiler seulement l’exécutable.

Après la compilation signée, lancez `npm run desktop:manifest -- chemin/notes.md` (notes facultatives). `.local/desktop-release/v<version>` contient les trois fichiers à joindre ensemble à la release `v<version>` : l’installateur au nom sans espaces, sa signature `.sig` et le catalogue `latest.json` pour une version stable, ou `beta.json` pour une version `-beta.N`. Une bêta doit être publiée comme prerelease, sans remplacer la dernière release stable. Ne renommez pas l’installateur après cette étape : le catalogue contient son URL exacte.

Le workflow GitHub **Windows desktop release** se lance manuellement avec un tag stable ou bêta existant, correspondant à la version de `package.json`. Il teste, compile, signe et prépare une **release brouillon** avec ces trois fichiers. Configurez les secrets du dépôt `TAURI_SIGNING_PRIVATE_KEY` et, si la clé est chiffrée, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Il refuse de remplacer une release déjà publiée. Le workflow ne signe jamais un installateur téléversé manuellement : il reconstruit toujours l'installateur depuis le tag avant de le signer. Relancez **Windows desktop release** avec le même tag pour régénérer un brouillon existant. Relisez le brouillon avant publication. Une version stable peut devenir la dernière release stable ; une bêta doit rester une prerelease. Ne publiez pas une release sans son catalogue et son installateur.

### Navigateur de conversation sous Windows

L’application Windows appairée affiche la page directement avec WebView2, sans diffuser d’images en continu. Seule la fenêtre principale peut positionner ce volet. Les pages visitées n’ont pas accès aux commandes du Studio. Le contrôle par l’agent bloque la saisie physique dans la page.

Le navigateur de l’application Windows fonctionne uniquement en mode natif. Si le volet ne peut pas s’ouvrir, il affiche la raison et le bouton **Réessayer**. Les outils de l’agent ne lancent pas de navigateur de secours. Un téléphone ou une tablette en contrôle complet [affiche la page de l’application](pwa.md#le-navigateur-du-pc-sur-lappareil), même réduite ; en lecture seule, le volet indique que le navigateur s’affiche sur l’ordinateur.

L’historique, la position de défilement et les champs saisis sont conservés dans la page pendant la session. Au-delà de 16 pages ouvertes en tout, le navigateur peut fermer les pages d’une conversation masquée peu utilisée. Ses onglets et leurs adresses restent affichés. **Rouvrir** charge une nouvelle page : les champs de l’ancienne ne sont pas restaurés. Fermer un onglet de page (et non le panneau Navigateur), archiver la conversation, retirer le projet ou quitter Studio libère aussi les pages concernées.

### Vérifier le démarrage natif

Un test HTTP direct ne valide pas la transition du lanceur Tauri vers le serveur. Le test ci-dessous démarre un WebView2 avec une identité distincte, des données et un serveur temporaires. Il vérifie la navigation initiale, le chargement du Studio, le blocage du retour au lanceur et le maintien du rejet des requêtes externes. Il refuse un exécutable d’identité production et n’installe rien.

```powershell
npm run desktop:build -- --debug --no-bundle --config test/fixtures/desktop-startup-tauri.json
$env:PRIME_STUDIO_TEST_EXE = (Resolve-Path src-tauri/target/debug/prime-agent-studio.exe).Path
npm run test:desktop-startup
Remove-Item Env:PRIME_STUDIO_TEST_EXE
```

La configuration de test ne doit jamais être passée au build de distribution.
