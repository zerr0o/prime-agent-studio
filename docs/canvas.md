# Mode Canvas

[English](en/canvas.md) · **Français** · [← Retour au README](../README.fr.md)

Le mode Canvas pose vos conversations sur une grande surface, groupées par projet. On passe de la vue d’ensemble à une conversation en zoomant. Le mode Fenêtres (onglets et panneaux) reste disponible et ne change pas.

Il fonctionne aussi dans la [PWA](pwa.md), sur [téléphone et tablette](#sur-téléphone-et-tablette), avec la même disposition que sur le PC.

## Passer d’un mode à l’autre

Le bouton **Canvas** est en haut à droite. Il devient **Fenêtres** dans le Canvas et reste au même endroit. Les conversations visibles des deux côtés glissent vers leur place en 250 ms. Toute action interrompt l’animation. Elle est absente si le système réduit les animations.

- À la première ouverture, le Canvas reprend les conversations ouvertes en onglets.
- Ensuite, chaque mode garde sa disposition. Ouvrir, fermer ou déplacer dans l’un ne change pas l’autre.
- La conversation active est commune. Au retour en mode Fenêtres, elle s’affiche dans un onglet, dans la limite habituelle de 16.

## Ajouter et ranger

| Action | Effet |
| --- | --- |
| Clic sur une conversation dans la barre latérale | L’ajoute près des autres de son projet, ou la rejoint si elle est déjà là |
| Glisser une conversation depuis la barre latérale | La pose à l’endroit choisi |
| Clic droit sur le fond ou dans un cadre | Nouvelle conversation, conversation existante ou outil, à l’endroit du clic |
| Glisser l’en-tête de la fenêtre sélectionnée | La déplace ; elle reste dans son projet |
| Glisser le titre d’un projet | Déplace tout le projet |
| Glisser un bord ou un coin | Redimensionne la fenêtre |
| × dans l’en-tête d’une fenêtre | La retire du Canvas ; la conversation est conservée |

Le cadre d’un projet suit ses fenêtres. Le clic droit sur son titre, ou sur l’en-tête d’une conversation, ouvre les menus habituels.

## Se déplacer

| Action | Effet |
| --- | --- |
| Glisser le fond ou une fenêtre non sélectionnée, ou bouton central partout | Déplace la vue |
| Clic sur une fenêtre, n’importe où | La sélectionne : son contour s’allume. Une conversation devient active, prête à écrire |
| Clic, molette ou sélection de texte dans la fenêtre sélectionnée | Agit directement dedans |
| Molette partout ailleurs | Zoome autour du pointeur |
| Clic à côté des fenêtres | N’en laisse aucune sélectionnée |
| **Ctrl** + molette, ou pincement | Zoome partout |
| **Ctrl** maintenu en bougeant la souris | Joystick : la vue recule à 40 % et avance dans cette direction, plus vite quand la souris s’éloigne. Relâcher avec l’anneau sur une fenêtre l’ouvre ; sinon, le zoom d’avant revient |
| **Ctrl + F** | Cherche dans la conversation active. La vue la rejoint si elle est trop loin |
| Double-clic sur une autre fenêtre, ou sur l’en-tête | La centre à 100 %, ou un peu moins si elle dépasse l’écran. Un second double-clic revient à la vue précédente |
| Double-clic sur un projet | Cadre ses fenêtres |

En bas à droite : zoom, taille réelle, **Tout afficher** et cadrage précédent. En haut à droite, **Zoom auto** choisit si la vue vient à la fenêtre que vous sélectionnez, ou reste où elle est. Ce choix est propre à chaque appareil.

Au clavier : flèches pour se déplacer, **+** et **-** pour zoomer, **0** pour 100 %, **1** pour tout afficher, **Échap** pour revenir. Sur une fenêtre : **Entrée** l’ouvre, **Maj** + flèches la déplace, **Suppr** la retire, **Maj + F10** ouvre le menu.

Ces règles sont les mêmes pour toutes les fenêtres et à tous les zooms. Le clic qui sélectionne ne fait rien d’autre : aucun bouton n’est activé par erreur. La vue bouge seulement si la fenêtre dépasse de l’écran, juste assez pour la montrer entière. Une fenêtre non sélectionnée ne bouge jamais : la glisser déplace la vue, comme au doigt. Pour déplacer une fenêtre, sélectionnez-la, puis prenez-la par son en-tête.

Des points discrets en arrière-plan rendent les déplacements visibles et s’écartent autour de la souris. Ils sont dessinés par la carte graphique. Pour les masquer : **Préférences → Apparence → Points en arrière-plan du Canvas**.

## Sur téléphone et tablette

Le bouton du Canvas est en haut à droite. Dans le Canvas, le menu latéral reste accessible en haut à gauche sur téléphone.

| Geste | Effet |
| --- | --- |
| Toucher une fenêtre | La sélectionne et l’affiche à une taille lisible. Le clavier s’ouvre seulement si vous touchez un champ |
| Glisser dans la fenêtre sélectionnée | Fait défiler son contenu |
| Glisser partout ailleurs | Déplace la vue, même au-dessus d’une autre fenêtre |
| Pincer | Zoome, partout |
| Toucher deux fois une conversation | L’ouvre en grand, dans la vue classique. Le bouton du Canvas y ramène |
| Toucher le nom d’un projet | Cadre ses fenêtres |
| Appui long, puis glisser | Déplace la fenêtre ou le projet. Elle se soulève dès qu’elle est prise |
| Glisser le coin en bas à droite d’une fenêtre | La redimensionne |
| Appui long sans bouger | Ouvre le menu de la conversation, ou le menu d’ajout sur le fond |

- Sur un écran tactile large, comme une tablette couchée, toucher deux fois garde la conversation dans le Canvas.
- Pour ménager la mémoire, huit conversations restent vivantes à la fois. Les autres sont des miniatures jusqu’à ce que vous vous en approchiez.
- Un Navigateur affiche sa page dès que vous touchez sa fenêtre. Ensuite, un doigt agit dans la page ; deux doigts zooment toujours le Canvas. La page est aussi grande que sa fenêtre, comme sur le PC : agrandissez la fenêtre pour en voir plus, puis pincez pour lire de près. Voir [le Navigateur du PC sur l’appareil](pwa.md#le-navigateur-du-pc-sur-lappareil).

## Ce qui s’affiche selon le zoom

- **De près**, à partir de 60 % environ : les conversations et les outils, comme dans un onglet.
- **Entre les deux** : les mêmes fenêtres, avec un en-tête agrandi : titre, tags et point de couleur pour l’état.
- **De loin**, sous 20 % environ : le nom du projet, avec le nombre d’agents actifs, de questions en attente et d’erreurs. Glisser déplace toujours la vue.

**Tout reste vivant.** Près ou loin, à l’écran ou non, et même pendant que vous êtes en mode Fenêtres, une fenêtre n’est ni fermée ni rechargée : vous la retrouvez comme vous l’avez laissée. Toutes les réponses des agents s’écrivent en direct ; pendant un déplacement, l’affichage attend l’arrêt. Au-delà de 60 conversations, les plus éloignées deviennent des miniatures.

## Outils

Le clic droit propose les outils du menu **Ajouter un onglet** : Roadmap, Session, Agents, Fichiers, Performance, Explorateur, Navigateur, Média et Activité.

- **Flottant** : ajouté depuis le fond ou un cadre, l’outil suit la conversation active.
- **Lié** : clic droit sur l’en-tête d’une conversation, puis **Ajouter un outil lié**. Un trait le relie à cette conversation et il se déplace avec son projet.
- Le cadenas de l’en-tête lie l’outil à la conversation active, ou le délie. L’Explorateur n’en a pas.
- Une commande comme `/roadmap` ouvre l’outil à côté de sa conversation.
- Retirer une conversation laisse ses outils en place : ils deviennent flottants.

### Navigateur

Dans l’application Windows, le Navigateur est une fenêtre du Canvas : adresse, onglets de page, autorisations, **Prendre la main** et sélection d’élément y fonctionnent comme dans un onglet. Une page ne s’affiche jamais à deux endroits.

- **Toujours la vraie page.** Elle continue de s’afficher à tout zoom, pendant les déplacements et sous une autre fenêtre : une vidéo reste fluide. Elle garde toujours la même taille : ni la vidéo ni le défilement ne bougent. Loin de l’écran, son image s’arrête et elle continue, son compris.
- **Vidéo protégée.** Un film protégé contre la copie se voit seulement quand la vue est à l’arrêt, la fenêtre entière et non recouverte. Sinon, il est noir. Le mode Fenêtres le montre toujours.
- **Glisser-déposer.** Déplacer un élément dans une page, comme une carte ou une ligne d’une liste, marche dans les deux modes. Rien ne peut être déposé dans une page depuis l’extérieur.
- **Un clic pour l’utiliser.** Le premier clic, sur la page ou sur l’en-tête, met la fenêtre en service et n’est pas transmis au site. Ensuite, clics, molette et clavier vont à la page, à tout zoom, même si la fenêtre dépasse de l’écran.
- **Molette.** Elle fait défiler la page que vous utilisez et zoome le Canvas partout ailleurs. **Ctrl** + molette, le joystick et le glisser du bouton central déplacent ou zooment le Canvas, même au-dessus de la page. Un simple clic du bouton central reste pour la page.
- **Vous ou l’agent.** Dans un Navigateur lié, vous avez la main tant que sa fenêtre est celle que vous utilisez. L’agent la retrouve dès que vous allez ailleurs, ou quand il en a besoin. S’il s’est déjà servi de la page depuis votre message, il la garde : un clic affiche alors un message et **Prendre la main**. Prise avec ce bouton, la main reste à vous jusqu’à **Rendre la main**.
- **Agent.** Quand il ouvre une page dans la conversation active, un Navigateur lié apparaît à côté d’elle. Vu de près, le cadrage recule si besoin pour montrer les deux. L’agent continue pendant vos déplacements, de loin, hors de l’écran et même en mode Fenêtres.

La page n’est pas affichée sur un appareil en lecture seule, ni dans un navigateur web ouvert sur le PC lui-même.

### Navigateur indépendant

Pour la musique, les vidéos ou une page à garder sous les yeux. Il est tout en bas du menu du clic droit sur le Canvas, et de **Ajouter un onglet** en mode Fenêtres, dans l’application Windows et sur [un appareil Android](pwa.md#le-navigateur-du-pc-sur-lappareil). Vous pouvez en ouvrir plusieurs.

- **Lié à rien.** Il ne suit ni la conversation active ni un projet, et n’a pas de cadenas. Le Canvas et le mode Fenêtres ont chacun les leurs.
- **À vous seul.** Les outils Navigateur des agents ne peuvent ni le lister, ni le lire, ni agir dessus. **Computer Use**, si vous l’activez, voit l’écran, donc aussi cette fenêtre.
- **Le son continue** de loin, hors de l’écran, dans l’autre mode, dans un onglet caché et pendant un rechargement de l’interface. Studio ne ferme jamais ces pages pour libérer de la mémoire. Fermer la fenêtre ou l’onglet arrête la page. Le bouton du haut-parleur coupe le son.
- **Après un redémarrage de Studio**, les onglets et les adresses reviennent. Rien ne se lance seul : cliquez sur **Rouvrir**.
- **Connexions aux sites.** Tous les navigateurs indépendants partagent un même profil, séparé de celui de vos projets. Pour l’effacer, quittez Studio, puis supprimez le dossier `%LOCALAPPDATA%\com.primeagent.studio\native-browser\9f6f9443615fd4794df592d80a6f576f43562cad7403edd59e0db76e9e28c807`. Les adresses ouvertes sont dans `data\independent-browsers.json`.

## Ce qui est enregistré

**La même disposition partout.** Les fenêtres du Canvas, leur place, leur taille et la conversation liée à chaque outil sont enregistrées par Studio, dans `canvas-layout.json` de son dossier de données. Tous les appareils qui ouvrent ce Studio les partagent.

- **Propre à chaque appareil** : le zoom, le cadrage, la fenêtre du dessus, le mode affiché, et les conversations pas encore envoyées.
- **Délai** : un appareil envoie ses changements après une courte pause. Les autres les reçoivent en 10 secondes environ, ou en revenant sur la page.
- **Deux appareils à la fois** : pour chaque fenêtre, le dernier changement gagne. Une fenêtre que vous tenez ne bouge pas.
- **Retirer une fenêtre** la retire sur tous les appareils. La conversation reste.
- **Hors ligne**, vous continuez. Vos changements partent au retour, sans effacer ceux des autres.
- **Première ouverture** : une disposition déjà présente sur l’appareil est réunie avec celle de Studio, rien n’est perdu. Pour une fenêtre connue des deux, la place de Studio est gardée.
- **En consultation**, la disposition se lit mais ne se modifie pas.
- **Navigateurs** : leurs pages tournent dans l’application Windows du PC, et s’affichent sur un seul appareil à la fois. Fermer un Navigateur indépendant arrête sa page, d’où que vous le fassiez.

Chaque appareil garde aussi une copie dans son navigateur, à part de la disposition des onglets. Les miniatures restent en mémoire : le contenu des conversations n’est pas ajouté à ce stockage. Une conversation supprimée garde un emplacement qui le signale, à retirer à la main.
