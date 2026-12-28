# Projets et conversations

[English](en/navigation.md) · **Français** · [← Retour au README](../README.fr.md)

Depuis la version 3.0.0, les conversations apparaissent directement sous leur projet dépliable dans la barre latérale, avec les projets épinglés regroupés en tête.

## Ouvrir et replier

- Le chevron à gauche du projet déplie ou replie ses conversations. Il est utilisable au clavier avec **Entrée** ou **Espace**. Ce geste conserve la conversation active, son brouillon et les agents en cours.
- Sur ordinateur, le nom du projet ouvre sa vue d’ensemble. Sur téléphone, il déplie ou replie ses conversations en gardant le volet ouvert, comme le chevron. Une conversation s’ouvre en touchant son titre ; le volet se referme alors pour lui laisser la place.
- Ouvrir une conversation affiche d’abord ses derniers messages, puis les pages antérieures se chargent en remontant, par blocs de 80 messages, ou avec le bouton **Charger les messages précédents** en haut. Si la première page ne remplit pas l’écran, la page antérieure suivante est chargée automatiquement. L’historique enregistré n’est pas modifié.
- Un projet déplié affiche d’abord cinq conversations, avec les sessions épinglées en premier puis les plus récentes. **Afficher plus** en ajoute cinq. **Afficher moins** revient à la première page. La conversation sélectionnée reste visible même si elle est plus ancienne.
- Le choix des projets ouverts ou repliés est enregistré dans ce navigateur. Quand la conversation active change ailleurs (onglet, Canvas, menu Alt), la barre latérale déplie son projet, défile jusqu’à elle et la met brièvement en évidence.

## Naviguer rapidement avec Alt

Maintenez **Alt** pour afficher le menu radial au-dessus de l’espace de travail, y compris des fenêtres de dialogue ouvertes. Il contient jusqu’à six conversations non archivées, choisies selon leur dernière activité tous projets confondus, puis triées par titre. Les noms des projets apparaissent en gras avec leur couleur.

Le menu utilise les mêmes indicateurs en direct que la barre latérale : vert pour un agent en cours, bleu pour une réponse non lue et un point d’interrogation pour une question en attente.

Survolez une portion ou appuyez sur **1 à 6 au pavé numérique**, puis relâchez **Alt** pour ouvrir la conversation sélectionnée. La rangée de chiffres fonctionne aussi. Revenir au centre ou appuyer sur **Échap** annule. Relâcher Alt sans sélection ne fait rien. Quitter la fenêtre annule le menu ; **Alt+Tab**, **Alt+F4** et **AltGr** gardent leur comportement habituel. Le changement utilise la navigation normale et conserve les brouillons et les agents en cours.

## Rechercher et retrouver une archive

La recherche en haut de la barre filtre les titres de conversation, les noms de projet et leurs chemins. Les projets contenant des résultats se déplient pendant la recherche ; effacer le texte rétablit leur présentation habituelle. L’icône d’archive à côté du titre **Espace de travail** affiche les conversations archivées, toujours regroupées par projet.

Le point vert signale une exécution en cours. Le point bleu signale une réponse terminée non lue. Ces indicateurs apparaissent sur le projet et sur la conversation concernée ; le vert est prioritaire. L’état de lecture est partagé entre appareils.

## Organiser les projets

Glissez le nom du projet à la souris pour changer sa position. Sur écran tactile, utilisez l’icône du dossier. Le défilement reste disponible sur le reste de la liste. Au clavier, la poignée se déplace avec **Flèche haut** et **Flèche bas** ; **Échap** annule un glissement en cours.

L’ordre est enregistré sur le serveur et partagé entre appareils. Chaque projet reste dans son groupe épinglé ou non épinglé. La réorganisation est suspendue pendant une recherche, dans les archives et en accès distant en consultation.

