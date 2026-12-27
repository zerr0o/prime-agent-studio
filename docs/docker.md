# Studio sur un serveur

[English](en/docker.md) · **Français** · [← Retour au README](../README.fr.md)

Avec Docker, Studio et ses agents tournent sur un serveur Linux et continuent quand votre PC est éteint. Vous les retrouvez dans votre navigateur. C’est **expérimental** : lisez d’abord [ce qui manque encore](#ce-qui-manque-encore).

## Avant de commencer

- Un serveur Linux x86-64 ou Arm64, avec Docker et Docker Compose. Prévoyez 4 Go de mémoire et 10 Go de disque, plus la place de vos projets.
- **Réservez ce serveur à Studio.** Les agents y exécutent des commandes et vos comptes y sont enregistrés. Le conteneur les sépare du reste du serveur, sans être une protection absolue.
- **Ne publiez jamais son port sur Internet.** À cette adresse, Studio ne demande aucun mot de passe : qui l’atteint commande vos agents. Elle n’est ouverte que sur le serveur lui-même, et vous y venez par un tunnel SSH.

## Installer

Sur le serveur :

```bash
git clone https://github.com/zerr0o/prime-agent-studio.git
cd prime-agent-studio
docker compose up -d --build
```

La première construction télécharge le moteur et les outils des agents. Studio redémarre ensuite avec le serveur.

## Ouvrir Studio

Sur votre PC, ouvrez le tunnel et laissez-le ouvert :

```bash
ssh -N -L 4088:127.0.0.1:3088 utilisateur@adresse-du-serveur
```

Puis ouvrez [127.0.0.1:4088](http://127.0.0.1:4088). Le port 4088 laisse le 3088 au Studio de votre PC. Fermer le tunnel n’arrête pas les agents.

## Connecter un compte

Une clé API se colle comme sur le PC. Pour un compte par abonnement, la page finit sur une adresse `localhost` qui ne s’ouvre pas : copiez cette adresse en entier et collez-la dans Studio, dans le champ proposé. Voir [Fournisseurs](providers.md).

## Vos projets

Ils vivent dans le dossier `/projects` du serveur.

- **Ajouter un projet** : dans la conversation du projet `projects`, demandez à l’agent de cloner votre dépôt. Puis **Nouveau projet**, avec l’adresse `/projects/nom-du-depot`.
- **Dépôt privé** : créez une clé avec `docker compose exec studio ssh-keygen -t ed25519`, puis ajoutez à votre compte Git ce qu’affiche `docker compose exec studio cat /home/node/.ssh/id_ed25519.pub`.
- **Autres outils** : les agents ne peuvent pas installer de paquets système. Écrivez-les dans un fichier `.env`, par exemple `PACKAGES=php-cli golang`, puis relancez `docker compose up -d --build`.

## Mettre à jour

Attendez la fin des agents, car Studio redémarre :

```bash
git pull
docker compose up -d --build
```

Vos comptes, vos conversations et vos projets restent en place.

## Sauvegarder

Tout tient dans deux volumes, `home` et `projects`. Pendant la copie, Studio est arrêté :

```bash
docker compose stop
docker compose run --rm -T --entrypoint tar studio cz -C / home/node projects > studio.tar.gz
docker compose start
```

Ce fichier contient vos comptes : gardez-le en lieu sûr. Pour le remettre en place, sur ce serveur ou un autre, remplacez la deuxième commande par `docker compose run --rm -T --entrypoint tar studio xz -C / < studio.tar.gz`.

## Ce qui manque encore

- L’accès par un mot de passe, donc depuis un téléphone ou sans tunnel.
- Le [navigateur intégré](navigation.md#onglet-navigateur), qui demande l’application Windows.
- [Computer Use](computer-use.md), réservé à Windows.
- Un bouton pour cloner un dépôt ou parcourir les dossiers du serveur.
