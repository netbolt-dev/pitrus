---
sourceHash: 916b0a6a1d50d1f1
---

# Documentation {#documentation}

Les guides suivent les écrans de Pitrus, étape par étape, dans l'ordre du parcours : de la première installation à la
remise en place de Pitrus après la perte de son serveur.

1. [Installer Pitrus](/guides/install) sur Dokploy, avec son premier compte, sa clé maîtresse, son accès à Dokploy,
   son stockage et son canal d'alerte.
2. [Protéger une base](/guides/protect) : l'agent de son serveur, puis les sauvegardes en continu.
3. [Restaurer une base à une minute](/guides/restore), à côté de l'originale.
4. [Basculer](/guides/switch-over) vers une base restaurée : la recopier, ou y pointer les applications.
5. [Répondre à une alerte](/guides/alerts) : ce que signifie chaque alerte, ce qu'il faut vérifier, et le signe de vie
   qui prévient quand tout un serveur est tombé.
6. [Remettre Pitrus en place](/guides/recover-the-tool) depuis ses sauvegardes de l'outil, après la perte de son
   serveur.

Pour référence :

- [Modèle de sécurité](/guides/security-model) : les clés, qui les détient, et ce contre quoi Pitrus ne protège pas.
- [Versions de Dokploy prises en charge](/guides/dokploy-versions).

L'[architecture](repo:docs/architecture.md) décrit comment Pitrus est construit, et les
[décisions d'architecture](repo:docs/adr) donnent les raisons de chaque décision.

<!-- TODO(V7): serve the architecture and the ADRs on the site once they are published; until then, they are read on GitHub. -->
