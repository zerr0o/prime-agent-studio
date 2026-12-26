# Activité

**Français** · [English](en/activity.md) · [← Retour au README](../README.fr.md)

L’onglet **Activité** montre ce que vos agents font tourner et quand ils se réveilleront, dans toutes vos conversations. Celles de la conversation ouverte viennent en premier.

Une conversation qui a une commande en cours ou un réveil programmé le dit sous sa zone de saisie, à côté du contexte, par exemple « 1 commande en cours · Réveil dans 4 min ». S’il manque de place, la commande passe avant le réveil. Appuyez dessus pour ouvrir l’onglet. Vous le trouvez aussi dans l’onglet **Session**, et dans le menu **…** d’un groupe d’onglets, sous **Ajouter un onglet**. Sur le Canvas, c’est une fenêtre reliée à sa conversation. Sur un petit écran, il s’ouvre par-dessus la conversation.

## Commandes

Un agent peut lancer une commande et continuer à travailler : un serveur de développement, une compilation, de longs tests. Elle apparaît ici après trois secondes.

- **Déplier** : appuyez sur la commande pour la lire en entier, avec les 200 dernières lignes de sa sortie en direct. Les adresses y sont des liens, pratique pour ouvrir un serveur local.
- **Arrêter** : met fin à la commande, pas à l’agent. Il est prévenu et peut poursuivre.
- Tant qu’une commande tourne, la conversation reste ouverte et indique « Attend la fin d’une commande ». L’agent reprend avec le résultat. Arrêter l’agent arrête aussi ses commandes.

## Réveils

Un agent peut programmer un réveil pour revenir de lui-même sur un travail. Demandez-le lui, par exemple : « Vérifie le déploiement toutes les 10 minutes et corrige ce qui échoue. »

À l’heure dite, Studio rouvre la conversation et l’agent reprend avec sa consigne. Une ligne **Réveil** marque ce début dans la conversation, et une horloge signale dans la barre latérale les conversations qui ont un réveil. L’onglet montre la consigne, la fréquence, le prochain réveil et le nombre de fois où il a déjà eu lieu. Appuyez sur la consigne pour la lire en entier.

- **Mettre en pause** et **Reprendre** : un réveil en pause le reste jusqu’à ce que vous le repreniez, aussi après un redémarrage.
- **Supprimer** : dans le menu **…** du réveil.
- Arrêter l’agent pendant un réveil met les réveils de cette conversation en pause. Archiver la conversation ou retirer son projet aussi.

### Ce qu’il faut savoir

- Les réveils ont lieu tant que Studio tourne sur le PC, même fenêtre fermée. Un réveil manqué, PC éteint ou en veille, a lieu une fois au retour de Studio.
- Chaque réveil est un tour complet : l’agent relit sa conversation et consomme votre abonnement ou vos tokens. Un intervalle long et une conversation courte coûtent moins cher.
- Après un échec, par exemple une limite d’utilisation atteinte, le réveil suivant attend au moins deux minutes, puis de plus en plus longtemps, jusqu’à une heure. L’onglet affiche la raison.
- Une conversation qui se réveille souvent vous prévient une fois par heure au plus. Elle vous prévient toujours au premier échec, et quand son agent supprime ses réveils.
- Pour une heure précise, comme « tous les jours à 9 h », le moteur compte en temps universel (UTC). L’heure se décale donc d’une heure au passage à l’heure d’été ou d’hiver.
- Les réveils d’un sous-agent se terminent avec le tour de l’agent principal.
