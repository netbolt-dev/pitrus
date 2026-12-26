---
sourceHash: 54a66bc0c3654c58
---

# Basculer vers une base restaurée {#switch-over-to-a-restored-database}

Une [restauration](restore.md) laisse l'originale intacte et vos applications branchées dessus. Basculer fait de l'état
restauré celui qu'utilisent vos applications. C'est toujours un geste délibéré, jamais automatique, et il y a deux
façons de le faire :

- **Recopier** (par défaut, et la plus sûre) : le contenu de la base restaurée remplace celui de l'originale.
  L'originale garde son nom, son volume et ses copies : vos applications n'ont rien à changer.
- **Pointer** : vos applications sont pointées vers la base restaurée, qui devient la **base de travail** que Pitrus
  protège. L'originale n'est plus sauvegardée ; ses copies restent dans le bucket.

Les deux partent de la ligne de la base restaurée, dans **Bases**, sous **Restaurées** : ouvrez son menu
**Basculer**, et choisissez **Recopier** ou **Pointer**. La page d'une restauration terminée a le même menu,
**Basculer**, avec **Recopier dans …** et **Pointer les applications…**. Les deux se font sur un ordinateur : un
téléphone ne les propose pas.

Pitrus ne touche jamais à vos applications. Chaque étape qui les concerne (les arrêter, les redémarrer, les pointer
ailleurs) vous revient : le geste vous les demande une à une, montre **À faire**, et attend que vous cliquiez
sur **C'est fait**. Dans tous les modes, avec une clé ou à la main.

Chaque page de geste s'ouvre sur **Prêt**, et rien ne se lance avant que vous cliquiez sur son bouton : **Commencer**,
ou celui que nomme la page (**Commencer le contrôle**, **Voir ce que fait la recopie**, **Voir ce que fait le
pointage**). Après un accord, une confirmation ou une interruption, le bouton est **Reprendre**. La page suit ensuite
l'avancement d'elle-même.

> [!WARNING]
> Tout ce qui a été écrit dans l'originale après la minute restaurée est perdu par une bascule, de même que ce que les
> applications écrivent jusqu'à leur arrêt. Arrêtez les applications qui écrivent dans la base avant de confirmer, si
> vous le pouvez.

## Recopier {#copy-back}

### 1. Contrôler {#1-check}

**Recopier** lance d'abord un contrôle, **Contrôle d'une recopie** : un travail lit les deux bases et ne change rien
(il ne demande aucune confirmation). Sa page montre ensuite **Ce que le contrôle a trouvé** :

- **Bases recopiées** : chaque base de l'originale, avec sa taille dans la base restaurée et dans l'originale
  actuellement. La recopie remplace le contenu de chaque base de l'instance de l'originale.
- Les objets de l'originale que la base restaurée n'a pas, et que la recopie retire : le plus souvent créés après la
  minute restaurée.
- Les clients connectés à l'originale en ce moment : la recopie ne démarre pas tant qu'il en reste un.
- L'espace libre là où l'originale garde ses données, face à ce dont la recopie a besoin.

Si une recopie n'est pas possible en l'état, la page dit pourquoi, avec le remède :

- les deux n'ont pas les mêmes bases : créez-les ou supprimez-les d'abord à la main dans l'originale, ou choisissez
  plutôt le pointage ;
- trop peu d'espace libre là où l'originale garde ses données ;
- la table des verrous de l'originale est trop petite pour sa plus grande base : augmentez-la dans ses réglages de
  démarrage, et redémarrez-la ;
- les objets restaurés font référence à des rôles que l'originale n'a pas : créez-les d'abord dans l'originale ;
- l'image de l'originale contient un `pg_dump` antérieur à 15.14, 16.10 ou 17.6, auquel une base restaurée pourrait
  faire exécuter des commandes : donnez à l'originale une image plus récente de la même version majeure ;