Les bandeaux **Épinglés**, **Projets** et ceux des catégories indiquent le nombre de projets. Cliquez sur un bandeau (ou appuyez sur Entrée lorsqu’il a le focus) pour replier sa section sur cet appareil. Les nouveaux projets sont épinglés en tête, avec la couleur choisie à la création. Le menu projet propose aussi une couleur personnalisée. Un trait de la couleur du projet relie ses conversations visibles. Dans Apparence, projets et conversations ont chacun leur tri : manuel, activité au démarrage ou dernier envoi. Les tris automatiques ne modifient pas l’ordre manuel.

Le menu **⋯** du projet, également accessible par clic droit, donne accès aux [connaissances du projet](knowledge.md). Les actions de modification sont masquées en accès distant en consultation.

Chaque conversation dispose aussi d’un menu **⋯** pour la renommer, l’épingler ou la désépingler, l’archiver ou la restaurer et l’exporter en Markdown. Sur ordinateur, un clic droit sur sa ligne ouvre ce même menu. Ce menu est masqué en accès distant en consultation.

Utilisez **Marquer comme non lu** dans ce menu pour marquer la dernière réponse terminée non lue sur tous les appareils. Si la conversation est ouverte, Studio revient à la vue d’ensemble du projet et conserve son brouillon pour éviter une relecture immédiate. Rouvrir la conversation marque la réponse visible comme lue. Les conversations vides ne changent pas.

Les couleurs des projets teintent aussi leurs épingles et celles des conversations épinglées inactives. Les anciennes couleurs pastel utilisent automatiquement la nuance vive correspondante. Les projets sans couleur restent neutres ; les indicateurs d’exécution, de réponse non lue et de question gardent leur priorité.

## Tags et catégories

Dans **Préférences → Tags et catégories**, créez deux listes indépendantes. Chaque libellé accepte l’une des cinq couleurs ou une couleur personnalisée. Utilisez **+ Ajouter** pour créer un libellé, le crayon **Modifier** pour changer son nom ou sa couleur, et la corbeille **Supprimer** pour le retirer après confirmation.

- **Conversations** : clic droit (ou **…**) → **Tags**. Cochez autant de tags que nécessaire sans fermer le menu. Ils apparaissent sous le titre. Supprimer un tag le retire de toutes les conversations.
- **Projets** : déposez un projet sur une catégorie en haut de la liste (sur écran tactile, faites-le glisser par son icône de dossier). Le menu **… → Catégorie** propose la même affectation. Un projet appartient à une seule catégorie ; **Aucune** ou la suppression de sa catégorie le remet dans sa section habituelle, sans modifier son épinglage.
- Les libellés, les couleurs et les affectations sont enregistrés sur le serveur et suivent la synchronisation entre PC pour les projets inclus. L’ouverture des catégories est propre à chaque appareil. En consultation, le classement reste visible mais n’est pas modifiable.

## Ouvrir un explorateur filtré

Dans l’espace modulable, faites un clic droit sur un onglet puis **Ajouter un onglet → Explorateur**. Ouvrez-en un deuxième pour comparer deux listes. Choisissez des **Catégories** pour garder les projets correspondants, puis des **Tags** pour ne voir que les conversations correspondantes. Un projet sans conversation correspondante disparaît quand les tags sont filtrés.

Sans case cochée, le filtre n’exclut rien. **Sans catégorie** et **Sans tag** ciblent les éléments non classés. **Au moins un** accepte une conversation portant l’un des tags cochés ; **Tous** exige chaque choix. Les filtres sont conservés par onglet sur cet appareil. Cliquez pour naviguer, ou utilisez le même menu contextuel que dans la barre latérale. Pour réordonner les éléments ou parcourir les archives, utilisez la barre latérale, qui reste aussi le navigateur du mode classique.

## Importer et exporter des conversations (.pastudio)

![Importer des conversations dans le projet fictif Atelier.](screenshots/desktop-project-import.png)

Le format `.pastudio` (v1) transfère des conversations complètes vers un autre projet existant. L’archive peut être transférée sur un autre PC. L’export et l’import sont disponibles sur le PC hôte et depuis un navigateur distant authentifié en contrôle complet (LAN/Tailscale/PWA), mais pas en mode consultation.

