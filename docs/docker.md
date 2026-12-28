# Studio sur un serveur

[English](en/docker.md) · **Français** · [← Retour au README](../README.fr.md)

Studio et ses agents tournent sur un serveur Linux et continuent quand votre PC est éteint. Vous les retrouvez dans le navigateur de tous vos appareils. Cette version est **expérimentale** : lisez aussi [ce qui manque encore](#ce-qui-manque-encore).

## Installer

Il vous faut :

- **Un serveur Linux neuf**, x86-64 ou Arm64, par exemple un VPS sous Ubuntu 24.04. Prévoyez 4 Go de mémoire et 10 Go de disque, plus la place de vos projets.
- **Un compte [Tailscale](https://tailscale.com)**, gratuit pour un usage personnel. Il relie vos appareils au serveur par une adresse privée. Rien n’est ouvert sur Internet.

**1. Connectez-vous au serveur.** Sur votre PC, ouvrez **Terminal** et tapez, avec l’adresse donnée par votre hébergeur :

```bash
ssh root@adresse-du-serveur
```

**2. Collez cette ligne.** Elle installe Docker s’il manque, puis Studio. Si vous n’êtes pas `root`, remplacez `sh` par `sudo sh` :

```bash
curl -fsSL https://raw.githubusercontent.com/zerr0o/prime-agent-studio/main/docker/install.sh | sh -s -- fr
```

**3. Ouvrez les liens affichés**, ou leur QR code avec votre téléphone. Le premier ajoute le serveur à votre réseau Tailscale. Si votre réseau n’a pas encore d’adresses HTTPS, un second mène à la page où les activer. L’installation continue ensuite toute seule.

**4. Notez l’adresse et le code d’accès.** Sur chaque appareil, installez [Tailscale](https://tailscale.com/download) avec le même compte, puis ouvrez l’adresse. Elle ressemble à `https://studio.votre-reseau.ts.net`.

Dans Studio, connectez ensuite un [fournisseur](providers.md), puis créez votre premier projet.

- **Sur un téléphone**, [installez Studio comme une application](pwa.md#installer-sur-chaque-appareil). Son icône a les couleurs de Studio, inversées, pour ne pas la confondre avec celle de votre PC.
- **Au bout de 180 jours**, Tailscale redemande par défaut de connecter le serveur. Pour l’éviter, ouvrez [vos machines](https://login.tailscale.com/admin/machines) et choisissez **Disable key expiry** dans le menu de `studio`.
- **Pour réparer l’installation** ou revoir l’adresse, relancez la même ligne. Elle n’efface jamais rien.

## Vos projets

Ils vivent dans le dossier `/projects` du serveur.

- **Nouveau projet** : donnez un nom, et Studio crée le dossier. Demandez ensuite à l’agent d’y cloner votre dépôt.
- **Dépôt privé** : créez une clé avec `docker compose exec studio ssh-keygen -t ed25519`, puis ajoutez à votre compte Git ce qu’affiche `docker compose exec studio cat /home/node/.ssh/id_ed25519.pub`.
- **Compte par abonnement** : la page de connexion finit sur une adresse `localhost` qui ne s’ouvre pas. Copiez cette adresse en entier et collez-la dans Studio, dans le champ proposé.

## Mettre à jour

**Mise à jour disponible** s’affiche à côté de **Préférences**. Ouvrez **Préférences → Mise à jour**, puis **Mettre à jour Studio**.

La nouvelle version se télécharge pendant que vos agents travaillent. Studio redémarre dès qu’ils ont fini, et redemande votre code d’accès. Si elle ne démarre pas, la version précédente revient. Vos comptes, vos conversations et vos projets restent en place.

## Commandes utiles

Sur le serveur, toujours depuis le dossier de Studio : `cd /opt/prime-agent-studio`.

| Pour | Commande |
| --- | --- |
| Changer de code d’accès | `docker compose exec studio node /app/docker/setup.mjs fr code` |
| Voir les journaux | `docker compose logs --tail 50 studio` |
| Arrêter, puis relancer | `docker compose stop`, puis `docker compose up -d` |
| Mettre à jour sans le bouton | `docker compose exec studio touch /run/updates/request/now` |
| Tout effacer, **projets et comptes compris** | `docker compose down -v` |

Chaque mise à jour remplace `compose.yaml`, sauf si vous l’avez modifié. Vos choix vont dans `.env` :

- `COMPOSE_PROFILES=tailscale,updates` : ce qui tourne à côté de Studio. Sans `updates`, le bouton de mise à jour disparaît.
- `STUDIO_IMAGE=ghcr.io/zerr0o/prime-agent-studio:beta` : pour suivre aussi les versions bêta.

Après un changement, lancez `docker compose up -d`.

### Ajouter des outils

Les agents ont Git, Python, Node.js et de quoi compiler, et ils installent le reste dans leur dossier. Ils ne peuvent pas ajouter de paquets au système. Pour cela, créez `compose.override.yaml` à côté de `compose.yaml` :

```yaml
services:
  studio:
    image: studio-avec-mes-outils
    build:
      dockerfile_inline: |
        FROM ${STUDIO_IMAGE:-ghcr.io/zerr0o/prime-agent-studio:latest}
        USER root
        RUN apt-get update && apt-get install -y php-cli golang
        USER node
```

Lancez ensuite `docker compose up -d --build`. Les mises à jour gardent vos outils.

### Sauvegarder

Tout tient dans deux volumes, `home` et `projects`. Pendant la copie, Studio est arrêté :

```bash
docker compose stop
docker compose run --rm -T --entrypoint tar studio cz -C / home/node projects > studio.tar.gz
docker compose up -d
```

Ce fichier contient vos comptes : gardez-le en lieu sûr. Pour le remettre en place, sur ce serveur ou un autre, remplacez la deuxième commande par `docker compose run --rm -T --entrypoint tar studio xz -C / < studio.tar.gz`. La connexion à Tailscale n’y est pas : sur un autre serveur, l’installation la refait.

## Sans Tailscale

Terminez la ligne d’installation par `fr tunnel` au lieu de `fr`. Vous ouvrez alors Studio par un tunnel SSH, à laisser ouvert sur votre PC :

```bash
ssh -N -L 4088:127.0.0.1:3088 root@adresse-du-serveur
```

Studio est à l’adresse [127.0.0.1:4088](http://127.0.0.1:4088). Fermer le tunnel n’arrête pas les agents.

## Sécurité

- **Réservez ce serveur à Studio.** Les agents y exécutent des commandes, et vos comptes y sont enregistrés. Le conteneur les sépare du reste du serveur, sans être une protection absolue.
- **Ne publiez jamais le port 3088 sur Internet.** À cette adresse, Studio ne demande aucun mot de passe. Elle n’est ouverte que sur le serveur lui-même ; Tailscale passe par un autre port, avec le code d’accès.
- **Tailscale tourne à part.** Les agents ne peuvent pas s’en servir pour atteindre vos autres appareils.
- **Le service de mise à jour commande Docker**, donc tout le serveur. Il tourne à part, sans réseau. Les agents peuvent seulement lui demander d’installer la version officielle.

## Ce qui manque encore

- Le [navigateur intégré](navigation.md#onglet-navigateur), qui demande l’application Windows.
- [Computer Use](computer-use.md), réservé à Windows.
- Une adresse publique, sans Tailscale ni tunnel.
- Un bouton pour cloner un dépôt ou parcourir les dossiers du serveur.