- TimescaleDB n'est pas à la version que crée l'image de l'originale, dans la base restaurée ou dans l'originale :
  mettez-le à jour dans chaque base qui le contient, des deux côtés ([TimescaleDB](#timescaledb)).

Corrigez le problème, puis cliquez sur **Contrôler à nouveau**. En mode à la main, collez les journaux de la tâche de
contrôle du travail quand la page les demande.

### 2. Confirmer {#2-confirm}

Cliquez sur **Voir ce que fait la recopie**. **Avant de confirmer** liste les avertissements, en trois groupes (**Ce
qui est perdu**, **Ce que fait la recopie**, **Ce qui reste**) : ce qui est perdu, les objets retirés, les clients
encore connectés, la taille écrite dans l'originale, le fait que les bases sont remplacées l'une après l'autre (une
recopie interrompue en laisse certaines remplacées jusqu'à sa reprise), et, quand la recopie écrit plus de journal que
l'originale n'en garde pour l'agent, le trou dans la protection jusqu'à la fin de la copie complète qui la suit.

Cliquez sur **Recopier dans …**, tapez le nom de l'**originale** pour confirmer, cliquez sur **Recopier**, et confirmez
que c'est bien vous, avec votre connexion habituelle.

### 3. Suivre la recopie {#3-follow-the-copy-back}

Le geste, **Recopie d'une base restaurée**, déroule ses étapes :

1. **Les deux bases contrôlées** : le contrôle tourne de nouveau.
2. **Applications arrêtées** : arrêtez les applications qui écrivent dans l'originale, puis cliquez sur **C'est
   fait**. La page liste les clients que le contrôle a trouvés connectés à l'originale.
3. **Contenu restauré recopié dans l'originale** : un travail remplace le contenu de chaque base de l'originale par
   celui de la restaurée, une base à la fois, chacune dans sa propre transaction.
4. **Applications redémarrées** : démarrez-les, puis cliquez sur **C'est fait**.
5. **Sauvegarde complète de l'originale demandée à l'agent** : les réglages de l'agent sont mis à jour et il est
   redéployé ; il prend une copie complète, qui ouvre une nouvelle chaîne.

Sur Dokploy, la recopie lance des travaux à côté de l'originale et redéploie l'agent ; elle ne change rien d'autre au
service de l'originale.

Si une recopie s'arrête en chemin, le contrôle suivant montre les bases qu'elle a déjà remplacées, et la recopie
suivante les laisse telles quelles, avec ce qui y a été écrit depuis, sauf si vous cochez **Recopier aussi les bases
qu'une recopie a déjà remplacées**.

La base restaurée reste jusqu'à ce que vous la rangiez.

### TimescaleDB {#timescaledb}

TimescaleDB ne charge ses données que dans la version qui les a écrites, et la recopie le crée à la version que crée
l'image de l'originale. Chaque base qui contient TimescaleDB doit être à cette version, dans la base restaurée et, si
TimescaleDB s'y trouve aussi, dans l'originale. Le contrôle nomme celles qui n'y sont pas, avec les versions de chaque
côté.

`postgres` en fait souvent partie : l'image y crée TimescaleDB aussi, pas seulement dans la base de votre application.
Pour le mettre à jour partout :

1. Donnez à l'originale et à la base restaurée la même image, la plus récente des deux, et déployez-les. Les images
   de TimescaleDB contiennent aussi un `pg_dump` que la recopie accepte à partir de 2.21.4 sur PostgreSQL 16 et 17, et
   de 2.28.3 sur PostgreSQL 15.
2. Dans chaque base qui contient TimescaleDB, `postgres` comprise, dans l'originale et dans la base restaurée, lancez
   `ALTER EXTENSION timescaledb UPDATE;` comme première instruction d'une nouvelle session.
3. Cliquez sur **Contrôler à nouveau**.

Après la recopie, TimescaleDB lance aussitôt chaque tâche planifiée de la base, puis selon son calendrier : la recopie
rapporte les tâches, pas la date de leur dernier passage.

## Pointer {#repoint}

### 1. Choisir {#1-choose}

**Pointer** ouvre **Pointer les applications vers …**. Choisissez s'il faut arrêter l'originale une fois lâchée par
l'agent (**Arrêter … une fois lâchée par l'agent**, avec le nom de l'originale, coché par défaut) : ses données restent
sur son volume. Ne la laissez tourner que si autre chose que vos applications en a encore besoin : ce que le pointage
rend à la base restaurée, comme les tâches planifiées et l'archivage, se ferait alors deux fois, dans l'originale et
dans la base de travail.

### 2. Confirmer {#2-confirm-1}

Cliquez sur **Voir ce que fait le pointage**. **Avant de confirmer** liste les avertissements, en trois groupes (**Ce
qui est perdu**, **Ce qui change pour …**, **Ce que devient la base restaurée**) : ce qui est perdu, le fait que
l'originale n'est plus sauvegardée, les réglages que la base restaurée reprend de l'originale (archivage, réplication,
tâches planifiées), ceux qui restent écartés pour de bon, chacun avec son remède, et le fait que la base restaurée ne
peut pas être restaurée à une minute avant la fin de sa première copie complète.

Cliquez sur **Pointer les applications…**, tapez le nom de l'**originale** pour confirmer, cliquez sur **Pointer**, et
confirmez que c'est bien vous, avec votre connexion habituelle.

### 3. Suivre le pointage {#3-follow-the-repoint}

Le geste, **Pointage des applications vers une base restaurée**, déroule ses étapes :

1. **Base restaurée contrôlée, ses réglages écrits** : un travail contrôle la base restaurée et rétablit les réglages
   que la restauration avait coupés.
2. **Agent prié de lâcher l'originale** : l'agent cesse de sauvegarder l'originale.
3. **Applications arrêtées** : arrêtez les applications qui utilisent l'originale, puis cliquez sur **C'est fait**.
4. **Originale arrêtée**, si vous l'avez choisi : Pitrus arrête le service de l'originale sur Dokploy, sans le
   supprimer.
5. **Réglages de démarrage de l'originale donnés à la base restaurée**, puis **Base restaurée redémarrée**.
6. **Applications pointées vers la base restaurée** : la page donne son nom d'hôte et son port sur le réseau de
   Dokploy. Changez les réglages de connexion de vos applications dans Dokploy, démarrez-les, puis cliquez sur
   **C'est fait**.
7. **Agent prié de sauvegarder la base restaurée** : il ouvre une nouvelle chaîne par une copie complète.

Jusqu'à **Agent prié de lâcher l'originale**, **Nettoyer** retire les travaux du pointage et rien d'autre ; après
cette étape, le pointage va jusqu'à son terme.

La base restaurée est alors la **Base de travail** dans **Bases**. La ranger plus tard supprime les données de vos
applications : sa confirmation le dit, et l'agent la lâche d'abord.