- Contenu transféré : conversations complètes avec leurs sous-agents, ainsi que la Roadmap du projet. Les fichiers du projet, les réglages, les clés des fournisseurs, les mémoires et le moteur ne sont jamais inclus.
- Import additif : les conversations importées s'ajoutent au projet cible sans rien effacer. Réimporter la même archive est détecté et ignoré ; si la source a changé depuis, de nouvelles copies sont créées, jamais de fusion.
- À la reprise d'une conversation importée, aucun choix manuel n'est requis : le modèle d'origine est repris s'il est configuré et disponible sur la destination, sinon le modèle par défaut configuré de la destination est utilisé (jamais un ancien fournisseur indisponible). L'historique conserve la trace des modèles d'origine sans modifier les réglages effectifs. Si aucun modèle utilisable n'est configuré, un choix explicite est demandé avant l'exécution.
- Les conversations importées arrivent déjà lues (pas de point bleu) ; le badge « Importée » disparaît à la première ouverture ou après 3 minutes, sur tous les appareils. Aucune bannière jaune ne bloque la reprise.
- Les historiques peuvent contenir des secrets (clés collées, sorties d'outils) : vérifiez le contenu avant de partager une archive.
- Les chemins externes cités dans un historique sont conservés tels quels comme témoignage ; seules les nouvelles exécutions utilisent le dossier du projet de destination.
- Aucun processus en cours n'est migré : seuls les historiques sont transférés.
- Un import interrompu reste en attente : prévisualisez-le et relancez-le sans rien réinstaller.
- Limite d’archive : 128 Mio compressés assortis côté serveur et interface (256 Mio non compressés au total, 128 Mio par entrée) ; une archive de plus de 64 Mio demande la version 3.4.1 des deux côtés.

## Worktrees Git

Un **worktree Git** fournit un checkout et une branche dédiés, rattachés au dépôt du projet. Le mode habituel continue à travailler dans le dossier du projet. L’isolation est un choix explicite, pas un changement des conversations existantes.

### Créer et travailler

Dans **Fichiers → Worktrees**, ouvrez **Nouveau worktree**, choisissez le mode **Worktree** et donnez-lui un nom. La conversation reste rattachée au projet d’origine. L’agent et l’explorateur de fichiers utilisent le dossier du worktree. La liste **Worktrees conservés** permet de reprendre un worktree, même si aucune conversation n’y a encore démarré.

Le projet doit être un dépôt Git avec au moins un commit et une branche active. Le dossier isolé démarre depuis le commit courant. Les modifications non commitées du projet restent dans le dossier d’origine ; elles ne sont ni copiées, ni remisées, ni supprimées.

La branche et le chemin effectif permettent de vérifier où l’agent travaille. Ses sous-agents partagent ce dossier par défaut. Les dépendances, fichiers ignorés et secrets locaux ne sont pas copiés automatiquement. Préparez l’environnement si nécessaire avant de lancer les tests.

### Diff et merge

La vue du diff présente les fichiers et un diff borné. Les fichiers non suivis sont signalés par leur nom, sans lecture automatique de leur contenu. Une sortie trop volumineuse est indiquée comme tronquée.

Le merge demande une confirmation. Pour cette première version, les changements de la tâche doivent être commités, le dossier cible doit être propre et sa branche doit permettre une avance rapide (**fast-forward**). Une cible modifiée, une branche divergente ou un agent actif bloque le merge direct. **Préparer le merge avec l’agent** permet de demander à l’agent de préparer les commits, résoudre les conflits dans le dossier isolé et relancer les contrôles. Le dossier principal reste inchangé pendant cette préparation ; le merge final exige toujours votre confirmation. L’agent vous demande un choix si le conflit porte sur le comportement souhaité. Aucun commit global, push, stash ou reset n’est effectué automatiquement.

### Conserver ou supprimer

Vous pouvez conserver le dossier pour reprendre la tâche plus tard. La suppression d’un worktree géré demande une confirmation supplémentaire s’il contient du travail non mergé ou non commité. La branche Git est conservée ; les modifications non commitées supprimées ne sont pas sauvegardées par cette branche.

Les actions de gestion sont disponibles sur le PC et depuis un appareil distant authentifié en contrôle complet, mais pas en mode consultation. Un worktree n’est **pas une sandbox** : les processus, ports, bases de données et services externes restent partagés. Les projets utilisant des filtres Git exécutables ne sont pas pris en charge par cette V1.

## Onglet Navigateur

Dans l’espace modulable, faites un clic droit sur un onglet puis choisissez **Ajouter un onglet → Navigateur**. En mode classique, choisissez **Navigateur** dans le panneau **Espace de travail**. Sur [un téléphone ou une tablette](pwa.md#le-navigateur-du-pc-sur-lappareil), ce panneau montre la page du PC. Activez l’icône **Navigateur** sous le champ de message pour autoriser les outils web de l’agent ; ouvrir le panneau seul ne les autorise pas. Voir [le profil isolé et les autorisations](computer-use.md). Sur un serveur, voir [ce qui change](docker.md#le-navigateur).

- Sans verrou, le panneau suit la conversation active. Utilisez son cadenas pour le fixer sur une conversation et ouvrez un autre Navigateur pour en consulter une deuxième. Une même page native ne s’affiche pas deux fois : **Afficher ici** la déplace vers le panneau choisi.
- Quand l’agent ouvre une page dans la conversation active, Studio affiche le Navigateur. Fermez l’onglet du dock pour masquer le panneau ; ses pages restent ouvertes. Studio respecte cette fermeture jusqu’à ce que vous rouvriez un Navigateur pour cette conversation. Une conversation en arrière-plan ne prend pas le focus.
- Un clic droit sur un lien d’une conversation, ou un appui long sur un appareil Android, propose trois actions. **Ouvrir le lien** utilise le navigateur de votre appareil. **Ouvrir dans le navigateur intégré** ouvre la page ici, dans un nouvel onglet. **Copier l’adresse du lien** la met dans le presse-papiers. Dans le navigateur intégré, vous avez la main tout de suite, et l’agent reprend la page seul quand il en a besoin. S’il s’en sert déjà pendant son tour, il la garde : utilisez **Prendre la main**. Ce choix manque là où Studio ne montre pas ses pages : en lecture seule, dans un navigateur web du PC et sur un lien d’une boîte de dialogue.
- Saisissez `google.com` pour ouvrir `https://google.com`. Pour `localhost`, une adresse IPv4 privée, `127.0.0.1`, `[::1]`, un nom en `.local` ou `.localhost`, ou un hôte avec port, Studio utilise HTTP. Vous pouvez préciser `http://` ou `https://`. Le champ n’effectue pas de recherche.
- Pour une page HTML de votre PC, saisissez `file:///C:/dossier/page.html` ou collez son chemin Windows, avec ou sans guillemets. Ses fichiers voisins se chargent aussi. Seuls les lecteurs avec une lettre sont acceptés : ni partage réseau (`\\serveur\…`), ni raccourci `.lnk`. Voir [les limites des pages locales](computer-use.md#pages-html-de-votre-pc).
- Chaque conversation garde ses onglets de page. **+** en ouvre un ; **×** ou un clic du milieu ferme uniquement cette page. Les flèches changent de page. Dans la barre du navigateur ou la page native, **Ctrl+T** ouvre une page et **Ctrl+W** ferme la page active. **Ctrl+Tab** ou **Ctrl+Page suiv.** passe à la page suivante ; **Ctrl+Maj+Tab** ou **Ctrl+Page préc.** revient à la précédente. Lorsque vous avez la main, **Alt+←** / **Alt+→**, les touches de navigation du clavier et les boutons latéraux de la souris parcourent l’historique de la page. Ces raccourcis sont locaux au Navigateur.
- Une page peut demander la caméra, le micro, la position ou un autre accès : vous répondez en haut du volet, et le cadenas à gauche de l’adresse montre vos choix. Vous pouvez aussi joindre des fichiers à une page et télécharger. Voir [les accès d’une page](computer-use.md#caméra-micro-position-et-autres-accès) et [les fichiers](computer-use.md#envoyer-et-télécharger-des-fichiers).
- Dans l’application Windows, le bouton à droite des onglets de page compte les conversations dont le navigateur est encore ouvert, tous projets confondus. Des barres de son signalent une autre conversation audible. Ouvrez la liste pour voir la page active, le nombre d’onglets et où le navigateur est affiché. Sélectionnez une conversation pour la mettre au premier plan et afficher sa page ici, même si ce panneau était verrouillé sur une autre conversation. Les actions de la ligne coupent ou rétablissent le son de toutes ses pages, ou les ferment ensemble. Masquer un panneau ne coupe pas le son. Une conversation sans page en mémoire disparaît de la liste.
- Sur le bureau Windows appairé, la vue native est utilisée par défaut. Dans ce mode, un menu ou une boîte de dialogue peut figer temporairement la page. Fermez la dernière fenêtre superposée pour retrouver la page interactive.
- **Sélectionner un élément** prépare une fiche sans cliquer sur le site, que vous ayez la main ou non. Cliquez sur l’élément ou utilisez les flèches puis Entrée ; Échap annule. Le bouton **Références** affiche les raccourcis du dernier instantané.
- Dans le brouillon, ouvrez la vignette (clic ou Entrée) pour vérifier le contenu avant envoi. Le bouton × la retire. Vous pouvez joindre jusqu’à **quatre fiches**. Chacune décrit l’élément au moment du choix : rôle et nom, texte visible court, taille en pixels CSS, couleurs, police, coins, titre et adresse de page sans paramètres ni fragment. Le repère CSS est une indication ; la référence d’action peut expirer et n’accorde aucun droit.
- L’image PNG montre uniquement la zone visible recadrée, même si l’élément dépasse le volet. Les champs de formulaire n’envoient pas leur valeur ; les zones protégées restent sans image. Avec un modèle sans vision, seul le texte est envoyé. À défaut de capture, Studio conserve une référence textuelle. Le texte provenant du site est signalé au modèle comme une donnée non fiable.
- **Prendre la main** suspend les actions de l’agent sur la page. Cliquez, saisissez ou faites défiler dans le volet ; **Rendre la main** permet à l’agent de continuer. En lecture seule, vous pouvez regarder mais pas agir.

## Images et pièces jointes

Deux boutons distincts accompagnent le champ de saisie : **Photo** ouvre le sélecteur d’images du téléphone ou du PC ; **Pièce jointe** accepte tout type de fichier. Vous pouvez aussi **glisser-déposer** les fichiers dans la conversation, ou **coller** les images et documents que le navigateur reçoit du presse-papiers. Le collage de texte habituel reste disponible.

Les aperçus permettent de retirer une pièce avant l’envoi. Les pièces du brouillon restent dans ce navigateur après un rechargement. Vous pouvez les envoyer seules, avec une consigne, en **Réorienter** ou **À la suite**. Dans la conversation, cliquez sur une image pour l’agrandir ou sur un fichier pour le télécharger.

![Pièces jointes sur PC : image et document dans la conversation, aperçus du brouillon et boutons Photo et Pièce jointe distincts.](screenshots/desktop-attachments.png)

Les images **PNG, JPEG, GIF et WebP** sont transmises au moteur avec leurs pixels ; choisissez un modèle compatible avec les images. Les autres fichiers sont conservés sur le PC et leur chemin est transmis à Prime Agent pour ses outils. Les autres formats d’image peuvent être joints comme fichiers.

| Par message | Nombre maximal | Taille par pièce | Taille cumulée |
| ----------- | -------------- | ---------------- | -------------- |
| Images      | 4              | 4 Mo             | 8 Mo           |
| Fichiers    | 8              | 10 Mo            | 20 Mo          |

Vous pouvez combiner images et fichiers, dans la limite de **8 pièces jointes au total**. Ces fonctions sont aussi disponibles sur le téléphone, en Wi-Fi ou via Tailscale. Les fichiers envoyés sont conservés sur le PC ; les brouillons appartiennent au navigateur dans lequel vous les préparez.
