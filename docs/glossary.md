# Glossary

The shared language of Pitrus. Each entry gives the English name used in the code, the documentation and the screens,
the French term, the Spanish term of the screens, and a definition.

- The core, the repository format and the words of the interface stay neutral: they use the entries of the first
  sections, which hold for any engine and any platform.
- An entry marked **PostgreSQL** or **Dokploy** names a notion of one engine or one platform. It stays in its adapter
  and names, when there is one, the neutral term that corresponds to it. An entry marked **Tool** names a tool Pitrus
  uses, which the core reaches through a neutral notion.
- One notion, one name: when a word has two meanings in the architecture document, the entry says which one it covers.
- Entries are sorted alphabetically within each section. Add a new notion to the section it belongs to.

## Languages of the screens

The interface speaks English, the reference, French and Spanish (ADR 0043 and its amendments of 2026-12-21 and
2026-12-23), and the public website the same three. Their translations follow the terms of each entry, and the register
and the kept words below. A new notion gets its three terms at once.

| Language          | Register                                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| French            | _vous_; instructions in its imperative (_Ouvrez…_), buttons and menu entries as infinitives or nouns.     |
| Spanish (neutral) | _usted_, never _tú_, _vosotros_ or voseo; words of Spain and Latin America alike (_Indique_, _Complete_). |

In every language, instructions and hints address the person in that register, and buttons, menu entries and tabs
are infinitives or nouns. A person whose pronoun is unknown is named or called _that person_ in each language,
never given a gender.

The words each language keeps as they are, as English writes them:

- **French**: _passkey_, _agent_, _bucket_, _versioning_, _segment_.
- **Spanish**: _bucket_, _token_, _logs_ (of a container or a job; _registro_ is the transaction log), _webhook_,
  _host_, _proxy_, _compose_, _slot_, _timeline_. The passkey is _llave de acceso_, apart from every cryptographic
  _clave_.

Everywhere: the name Pitrus, product names, commands, environment variables, the marks Pitrus writes into the
platform, and the names of the platform's own screens in the instructions of manual mode, as the platform shows them.

## Product and components

### Add-on

French: _module complémentaire_. Spanish: _complemento_.

What a database holds beyond its engine's own, brought by the [database image](#database-image) and with a version of
its own. In PostgreSQL, an extension: TimescaleDB is the one whose versions a copy back compares, on both sides and in
the original's image. It is named as the engine names it.

### Agent

French: _agent_. Spanish: _agente_.

The program that runs next to the protected databases, one per server that holds any, as a single service of the
platform. It captures the transaction log, takes the backups, encrypts them and uploads them to the repository, keeps
the signed index of each chain, and sends its state, its heartbeat and its failure alerts. It opens no port and holds
no platform API key and no main password.

### Agent image

French: _image de l'agent_. Spanish: _imagen del agente_.

The container image of the agent, which carries the client tools of the engine. Jobs run on it too, or on the
database image. Its tag is the version of the agent, which an update of the agent changes (ADR 0059).

### Application

French: _application_. Spanish: _aplicación_.

A program of the user that reads and writes a database. Pitrus never touches applications: during a switchover, the
user stops, reconfigures and restarts them.

### Container logs

French: _journaux du conteneur_. Spanish: _logs del contenedor_.

What a container of the platform writes as it runs, read through the platform's API: a job's progress, a database's
messages. Never a secret in them.

### Database

French: _base_. Spanish: _base de datos_.

The unit Pitrus protects and restores: one database instance as the platform runs it, with everything it holds. In
PostgreSQL it holds several databases in the engine's own sense (_base au sens de PostgreSQL_: `postgres`,
`template1`, the application's), which are not a notion of the core.

### Database image

French: _image de la base_. Spanish: _imagen de la base de datos_.

The container image a database runs on, chosen by the user (the official image or a variant such as PostGIS or
pgvector). A restored database keeps the image of the original, and some jobs run on it to use the engine's own
tools.

### Installation

French: _installation_. Spanish: _instalación_.

One deployment of Pitrus: its interface, its agents, its accounts and its master key. Its repository lives under its
own installation prefix; a new installation that holds only the master key finds and verifies everything there.

### Interface

French: _interface, interface et API de l'outil_. Spanish: _interfaz, interfaz y API de la herramienta_.

The web interface of Pitrus and its API (`apps/web` and `apps/server`): accounts, settings, user journeys and audit
log. It keeps the tool data, reads the agents' state and the chains from the repository, and runs the procedures. It
never talks to an agent directly. Not to be confused with a TypeScript interface, such as a port of the core.

### Interface image

French: _image de l'interface_. Spanish: _imagen de la interfaz_.

The container image of the interface (`apps/server/Dockerfile`): the server, the web interface it serves, and the
reference of the agent image of the same version, baked in, so that the template pins a single image (ADR 0038).

### Place

French: _emplacement_. Spanish: _ubicación_.

Where the platform shows databases and services, from the widest group to the narrowest (on Dokploy, a project and an
environment). The core knows it by a reference the platform gives and reads back, and puts the agent's service in one.
The screens tell two databases of the same name apart by their place, which the interface keeps as last read
(docs/adr/0055).

### Server

French: _serveur_. Spanish: _servidor_.

A machine of the platform that runs databases and services. Each server that holds a protected database runs one
agent; a database's jobs and its restored copies run on its server too. The platform may show the server that runs
the platform itself without a name: the screens call it the _server of the platform_ (_serveur de la plateforme_).
Not to be confused with the program `server` (`apps/server`), the back end of the interface.

The modes with a key know a server by the reference the platform gives it; manual mode by the name the platform shows
it under, which the person types, empty for the server of the platform. Pitrus _matches_ an agent with its server
(_rapprocher un agent de son serveur_) when it finds the one under the other: by the name when it points at one
server, or by the person's answer when the platform now shows the server under another name (docs/adr/0027).

### Tool backup

French: _sauvegarde de l'outil_. Spanish: _copia de seguridad de la herramienta_.

The backup the interface makes of its own tool data, so that Pitrus can be set up again on a new server: the SQLite
file, encrypted to a key pair of its own whose private key is sealed to the master key, and a manifest signed by the
interface signing key, stored under `interface/<interface>/<backup>/` in the repository (docs/adr/0032).

### Tool data

French: _données de l'outil_. Spanish: _datos de la herramienta_.

What the interface keeps for itself (accounts, settings, sealed keys, audit log), in a single SQLite file.

### Update

French: _mise à jour_. Spanish: _actualización_.

The replacement of the [interface](#interface) by a newer version of Pitrus, which an administrator asks for from the
interface itself (ADR 0058). It changes the [interface image](#interface-image) of Pitrus's own service on the platform,
and leaves the agents as they are. It is not a [procedure](#procedure): the platform replaces the server that asks.

The update of an [agent](#agent) is one: it deploys the agent's service again with the image this interface installs, and
waits until the new version follows every database the former one followed (ADR 0059). **Going back** (French: _revenir à
la version précédente_; Spanish: _volver a la versión anterior_) is its clean-up: the former image, deployed again.

### User journey

French: _parcours (utilisateur)_. Spanish: _recorrido (del usuario)_.

One path through the interface, from the user's point of view: installation, protecting a database, restoring,
switching over, discarding, monitoring (section 3 of the architecture document).

## Architecture and code

### Adapter

French: _adaptateur_. Spanish: _adaptador_.

The implementation of a port for one real thing: `engine-postgres` for the engine, `platform-dokploy` for the
platform. A fake adapter (_adaptateur factice_) implements a port in memory to test the core.

### Bounded context

French: _contexte_. Spanish: _contexto_.

A part of the domain with its own model and words: backup, restore, procedures, trust, accounts.

### Capabilities

French: _capacités_. Spanish: _capacidades_.

What an engine can do at a given version, and how a platform works: the backup form, incremental backups, the restore
mode, whether the database retains its log for the agent, whether activation restarts the database or changes how
applications reach it, whether a copy back is atomic; for a platform, its settings channel. The core plans with them,
never with the name of an engine or a platform.

### Contract check

French: _test de contrat_. Spanish: _prueba de contrato_.

A check that every adapter of a port must pass, written once in the core (`@pitrus/core/testing`) and run against the
fake adapter in the core's tests and against the real thing in each adapter's tests.

### Core

French: _cœur_. Spanish: _núcleo_.

The `core` package: the model, the rules and the ports. It computes without side effects (restore window, choice of
chain, plan of a procedure) and knows no engine and no platform.

### Engine

French: _moteur_. Spanish: _motor_.

The database software a protected database runs, and the seam that hides it from the core: activation, backup, log
capture, reconstruction up to a time, verification, versions and tools. PostgreSQL in v1.

### Platform

French: _plateforme_. Spanish: _plataforma_.

The self-hosted platform that runs the databases, and the seam that hides it from the core: list the databases,
configure and restart one, run and follow a container, create a database and prepare its storage, translate each
step of a procedure into an API call or a manual instruction. Dokploy in v1.

### Port

French: _port (des coutures)_. Spanish: _puerto (de las costuras)_.

An interface the core defines for an effect, only where a real variant or a test needs one: platform, engine, object
storage, alerts, key sealing, clock.

### Seam

French: _couture_. Spanish: _costura_.

One of the two boundaries along which Pitrus opens to other targets: the platform and the engine. Each is a port with
a single adapter in v1.

### Shell

French: _coquille_. Spanish: _carcasa_.

The code around the core that carries out a plan: it runs each step through an adapter, or shows it to the person in
manual mode. It keeps a lasting record of the steps it finished, its cursor (_curseur_), and observes only the step a
procedure is at.

### Time range

French: _plage d'heures_. Spanish: _rango horario_.

A value object for a span of time, from one instant to another, in UTC. A restore window is made of time ranges.

### Value object

French: _objet valeur_. Spanish: _objeto de valor_.

A small immutable value defined by its content, such as a log position or a time range.

## Backup

### Abandoned database

French: _base abandonnée_. Spanish: _base de datos abandonada_.

A database the agent stops tracking, after a repoint, a deactivation or the discard of a working database. It stays in
the [agent settings](#agent-settings), marked abandoned, until its chains are deleted: the agent releases what makes
the database retain log for it (a replication slot in PostgreSQL), closes its chains, then its state says the database
is released, which the procedure waits for. The retention no longer keeps its newest chain for itself: every chain
goes once no instant of the kept duration needs it.

### Agent settings

French: _réglages de l'agent; réglages et directives_. Spanish: _ajustes del agente; ajustes y directivas_.

What the interface tells an agent, as a versioned schema: the protected databases with their engine, the schedule, the
accesses, and the directives. They are written as the agent's environment variables before it is redeployed, the only
channel from the interface to an agent.

### Agent state

French: _état de l'agent_. Spanish: _estado del agente_.

A signed report the agent writes regularly to the repository (last upload, upload lag, retained log, and the number of
parts of the index of each chain it keeps). The interface reads it to show the restore window, to detect a silent
agent, and to notice an index rolled back or deleted.

### Backup

French: _copie_. Spanish: _copia_.

A copy of a database at one log position, full or incremental, taken by the agent and stored encrypted in a chain. In
PostgreSQL, a physical copy of its files (see [backup form](#backup-form)). Not the platform's own backups (the
scheduled `pg_dump` of Dokploy), nor the tool backup. In French, _copie_ names this object, and _sauvegarde_ the
activity in general and the tool backup.

### Backup bounds

French: _bornes d'une copie_. Spanish: _límites de una copia_.

Where a backup starts and ends in the transaction log, when it started and ended, its lineage and the engine version,
known once the agent has read the backup to the end. A backup starts at its own checkpoint: an incremental one after
the end of the previous one, not at it. The bounds also carry the basis (_base_), what the next incremental backup
builds on, opaque to the core and stored encrypted in the chain (the backup manifest in PostgreSQL).

### Backup form

French: _forme d'une copie_. Spanish: _forma de una copia_.

How a backup holds a database: physical, its files, or logical, the statements that rebuild it. The engine decides;
only a physical form allows incremental backups.

### Broken chain

French: _chaîne rompue; trou dans la chaîne_. Spanish: _cadena rota; hueco en la cadena_.

A chain that misses part of the transaction log, for instance because the database dropped retained log past its
limit. No time in the gap (_trou_) can be restored, and the database is restorable again only from the next full
backup.

### Chain

French: _chaîne_. Spanish: _cadena_.

A full backup, the incremental backups taken after it, and the log segments that extend them, with one chain key and
one signed index. A restore starts from one chain. A new chain starts with each full backup, at a major version
upgrade, and when the agent starts tracking a restored database.

### Current segment

French: _segment en cours_. Spanish: _segmento en curso_.

The segment the database is still writing. The agent uploads it regularly, in pieces, so that the last minutes stay
restorable on a quiet database, and deletes these uploads once the segment is complete and the grace period has passed.

### Directive

French: _directive (à l'agent)_. Spanish: _directiva (al agente)_.

A request from the interface to the agent, carried by its settings, such as taking a full backup after a copy back.

### Full backup

French: _copie complète_. Spanish: _copia completa_.

A backup that holds the whole database. Each one starts a new chain.

### Grace period

French: _délai de grâce_. Spanish: _periodo de gracia_.

How long the agent keeps the uploads of the current segment after it sees the complete segment listed in an index,
before deleting them as stale: longer than a restore takes to download its log, so that a restore planned on an
earlier upload still finds it.

### Incremental backup

French: _copie incrémentale_. Spanish: _copia incremental_.

A backup that holds only what changed since the previous backup of its chain; a restore combines it with them. Only on
engines that take them: in PostgreSQL, from version 17.

### Lineage

French: _lignée_. Spanish: _linaje_.

The branch of history a database follows, inside which log positions compare and segments follow one another. A
restore or a switchover starts a new one; a chain never spans two. The core treats it as opaque, like a log position;
in PostgreSQL, the system identifier and the timeline. A capture gives segments of one lineage only. When the database
leaves it, the capture fails; started again from where it stopped, it gives the rest of the lineage, then an error that
says the lineage has ended, and the agent closes the chain.

### Log capture

French: _capture du journal; journal en continu_. Spanish: _captura del registro; registro continuo_.

The agent receiving the transaction log as the database writes it, the way a replica does, and uploading it segment
by segment. The current segment is given again, under the same name, each time it grows or its change times move on
(on a quiet database, the same bytes with a later end). Each segment comes with when
the agent received it and what it proves of the times of its changes, from which the restore window is computed. A
segment stays readable only until the agent asks for the next one, so the agent uploads it first. A version of a segment
given again replaces the one before, but never takes back the end of its change times: its log is still there.

### Log position

French: _position dans le journal_. Spanish: _posición en el registro_.

A point in the transaction log. The core treats it as opaque; only the engine reads it.

### Log run

French: _tronçon de journal_. Spanish: _tramo de registro_.

Consecutive segments of a chain that follow one another without a gap, a segment missing, refused or discontinuous
ending it (`logRuns` in the code). The log run that holds the end of a chain's full backup, extended with the log that
the following chains of the same lineage list, gives the chain's restore window.

### Lost log

French: _journal perdu_. Spanish: _registro perdido_.

Retained log the database dropped past its limit. The capture gives what it still holds, then fails with an error
that says so; the agent alerts, clears what remains, and the chain breaks until the next full backup.

### Outbox

French: _file d'envoi_. Spanish: _cola de envío_.

The complete segments the agent received and no index lists yet, kept on the agent's volume until every index that
lists them is stored, so that neither a slow storage nor a crash loses log the engine already dropped.

### Piece

French: _morceau (du segment en cours)_. Spanish: _fragmento (del segmento en curso)_.

An upload of the current segment that holds only what the segment gained since the upload before. The index lists a
segment uploaded in pieces as its last whole upload and the pieces after it, which a restore joins end to end
(ADR 0062).

### Protected database

French: _base protégée_. Spanish: _base de datos protegida_.

A database that has been activated and that an agent tracks: its log is captured and its backups are taken. The user
journey that protects a database (_Protéger_) runs the procedure [activate a database](#activate-a-database).

### Retained log

French: _journal retenu_. Spanish: _registro retenido_.

The log a database keeps on its own disk until the agent has received it. It grows while the agent is stopped; past
its limit, the database drops it and the chain breaks. Past 1 GiB, the agent alerts, whatever the database's own limit.

### Schedule

French: _planning_. Spanish: _planificación_.

When the agent takes full and incremental backups, part of its settings.

### Segment

French: _segment (du journal)_. Spanish: _segmento (del registro)_.

A piece of the transaction log, the unit the agent encrypts and uploads once it is complete. Its size is the engine's
(16 MB by default in PostgreSQL). Each one carries its lineage, the log positions where it starts and ends, when the
agent received it, and, when the engine can set them, its change times (`changes`), on the database's own clock: every
change made before the end is in the log up to the end of the segment. They hold on a quiet database too; a segment
without them proves nothing of the times of its changes, and the restore window does not reach it.

### Stale upload

French: _envoi périmé_. Spanish: _envío caducado_.

An upload of the current segment that no index lists any more, once the segment is complete: the earlier uploads,
under the old chain's key as under the new one's at a change of chain. The agent deletes it once the grace period has
passed since it saw the complete segment listed.

### Spool

French: _tampon (du journal)_. Spanish: _búfer (del registro)_.

The folder of the agent's volume where the log capture writes what it receives, one per database, until the agent has
uploaded it.

### Transaction log

French: _journal_. Spanish: _registro_.

The ordered record of every change a database makes, which the agent captures continuously and a restore replays up
to the target time. The WAL in PostgreSQL. Not the container logs, nor the audit log: in French, _journal_ alone
always means the transaction log.

### Upload

French: _envoi_. Spanish: _envío_.

Sending an encrypted object to the repository. The upload lag (_retard d'envoi_) is how far the uploads are behind the
database.

### Version family

French: _famille de versions_. Spanish: _familia de versiones_.

Versions of an engine that write the same backups and the same log: a chain goes on from one to another, and a backup
restores on any of them. A change of family starts a new chain. For PostgreSQL, the
[major version](#major-version).

## Repository and trust

### age

**Tool.** French: _age_. Spanish: _age_. Core term: [encryption](#encryption).

The public-key encryption format and tool Pitrus uses, through the `age-encryption` library or the `age` binary. Its
hybrid keys protect the master key and the chain keys.

### Agent certificate

French: _certificat (de l'agent)_. Spanish: _certificado (del agente)_.

The signed document that binds an agent's identifier to its verifying key, signed by the certification key, stored
under `<agent>/agent`. An agent keeps one signing key for its whole life: a new key goes with a new agent identifier.

### Bucket

French: _bucket_. Spanish: _bucket_.

A named container of objects in object storage, which holds one or more repositories. Pitrus never deletes a bucket
and never turns its versioning off.

### Certification key

French: _clé de certification_. Spanish: _clave de certificación_.

An Ed25519 key derived from the master private key (HKDF-SHA-256, with a versioned label), which certifies the
signing keys of the agents and the interface signing key. It is never stored: the browser derives it when it needs it.

### Chain key

French: _clé de chaîne_. Spanish: _clave de cadena_.

A key pair the agent creates at the start of each chain. Its public key encrypts the backups of the chain and the log
uploaded while the chain is the latest; its private key is sealed to the master public key, stored with the chain, and
forgotten by the agent.

### Database ID

French: _identifiant de la base (`<base>`)_. Spanish: _identificador de la base de datos (`<base>`)_.

The identifier Pitrus gives a database at activation, used in the repository paths. The platform's own identifier and
the database's name are recorded next to it, so that a database can move to another platform.

### Destination

French: _destination (S3); stockage_. Spanish: _destino (S3); almacenamiento_.

Where a repository is stored: the endpoint, the bucket and the access keys, entered in Pitrus by the user.

### Digest

French: _empreinte_. Spanish: _huella_.

The cryptographic hash of an object, recorded in the index, against which the object is checked: SHA-256 of the
bytes stored, which are encrypted, so that it is checked before any key is opened. A stream being read is checked as
it goes, and fails instead of ending if its digest differs.

### Encryption

French: _chiffrement_. Spanish: _cifrado_.

The agent encrypts backups and log segments before uploading them, with public keys only, on two levels: the chain key
encrypts the objects of its chain, and the master key seals each chain key. Encryption does not prove who wrote an
object: the signed index does.

### Format version

French: _numéro de format; format versionné_. Spanish: _número de formato; formato versionado_.

The version of the repository format, carried by each signed document. Each chain also records its engine and the
engine's version. A version of Pitrus refuses a format it does not read.

### Hybrid key

French: _clé hybride post-quantique_. Spanish: _clave híbrida poscuántica_.

An age key that combines ML-KEM and X25519. The master key and the chain keys are hybrid, so that backups recorded
today stay safe from a future quantum computer.

### Index

French: _index, index signé, index de la chaîne_. Spanish: _índice, índice firmado, índice de la cadena_.

The list of the objects of a chain, each with its digest, its size, the chain key that encrypts it and its place in
the chain (full or incremental backup, basis, segment or current segment), with the chain's engine, lineage and public
key. The agent extends it at each upload with a new index part and never rewrites it; the index is what its parts give
once read in order. It also lists the log that extends the chain, whichever chain's key encrypts it. The interface and
the restore job refuse any object absent from it or that does not match it.

### Index part

French: _partie (de l'index)_. Spanish: _parte (del índice)_.

One signed document of an index, under `index/` in the chain's folder, numbered from 0: what the agent uploaded since
the previous part, and the digest of that part, so that the parts read in one order only. The first part carries the
chain's header; a part can close the index, and none follows it then.

### Interface certificate

French: _certificat de l'interface_. Spanish: _certificado de la interfaz_.

The signed document that binds an interface's identifier to its interface signing key, signed by the certification
key in a browser, stored under `interface/<interface>/certificate`. A new installation trusts the tool backups through
it, from the master key alone.

### Interface retirement

French: _retrait de l'interface_. Spanish: _retirada de la interfaz_.

The signed document that ends the trust in an interface signing key after a given time, signed by the certification
key in a browser when a backup of that interface is restored, at the time of that backup, and stored under
`interface/<interface>/retired`. No tool backup of that interface made after that time is offered to a restore: the
key of a lost server may be in other hands.

### Interface signing key

French: _clé de signature de l'interface_. Spanish: _clave de firma de la interfaz_.

The Ed25519 key with which the server signs the manifests of its tool backups, made by the server and kept in the
tool data, since it signs alone, at night. A restore makes a new one, with a new interface identifier.

### Master key

French: _clé maîtresse_. Spanish: _clave maestra_.

The key pair of an installation and its root of trust. Agents hold only its public key and seal chain keys to it. Its
private key, shown once at installation, is kept off the server, sealed by Pitrus or provided by an administrator at
each restore, and never reaches an agent or a job.

### Object

French: _objet_. Spanish: _objeto_.

One file in the repository: a backup, the basis of a backup, a segment, an upload of the current segment, an index
part, a sealed chain key, an agent state, a certificate, a tool backup (under `interface/`). An object is written
once: a key that an index lists never receives other bytes.

### Object place

French: _place d'un objet_. Spanish: _lugar de un objeto_.

What an object is in a chain, which its key tells: index, sealed key, backup, basis, segment or current segment.
Lifecycle rules select objects by place.

### Object storage

French: _stockage objet; S3 compatible_. Spanish: _almacenamiento de objetos; compatible con S3_.

An S3-compatible service that holds repositories, reached through a port of the core.

### Prefix

French: _préfixe_. Spanish: _prefijo_.

The start of the key of an object, which groups objects. The installation prefix holds a repository; each agent
writes under its own agent prefix, with an access key limited to it when the provider allows.

### Repository

French: _dépôt, dépôt S3_. Spanish: _repositorio, repositorio S3_.

Everything an installation stores in object storage, under its prefix: for each agent, its certificate, its state
and, for each database, its chains (`chains/`) and its log (`log/`); and the tool backups (`interface/`). It is
self-sufficient: a new installation that holds only the master key finds and verifies everything there, by a
[repository takeover](#repository-takeover).

### Repository takeover

French: _reprise_. Spanish: _toma del repositorio_.

A new installation, which holds only the master key, taking over an existing repository: it derives the certification
key, checks the certificates of the agents, then their indexes, and trusts no object before that.

### Rollback

French: _retour en arrière_. Spanish: _reversión_.

A signed document replaced by an older version, signed too: an index with fewer parts, an agent state of a lower
sequence. Pitrus notices it against the agent's state and against what its previous verification saw; without that
memory, a consistent rollback of a state and its indexes looks like a silent agent.

### Root of trust

French: _racine de confiance_. Spanish: _raíz de confianza_.

The master key. From it alone, an installation derives the certification key, checks the certificates of the agents,
then their indexes.

### Seal

French: _sceller, clé scellée; desceller; ouvrir (la clé maîtresse); déverrouiller_. Spanish: _sellar, clave sellada;
desellar; abrir (la clave maestra); desbloquear_.

To encrypt a key so that only a given holder can open it. A chain private key is sealed to the master public key;
Pitrus seals the master private key and a platform API key with an administrator's passkey or passphrase. Unsealing is
the reverse: the interface unseals (_descelle_) chain keys with the master key, and an administrator unlocks
(_déverrouille_) a sealed key with a passkey. Opening the master key (_ouvrir la clé maîtresse_) means making its
private key available, unsealed by Pitrus or provided by an administrator.

### Signed document

French: _document signé_. Spanish: _documento firmado_.

A JSON document of the repository signed over its exact bytes as stored: an agent certificate, an interface
certificate or an interface retirement, signed by the certification key; an index part or an agent state, signed by
the agent's key; the manifest of a tool backup, signed by the interface signing key. A reader checks the signature
before it reads the document.

### Signing key

French: _clé de signature (de l'agent)_. Spanish: _clave de firma (del agente)_.

The key pair with which an agent signs its indexes and its state, an Ed25519 key. The interface creates it in the
browser when it installs the agent, certifies the public key, its verifying key, seals the private key for each
administrator, and passes it through the agent's settings at each redeployment.

### Unlisted object

French: _objet hors index_. Spanish: _objeto fuera del índice_.

An object that no verified index lists: one dropped in the bucket by someone else, an upload of the current segment
that a later one replaced, or anything of an agent whose certificate does not verify. Pitrus never uses it.

### Verifying key

French: _clé publique de signature; clé de vérification_. Spanish: _clave pública de firma; clave de verificación_.

The public half of a signing key or of the certification key, which checks signatures: `pitrus-sign-pub1...`. The
server verifies certificates and indexes with verifying keys only.

## Restore and switchover

### Command settings

French: _réglages qui lancent des commandes_. Spanish: _ajustes que ejecutan comandos_.

Database settings that make it run a shell command or load code from another place (in PostgreSQL,
`archive_command`, `restore_command`, `ssl_passphrase_command`, libraries given by a path; the full list is in ADR
0013). A restore neutralizes them all in the configuration files it reconstructs, and overrides at each connection
those a restored database keeps in its catalog, so that a forged backup cannot run commands. The start-up of the copy
is read by the engine (`restoredStartup`, ADR 0021), which leaves them out too, but keeps the commands that only give
a secret the copy needs (`ssl_passphrase_command`, `pgsodium.getkey_script`): the start-up comes from the platform,
which only the person sets, not from a backup.

### Copy back

French: _Recopier (dans la base d'origine)_. Spanish: _Traspasar (a la base de datos original); traspaso_.

The default switchover: a copy-back check says what the copy back removes, the user confirms it and stops the
applications, the copy-back job replaces the whole content of each database of the original with that of the restored
database, one transaction per database, the user restarts the applications, and the agent takes a full backup. The
original keeps its name, its volume and its backups, and what lives outside its databases: accounts, settings,
subscriptions.

### Copy-back check

French: _contrôle de la recopie_. Spanish: _comprobación del traspaso_.

The job that runs before a copy back is confirmed and changes nothing: the databases of each side, the objects
removed, the client sessions connected to the original, the space free, the room of its lock table, and the versions the
copy would refuse, of a tool of the original's image or of an [add-on](#add-on). What makes the copy back impossible is
shown with its remedy, before any confirmation; otherwise the confirmation shows what it found, and the copy back
refuses to start if the objects removed changed since.

### Objects removed

French: _objets retirés (par la recopie)_. Spanish: _objetos eliminados (por el traspaso)_.

What the original has that the restored database does not, most likely created after the restore target: a copy back
removes them. Each is named by its kind and its name, in the engine's words.

### Data volume

French: _volume (de données)_. Spanish: _volumen (de datos)_.

The storage that holds the files of a database. A restore fills the data volume of the restored database before its
first start.

### Keep-until date

French: _date de garde; gardée jusqu'au_. Spanish: _fecha de conservación; conservada hasta_.

The date until which Pitrus proposes to keep a restored database, a week after its restore, which the person moves a
week from now. Past it, the list of restored databases flags it; nothing is deleted at that date, only by a discard.

### Not copied setting

French: _réglage non recopié_. Spanish: _ajuste no copiado_.

A running setting of the original that the platform could not give the restored database (on Dokploy, the size of the
shared memory or the log driver of the container, when the release of Dokploy did not keep it). Pitrus tells the
person of it instead of leaving it out silently.

### Original database

French: _base d'origine, originale_. Spanish: _base de datos original, original_.

The protected database a restore starts from. A restore never touches it; only a copy back changes it.

### Primary

French: _primaire_. Spanish: _primaria_.

A database that accepts writes. A restored database becomes one once it has replayed the log up to the target.

### Protection gap

French: _trou dans la protection_. Spanish: _hueco en la protección_.

A stretch of time a database cannot be restored to, though its agent runs: after a copy back that wrote more
transaction log than the database keeps for the agent, until the end of the next full backup. A copy back announces it
before the confirmation.

### Reconstruction

French: _reconstitution_. Spanish: _reconstrucción_.

Rebuilding the files of a database from the full and incremental backups of a chain, with the log it needs, ready for
the database to replay up to the target.

### Replay

French: _rejeu (du journal)_. Spanish: _reproducción (del registro)_.

The database applying the transaction log to its reconstructed files, up to the target time.

### Repoint

French: _Pointer (l'application vers la base restaurée)_. Spanish: _Redirigir (la aplicación a la base de datos
restaurada); redirección_.

The switchover in which the user points the application at the restored database and redeploys it. The agent first
abandons the original, which is stopped unless the person keeps it running; the restored database restarts with its
[working settings](#working-settings), and the agent then tracks it in a new chain.

### Restore

French: _restauration, restaurer_. Spanish: _restauración, restaurar_.

Creating a new database next to the original, as it was at the target time, from a chain and the log. The original is
not touched.

### Restore inputs

French: _entrées d'une restauration_. Spanish: _entradas de una restauración_.

What a restore gives its download, as one object of the repository under `restores/`: the objects to download, each
with its file name in the work volume, and the engine's lists, written into the work volume beside them. Neither
encrypted nor signed, they hold no secret; the restore job carries their size and digest, and refuses any other
content (ADR 0040).

### Restore mode

French: _mode de restauration_. Spanish: _modo de restauración_.

Where a restore does its work, as the engine says. Either it prepares the storage: tasks fill the data volume before
the restored database first starts, and the database replays the log itself. Or it reloads a started database: once
an empty database has started, a client loads the backup through the network and replays the log.

### Restore phase

French: _phase de restauration_. Spanish: _fase de restauración_.

The tasks of a restore job that run at one moment: before the first start of the restored database, with its data
volume mounted, or after it, through the network.

### Restore settings

French: _réglages de restauration_. Spanish: _ajustes de restauración_.

The settings a restore puts into the restored database so that it replays the log up to the target. The restore job
removes them once the database is open.

### Restore source

French: _source d'une restauration_. Spanish: _origen de una restauración_.

What a restore to one instant reads, from the index of one chain: the full backup and the incremental ones it needs,
the segments from the start of the latest backup to the first one that passes the target, and the smallest set of
chain keys that opens them. It is computed once, when the restore is planned, and kept with the procedure: a resumed
restore reads the same objects.

### Restore summary

French: _résumé_. Spanish: _resumen_.

The tables and row counts shown once the restored database is ready, to check it before a switchover, with the
settings it was started without. Read from the logs of the restore's summary task.

### Restore target

French: _cible; heure choisie_. Spanish: _objetivo; minuto elegido_.

The minute a restore brings a database back to, chosen as a local day and time and stored in UTC.

### Restore window

French: _fenêtre de restauration_. Spanish: _ventana de restauración_.

The time ranges a database can be restored to, computed from the chains in the repository: each chain from the end of
its full backup to the latest end of change times in its log run, never past now. Around a change of chain, the log
that the following chains of the same lineage list extends the run, through the chains whose full backup failed, so
that the window has no false gap. A real gap cuts it until the next full backup; a time of receipt never extends it.

### Restored database

French: _base restaurée_. Spanish: _base de datos restaurada_.

The new database a restore creates next to the original, on the same server, with its image, user, password and
running settings.

### Restored start-up

French: _démarrage de la copie_. Spanish: _arranque de la base de datos restaurada_.

The start-up settings a restored database is created with, which the engine derives from the original's: everything
that makes the original run, but the settings that run commands, neutralized, since a setting passed at start-up
overrides the files the restore neutralizes. A start-up the engine cannot read, such as a command of the user's own,
is refused, never copied as it is.

### Running settings

French: _réglages qui font tourner la base_. Spanish: _ajustes que hacen funcionar la base de datos_.

What a restored database copies from the original so that it runs the same way: command, arguments, environment,
resources, networks, mounted configuration files, server. Never what would conflict with it: published ports, host
paths, other volumes, routing labels, the platform's scheduled backups.

### Switchover

French: _bascule, basculer_. Spanish: _conmutación, conmutar_.

Making the restored database the one the applications use: copy back or repoint. Always a deliberate act, with a typed
confirmation, never automatic.

### Working database

French: _base de travail_. Spanish: _base de datos de trabajo_.

A restored database that a repoint made the one the applications use. Discarding it first makes the agent abandon it,
and its confirmation warns that the applications use it.

### Working settings

French: _réglages rendus_. Spanish: _ajustes devueltos_.

What a repoint gives back to the restored database before it becomes the [working database](#working-database): the
settings the restore kept off for good that the original runs with (archiving, logical replication, scheduled jobs,
libraries loaded at start), read from the original as it runs and from its start-up. What never comes back
(standbys, commands that give a secret, subscriptions) is said, with its remedy, before the person confirms.

## Procedures

### Access mode

French: _mode_. Spanish: _modo_.

How Pitrus reaches the platform during a procedure, chosen by the user: sealed key, disposable key or manual.

### Activate a database

French: _Activer une base; activation_. Spanish: _Activar una base de datos; activación_.

The procedure that prepares a database for protection: access rule, start-up settings, a restart after warning the
user, the activation job, then the database added to the agent's settings. It is what the user journey that protects
a database (_Protéger_) runs, and it makes a [protected database](#protected-database).

### Activation job

French: _travail d'activation_. Spanish: _trabajo de activación_.

The job that creates the replication user with the main user of the database and checks that it can connect.

### Check

French: _vérification_. Spanish: _comprobación_.

A job of a procedure whose task's exit code is an answer: 0 says yes, another code says no, every other task of the
job having to succeed. Activation checks the settings in effect before anything, and skips the configuration and the
restart when they are; a step may run only on an earlier check's answer.

### Clean up

French: _nettoyer (un geste interrompu)_. Spanish: _limpiar (una operación interrumpida)_.

What Pitrus does to a procedure stopped before its end that is not resumed: delete what it created for itself (its
jobs, the restored database of an unfinished restore, the service of an agent not installed yet and its certificate),
each step observing first what is already gone. Once its clean-up started, a procedure is never resumed. Not to be
confused with [discard](#discard), the procedure that deletes a restored database.

### Copy-back job

French: _travail de recopie_. Spanish: _trabajo de traspaso_.

The job of a copy back. In PostgreSQL, on the database image, for each database in one transaction, committed only
once the whole archive was read: everything the database holds removed, then the archive of the restored database
(`pg_dump --format=custom`) loaded into the original by `pg_restore --single-transaction`. A database a copy back from
the same restored database already replaced, whose objects are still its, is left as it is, unless the person asks to
copy every database again.

### Cursor

French: _curseur (des étapes finies)_. Spanish: _cursor (de los pasos terminados)_.

The lasting record the shell keeps of a procedure: the steps finished, in the order of the plan, the answers of its
checks and what it learnt (the reference and host name of a created database), with no secret. A resumed procedure
starts from the step after the last finished one, the only one it observes. A cursor holding every step is finished.

### Deactivate a database

French: _Désactiver une base_. Spanish: _Desactivar una base de datos_.

The procedure in which the agent abandons a database and, if the user wants, Pitrus removes its start-up settings and
access rule (with a restart).

### Derived name

French: _nom dérivé_. Spanish: _nombre derivado_.

The name of a resource an adapter creates for its own needs next to one the core named, `<name>--<word>`. A resource
name never holds two hyphens in a row, so a derived name never meets one, and the names of procedures leave room for
it.

### Destructive procedure

French: _geste destructeur_. Spanish: _operación destructiva_.

A procedure that can lose data: switchover, discarding a restored database, deletion of backups. It asks for a typed
confirmation.

### Discard

French: _Ranger; rangement_. Spanish: _Descartar; descarte_.

The procedure that deletes a restored database and its volume, when the user decides it. As a destructive procedure,
it asks for a typed confirmation.

### Disposable key

French: _clé jetable_. Spanish: _clave desechable_.

An access mode: the user creates a platform API key with an expiry for a single procedure and pastes it into Pitrus.

### Handover

French: _remise_. Spanish: _entrega_.

Giving the server the platform API key for a procedure: unlocked in the browser, or pasted when disposable. The
server holds it in memory only, for one session, 15 minutes at most, and forgets it at sign-out.

### Install an agent

French: _Installer un agent_. Spanish: _Instalar un agente_.

The procedure that creates an agent's signing key (which needs the master key to certify it), then creates and
deploys its service on the server. The interface runs it at the first protection of a database on a server without an
agent, its own server included: the catalog template installs the interface alone.

### Job

French: _travail ponctuel_. Spanish: _trabajo_.

A short-lived service the interface deploys on the platform for one procedure, then deletes with its variables. It
runs on the agent image or on the database image, with its scripts in its own definition, and installs nothing at
start. There are three: the activation job, the restore job and the copy-back job.

### Manual instruction

French: _consigne_. Spanish: _instrucción_.

What Pitrus shows the person for a step in manual mode: a message, the values and files to copy (a compose file,
settings, SQL to paste), and what the person enters back once done, such as the reference of a database they created,
which the later instructions use. An instruction that lacks a fact says so, and a secret in it is shown only on
request.

### Manual mode

French: _à la main_. Spanish: _a mano; modo manual_.

An access mode without any key: Pitrus shows each step to the person, who applies it on the platform, and follows the
progress through the repository.

### Notice

French: _avertissement_. Spanish: _aviso_.

What the person accepts before a procedure starts, or before one of its steps, asked only if that step runs: the
restart of a database. Not a typed confirmation, which destructive procedures ask for, with their own warnings.

### Observation

French: _constat_. Spanish: _observación_.

What the platform finds of a step before applying it. Done, with what the step produced; pending, with the parts that
remain, as codes the interface translates; blocked, with the reason (a name taken by something Pitrus did not create,
a data volume that is not empty, something missing, a failed job, a database Pitrus did not create) and, for a job,
its report, whose exit codes the plan reads as answers; or unknown, when the platform cannot tell, as for a restart:
the engine's check of the settings in effect then decides. Only the step a procedure is at is observed, since a
finished step may observe differently once later steps ran: the shell's cursor says which steps are finished, and a
resumed procedure observes the current step, then applies only what remains.

### Person step

French: _étape de la personne_. Spanish: _paso de la persona_.

A step of a procedure that the person does to their applications, which Pitrus never touches: stop them, restart them,
point them at another database. The interface shows it, and the person says when it is done.

### Plan

French: _plan (d'un geste)_. Spanish: _plan (de una operación)_.

The list of steps the core computes for a procedure, without side effects: platform steps, steps for the person,
operations of Pitrus on the repository, and waits on the agent's state. It also holds the notices, the typed
confirmation of a destructive procedure, and the steps that clean the procedure up.

### Procedure

French: _geste, geste d'administration_. Spanish: _operación, operación de administración_.

An administration action on the platform, as a list of steps: install an agent, set its settings, activate, restore,
copy back, repoint, deactivate, discard, delete backups. Only procedures need a platform API key, and none touches an
application.

### Redeploy

French: _redéployer_. Spanish: _volver a desplegar_.

Applying a service's new settings by deploying it again through the platform. It is how an agent receives its
settings; the database retains the log during the restart.

### Resource name

French: _nom de ressource_. Spanish: _nombre de recurso_.

The name Pitrus gives what it creates on a platform (a restored database, a job, an agent's service), derived from the
procedure: `pitrus-<purpose>-<owner>[-<detail>]`, in lower-case letters, digits and hyphens, at most 63 characters. An
interrupted step finds by this name what it already created.

### Restore job

French: _travail de restauration_. Spanish: _trabajo de restauración_.

The job that fills the data volume of the restored database: on the agent image, it downloads the chain and the log,
checks each object against the index and decrypts it with the chain keys it is given; on the database image, it
reconstructs the database and sets the target. A last service waits for the database, removes the restore settings
and counts the rows for the summary.

### Sealed key

French: _clé scellée_. Spanish: _clave sellada_.

An access mode: the platform API key of a dedicated member, kept sealed by Pitrus and unsealed for the time
of a procedure by an administrator's passkey or passphrase.

### Step

French: _étape_. Spanish: _paso_.

One action of a procedure, expressed as an intent the platform translates into an API call or a manual instruction.
Each step first checks what is already done (its [observation](#observation)), so that an interrupted procedure can
resume or clean up.

### Task

French: _tâche_. Spanish: _tarea_.

One container of a job, on the agent image or on the database image, with its script, its variables and the tasks it
waits for; it works in the data volume (before the database's first start only), in the job's work volume, or
through the network. Its last log line, `pitrus-job-result <task> <code>`,
reports its exit code, which a platform may not keep.

### Work volume

French: _volume de travail_. Spanish: _volumen de trabajo_.

A volume that belongs to a job: created with it, mounted by the tasks that need it, deleted with it. It is how the
tasks of a restore on the agent image hand what they downloaded and decrypted to those on the database image. Never
a database's data volume.

## Access to databases

### Access rule

French: _règle de connexion_. Spanish: _regla de conexión_.

The database rule that lets the replication user connect, from the platform's network only.

### Database access

French: _accès à une base_. Spanish: _acceso a una base de datos_.

The host, port, account and password with which a task or the agent reaches a database. A task the engine writes is
given it explicitly, its password as a secret variable.

### Main user

French: _utilisateur principal; mot de passe principal_. Spanish: _usuario principal; contraseña principal_.

The administrative account the platform creates with a database. Pitrus uses it only in jobs; the agent never holds
its password.

### Platform API key

French: _clé d'API de Dokploy, clé Dokploy_. Spanish: _clave de API de Dokploy, clave de Dokploy_.

The credential Pitrus uses to call the platform's API during a procedure, never kept permanently: sealed, disposable,
or none in manual mode. The agent never holds one. Shortened to _platform key_ (`platformKey`, `platform_key`) in the
code and the API.

### Replication user

French: _rôle de réplication; rôle dans la base_. Spanish: _cuenta de replicación; rol en la base de datos_.

The database user the agent connects with, limited to what replication needs. The activation job creates it; it is a
role in PostgreSQL. Its password is derived from the agent's signing key and a generation number, never stored.

### Start-up settings

French: _arguments; réglages de démarrage_. Spanish: _argumentos; ajustes de arranque_.

The settings a database is started with, set through the platform. Activation adds those the engine needs. The engine
writes them for the platform's settings channel (_canal des réglages_): as arguments of the database's command, or as
lines of its configuration file.

## Security and accounts

### Account

French: _compte_. Spanish: _cuenta_.

A person's access to the interface, through a [way in](#way-in) or a recovery code. Accounts are local to an
installation; their only role in v1 is administrator.

### Account key

French: _clé de compte_. Spanish: _clave de cuenta_.

An administrator's own hybrid key pair, created in their browser. Its public key is stored in clear; its private key
only as sealed copies, one per unlock method. The secrets an administrator holds, the master key and the platform API
key, are sealed to it. Created or replaced, it is "to be confirmed": no other administrator seals a secret to it until
one of them has checked its fingerprint with its owner and vouched for it, by sharing a secret they hold.

### Administrator

French: _administrateur_. Spanish: _administrador_.

The only role of an account in v1, which can do everything. The first account is created with the setup token; the
others are invited. A role here is a role of a Pitrus account, not a [PostgreSQL role](#role).

### Audit log

French: _journal des actions_. Spanish: _registro de auditoría_.

The record of who did what in the interface, and when: restores and switchovers, and also account creations,
sign-ins, failed sign-ins and sign-outs. Never a secret in it.

### Browser proof

French: _signature du navigateur_. Spanish: _firma del navegador_.

The signature that a browser which remembers the keys puts on each request that changes something, with a key it cannot
export, on a challenge of the server used once (ADR 0054). It shows that the request comes from the browser of the
session, and stands for the passkey on the gestures that delete nothing. A session cookie copied elsewhere lacks it.

### Browser vault

French: _coffre du navigateur_. Spanish: _caja fuerte del navegador_.

Where a browser keeps the account key at the simple level, closed by two halves: a key of the browser, which it cannot
export, and a half the server keeps with the session. Neither opens it alone; the sign-out deletes the server's half.

### Confirmation

French: _confirmation_. Spanish: _confirmación_.

A fresh assertion by a passkey of the account, or a fresh answer of its password with its code, verified by the server,
which allows one change of the keys or of a
setting that carries a secret, for five minutes and in the session that asked. A session alone changes no key. Not to
be confused with a typed confirmation, which guards a destructive procedure.

### Fingerprint

French: _empreinte_. Spanish: _huella_.

A short digest of an account public key, in five groups of four hexadecimal digits, that two administrators compare
by voice or in person before one shares the keys with the other. Its first eight digits also name the master key file.

### Invitation link

French: _lien d'invitation_. Spanish: _enlace de invitación_.

A single-use link an administrator sends to create a new account.

### Key opening

French: _ouverture des clés_. Spanish: _apertura de las claves_.

How often Pitrus asks for the keys, a setting of the installation with two levels (ADR 0054). **Simple** (French:
_Simple_, Spanish: _Simple_): signing in opens the keys, and the browser remembers them for the duration chosen.
**Strict** (French: _Strict_, Spanish: _Estricto_): the keys close after each gesture, and each gesture asks for the
passkey, or for the password. The screens do not name the levels: they ask when Pitrus should ask for the sign-in again,
once, when opening it, or at each restore and each protection.

### Passkey

French: _passkey_. Spanish: _llave de acceso_.

A way to sign in to the interface (WebAuthn), the one Pitrus advises. Its PRF extension also unseals the sealed keys. The
screens name each one after the kind of device it was made on.

### Passphrase

French: _phrase de passe_. Spanish: _frase de contraseña_.

An unlock method: what opens an administrator's account key when their passkey cannot, because the device does not
support the PRF extension of WebAuthn. At least 12 characters; Pitrus cannot recover it. The passphrase of an account
that signs in with it is its [password](#password). The screens call one that does not sign in the password of the
backups (French: _mot de passe des sauvegardes_, Spanish: _contraseña de las copias de seguridad_).

### Password

French: _mot de passe_. Spanish: _contraseña_.

A way to sign in, with the account's name: one at most per account. It also opens the account key, as the
[passphrase](#passphrase) it is. It never leaves the browser: the server checks the answer of the password key, an Ed25519
key derived from it, and cannot reset it.

### Possession proof

French: _preuve de détention_. Spanish: _prueba de posesión_.

A short message signed with the certification key derived from the master key, which shows the server that the
browser holds the master private key. It names its action, the account and the installation, and answers a challenge
of the server used once. Keeping the master key sealed, or stopping, asks for one: a stolen session cannot delete its
sealed copies.

### Recovery codes

French: _codes de secours_. Spanish: _códigos de recuperación_.

Single-use codes that sign in when nothing else does, after a loss or a change of domain, then leave fifteen minutes to
make a new way in. They stand in the [rescue file](#rescue-file); an administrator the backups are not open to yet gets
a file of codes alone.

### Rescue file

French: _fichier de secours_. Spanish: _archivo de rescate_.

The file downloaded on the first visit, and made again from the settings: the recovery codes, to sign in once every way in
is lost, and the master key, to open the backups again, or to read them without Pitrus. `age` reads it as it is. Whoever
finds it can sign in and read the backups: it is kept off the server. A new file makes the codes of the former one useless,
not its master key.

### Rescue copy

French: _copie de secours_. Spanish: _copia de rescate_.

An agent's signing key sealed to the master key, beside the copies sealed for the administrators: what lets someone who
has only the rescue file left change that agent again. The screens do not name it: they say which agents' keys the
rescue file does not give back yet.

### Sealed copy

French: _copie scellée_. Spanish: _copia sellada_.

The private key of an account key, encrypted with a key derived from one unlock method: the PRF output of one passkey,
or the passphrase. It is bound to its installation, its account and its unlock method, and opens nowhere else. Adding
a passkey adds a copy; changing the passphrase replaces its copy; no change overwrites one.

### Session

French: _session_. Spanish: _sesión_.

What keeps a person signed in to the interface after a passkey, a password or a recovery code, until sign-out or until it
expires.
A cookie holds it; the tool data keeps only its hash. At the simple level it is bound to the browser that opened it, which
signs each change.

### Setup token

French: _jeton d'installation_. Spanish: _token de instalación_.

A random token generated when Pitrus is deployed, required to create the first account, so that nobody can take it
between the deployment and the first visit.

### Start-up refusal

French: _refus de démarrer_. Spanish: _negativa a arrancar_.

What the server does when its settings are wrong, such as an origin over plain HTTP: it opens no tool data and runs
nothing, but keeps listening and serves a page that names the setting and says how to fix it (ADR 0038). Every other
route of the API answers that the server refused to start.

### TOTP

French: _TOTP_. Spanish: _TOTP_.

The code of six digits an application shows for thirty seconds (RFC 6238), asked after the password. Each code serves
once. It protects the sign-in, not the backups: no code takes part in the encryption.

### Trusted proxy

French: _proxy de confiance_. Spanish: _proxy de confianza_.

A peer whose `X-Forwarded-For` header the server believes for the address of a client: only the proxy of the
platform, named by its address or its host name in `PITRUS_TRUST_PROXY` (ADR 0039). Any other peer is the client.

### Typed confirmation

French: _confirmation tapée_. Spanish: _confirmación escrita_.

Text the user must type to confirm a destructive procedure.

### Unlock method

French: _moyen de déverrouillage_. Spanish: _método de desbloqueo_.

What opens an administrator's account key: a passkey with the PRF extension, or the passphrase. Each has its own sealed
copy; the last one of an account cannot be removed.

### Way in

French: _moyen d'entrer_. Spanish: _forma de entrar_.

What signs an administrator in: each of their passkeys, and their password, with its TOTP or alone. An account has at least
one, and its protection is that of the weakest: very strong (a passkey), strong (a password and a TOTP) or weak (a password
alone).

## Retention

### Agent key

French: _clé de l'agent_. Spanish: _clave del agente_.

An access key of the object storage given to one agent, limited to its folder, when the provider allows it. The person
creates it with the access policy Pitrus shows, and gives it on the agent's page. Without one, the agent takes the
interface's key.

### Blocking chain

French: _chaîne bloquante_. Spanish: _cadena bloqueante_.

An old chain left open, which the retention keeps with every chain after it: it stops every deletion of its database
until its agent closes it, and the overview shows it.

### Deleted chain

French: _chaîne supprimée_. Spanish: _cadena eliminada_.

A chain Pitrus deletes or deleted for the retention, recorded in the tool data with the keys of its objects before its
first object goes, so that a deletion cut short resumes and the monitoring does not take its absence for damage.
Forgotten once done and its agent's state, read, no longer names it.

### Erasure delay

French: _délai d'effacement_. Spanish: _plazo de borrado_.

After how many days at most what is deleted from a database has left its backups, counted from its deletion in the
database. Longer than the kept duration: it adds the log not yet stored, the full backup the log needs, the versions the
bucket keeps and the steps of the bucket. Computed from the rules, and shown beside every kept duration.

### History unprotected

French: _historique non protégé_. Spanish: _historial sin proteger_.

The warning every page shows while the history could be erased: when Pitrus deletes; and, whatever the retention
chosen, until a key check that concluded proves that the key may not delete, when it found that the key erases, and
when the bucket keeps no versions, where writing over an object erases it.

### Key check

French: _contrôle de la clé_. Spanish: _comprobación de la clave_.

What the interface checks of its access key: whether it deletes, whether it erases the versions a bucket keeps, and
what it may read of the bucket's versioning, object lock and lifecycle rules. It deletes a key that holds no object,
and writes nothing. Run when the storage is saved with another place or key, once a day, at the next round after a
check that failed, and on demand. A check that failed proves nothing.

### Kept duration

French: _durée gardée_. Spanish: _duración conservada_.

When Pitrus deletes, the time before now to any instant of which a restore stays possible. Pitrus deletes the oldest
chains, whole, that no restore within it needs, never the newest, an open one, nor the newest that restores. With
lifecycle rules, what the days of the rules are computed from. One for the installation, the general duration; a database
may have one of its own (_durée propre_, _duración propia_), only shorter.

### Lifecycle rules

French: _règles d'expiration_. Spanish: _reglas de ciclo de vida_.

Rules set in the bucket that delete old objects, each selecting objects by their place in a chain (backup, segment,
index...) and an age. With them, Pitrus's access keys can only write, and a stolen key cannot erase the history. A
rule that selects the index or the sealed key of a chain takes the whole chain with it. Pitrus gives the rules to set,
one per place that may expire, and reads back the rules the bucket holds to report what they would break.

### Object lock

French: _verrouillage d'objets_. Spanish: _bloqueo de objetos_.

A bucket feature that prevents objects from being deleted or overwritten for a set time, recommended with lifecycle
rules.

### Retention

French: _rétention_. Spanish: _retención_.

How long backups are kept, chosen by the user (a retention policy in the code): by lifecycle rules in the bucket, by
Pitrus with a key that can delete and a kept duration, or nothing deleted. Backups are never deleted as a side effect
of a change of settings: what a new policy would delete beyond the established one, and the window it would lose, are
shown, then confirmed by a typed confirmation.

## Monitoring

### Alert channel

French: _canal d'alerte_. Spanish: _canal de alertas_.

Where failure alerts go: a webhook address, with the message shaped for Discord, Slack, or as plain JSON. The address
is a secret, which the server keeps and never shows again.

### Alert format

French: _format d'alerte_. Spanish: _formato de alerta_.

The shape of a failure alert for its channel: a Discord message, a Slack message, or the JSON document a receiver
reads (agent, database, kind, sentence, time). A chat message never mentions anyone, and an alert never carries an
error's message.

### Alert kind

French: _sorte d'alerte_. Spanish: _tipo de alerta_.

What failed, as a stable name in the JSON document of an alert, with a neutral sentence. The agent alerts on what it
sees (the database, its log, its backups, its uploads), the interface on what it sees (a silent agent, a damaged
repository, a refused restore). Adding a kind is compatible, renaming one is not.

### Failure alert

French: _alerte d'échec_. Spanish: _alerta de fallo_.

A message sent when something fails: a missing or failed full backup, an interrupted log, a gap, upload lag, retained
log near its limit, an unreachable database, a silent agent, a damaged repository, a refused restore, a failed tool
backup. It goes once, then at most every six hours while the failure lasts, and counts as sent only once the channel
took it. Pitrus never sends a success message, nor one that says a failure is over.

### Heartbeat

French: _signe de vie_. Spanish: _señal de vida_.

A regular signal the agent sends to an external service (such as Healthchecks), which alerts when it stops, even if
the whole server is down.

### Monitoring round

French: _tour de surveillance_. Spanish: _ronda de supervisión_.

What the interface does every minute, and on demand: it lists the repository and verifies what changed since the
previous round, computes each restore window, measures each agent's silence, and sends the alerts due.

### Overdue full backup

French: _copie complète en retard_. Spanish: _copia completa atrasada_.

A full backup due for longer than the shorter of a day and half the schedule, whether it fails or does not start.
It counts from the end of the latest full backup plus the schedule, or from the moment the agent first saw one due,
so that a restart does not start it over.

### Refused restore

French: _restauration refusée_. Spanish: _restauración rechazada_.

A protected database whose start-up the engine can no longer read, as the platform now describes it, or which left
the platform's network: a restore of it would be refused. The interface checks it while it holds a platform key.

### Repository damage

French: _dépôt endommagé_. Spanish: _repositorio dañado_.

What a verification of the repository finds wrong: an object refused, missing, or a signed document rolled back.

### Sighting

French: _relevé_. Spanish: _lectura (del estado)_.

What the interface keeps of an agent's state: its last sequence, and when the interface saw it change, by its own
clock. Silence is measured from it, so that an agent's clock set wrong neither hides its silence nor makes it silent.

### Silent agent

French: _agent muet_. Spanish: _agente silencioso_.

An agent whose state the interface has seen keep the same sequence for fifteen minutes, or whose heartbeat stopped
arriving at the external service. The agent writes its state every minute.

### Upload lag

French: _retard d'envoi_. Spanish: _retraso de envío_.

How long the oldest complete segment not yet uploaded has waited. Past fifteen minutes, the agent alerts and the
overview warns, except while a lineage waits for its first full backup. See [upload](#upload).

### Warning

French: _signalement_. Spanish: _advertencia_.

What the overview shows past the agent's own thresholds, from the agent's state: upload lag past fifteen minutes, more
than 1 GiB of [retained log](#retained-log). The failures an agent finds go from the agent to the alert channel; its
state does not carry them.

## PostgreSQL terms

### LSN

**PostgreSQL.** French: _LSN_. Spanish: _LSN_. Core term: [log position](#log-position).

Log sequence number, the position of a byte in the WAL.

### Major version

**PostgreSQL.** French: _version majeure_. Spanish: _versión mayor_. Core term: the [version family](#version-family) of
the engine version each chain records (see [format version](#format-version)).

A physical backup restores only into the same major version, and an upgrade of it starts a new chain; a minor upgrade
goes on with the chain. Pitrus v1 supports
PostgreSQL 15 to 19.

### `pg_basebackup`, `pg_combinebackup`

**PostgreSQL.** Core terms: [full backup](#full-backup), [incremental backup](#incremental-backup),
[reconstruction](#reconstruction).

`pg_basebackup` takes the full and incremental backups from the agent; `pg_combinebackup`, of the same version as the
database, combines them at restore time.

### `pg_hba.conf`

**PostgreSQL.** French: _règle de connexion montée en fichier_. Spanish: _regla de conexión montada como archivo_. Core
term: [access rule](#access-rule).

The file of PostgreSQL's connection rules, mounted into the database by the platform and named by a start-up argument
(`-c hba_file=...`).

### `pg_receivewal`

**PostgreSQL.** Core terms: [log capture](#log-capture), [current segment](#current-segment).

The tool that receives the WAL over a replication slot, one process per database in the agent. The file of the
[current segment](#current-segment) ends in `.partial`.

### Recovery settings

**PostgreSQL.** Core term: [restore settings](#restore-settings).

`restore_command`, `recovery_target_time`, `recovery_target_action`, `recovery_target_timeline` and the
`recovery.signal` file, which make the database replay the WAL up to the target. The settings are removed with
`ALTER SYSTEM RESET` once the database is open.

### Replication slot

**PostgreSQL.** French: _slot (de réplication), slot `pitrus`_. Spanish: _slot (de replicación), slot `pitrus`_. No core
term; its effect is the [retained log](#retained-log).

What makes the database keep the WAL until the agent has received it, bounded by `max_slot_wal_keep_size`. The agent
removes it before it abandons a database.

### Role

**PostgreSQL.** French: _rôle_. Spanish: _rol_. Core term: [replication user](#replication-user).

A user of PostgreSQL. The replication user of Pitrus is a role with `LOGIN REPLICATION`. Not the role of a Pitrus
account ([administrator](#administrator)).

### `summarize_wal`

**PostgreSQL.** Core term: [incremental backup](#incremental-backup).

The setting (`summarize_wal=on`, from PostgreSQL 17) that makes incremental backups possible, added at activation.

### System identifier

**PostgreSQL.** French: _identifiant système_. Spanish: _identificador del sistema_. Core term: part of the
[lineage](#lineage).

The number `initdb` gives a database cluster, which its backups and its WAL carry. A volume created again gets a new
one, so that its positions never compare with the old ones.

### Timeline

**PostgreSQL.** French: _timeline_. Spanish: _timeline_. Core term: [lineage](#lineage), with the system identifier.

The branch of history a database follows. A restore or a switchover starts a new one, which the chain must follow, or
a new chain starts.

### WAL

**PostgreSQL.** French: _journal, WAL_. Spanish: _registro, WAL_. Core term: [transaction log](#transaction-log).

Write-ahead log. Its segments are 16 MB by default and are kept in `pg_wal`.

## Dokploy terms

### `appName`

**Dokploy.** No core term; its host name is the database's host.

The name of a service on its server: the Docker service or the compose project, and the host name on
`dokploy-network`. Dokploy appends six random characters to the one it is given, and keeps it: Pitrus gives the
resource name cut to 56 characters, and reads the host name of a restored database back once it is created.

### Compose service

**Dokploy.** French: _service compose_. Spanish: _servicio compose_. Core terms: [agent](#agent), [job](#job).

A service of Dokploy defined by a Docker Compose file. The agent and the jobs are compose services; a job's scripts
are in its own compose file (`configs`).

### Database service

**Dokploy.** French: _service « Database »_. Spanish: _servicio «Database»_. Core term: [database](#database).

A database created in Dokploy as a service of type Database. Pitrus v1 protects its PostgreSQL ones.

### Dedicated member

**Dokploy.** French: _membre dédié_. Spanish: _miembro dedicado_. Core term: none; its key is the
[platform API key](#platform-api-key). The screens, which stay neutral, say _the account of Pitrus on the platform_ (_le
compte de Pitrus sur la plateforme_).

A member of the Dokploy organization created for Pitrus, limited to the projects and services it is given. Its API
key has its rights. A database created after the installation must first be given to it; the databases it creates
are given to it at once.

### `dokploy-network`

**Dokploy.** No core term.

The Docker network of each Dokploy server, which the agent joins to reach the databases by name, without a published
port.

### `postgresId`, `serverId`

**Dokploy.** Core terms: [database ID](#database-id), [server](#server).

Dokploy's identifiers of a PostgreSQL database and of a remote server. `postgresId` is recorded next to the database
ID; `serverId` places an agent or a restored database on a remote server.

### Pitrus marks

**Dokploy.** French: _marques de Pitrus_. Spanish: _marcas de Pitrus_. Core terms: [resource name](#resource-name),
[observation](#observation).

The start of the description of every service Pitrus creates, `Created by Pitrus.`, and what it adds there: on a
database it created, `Settings copied by Pitrus.` once given its original's settings, `Started by Pitrus.` from its
first start and `Emptied by Pitrus.` once the wipe job emptied its
data volume before its deletion; on a job, `Deployed by Pitrus.` before it asks Dokploy to deploy it. A service with a
Pitrus name but without the first mark is not Pitrus's; a database with the first and not the second has never
started, and its data volume is empty; a job with `Deployed by Pitrus.` and no deployment yet waits in Dokploy's queue,
and is not deployed again. A file Pitrus mounts is kept by Dokploy under a name that starts with `pitrus-`: a file at
the same path without it is the user's, which Pitrus never changes.

### Project, environment

**Dokploy.** French: _projet, environnement_. Spanish: _proyecto, entorno_. No core term.

How Dokploy groups services. The interface shows them to tell where a database is; a restored database goes into the
same environment as the original.

### Task wrapper

**Dokploy.** French: _enveloppe d'une tâche_. Spanish: _envoltorio de una tarea_. Core term: [task](#task).

The script that starts each task of a job on Dokploy: it waits until the tasks it comes after have succeeded, runs the
task's script, and prints the result line last, on a line of its own. It leaves each task's exit code in the job's
control volume, a volume of the job like its work volume, and `skipped` for a task it did not run, so that the tasks
after it end too. It never runs a task twice: started again, it reports the code its task left, or `interrupted` for
a task whose container was killed before it left one.

### Template

**Dokploy.** French: _modèle (du catalogue)_. Spanish: _plantilla (del catálogo)_. No core term.

An entry of Dokploy's template catalogue, from which Pitrus is installed in one click. It installs the interface
only: each agent is then installed from the interface (see [install an agent](#install-an-agent)). Its files are in
`catalog/dokploy/blueprints/pitrus`, in the form `Dokploy/templates` takes them (ADR 0038). The domain it generates is
served over plain HTTP: Pitrus shows its [start-up refusal](#start-up-refusal) until a domain over HTTPS is set.

### Volume helper

**Dokploy.** French: _service de création du volume_. Spanish: _servicio de creación del volumen_. Core term:
[data volume](#data-volume).

A compose service that creates the data volume of a database that never started, deployed before the job that fills
it, then deleted without its volumes. Its name is derived from the job's, `<job>--volume` ([derived name](#derived-name)). The volume then belongs to no compose project that Pitrus deletes with its
volumes, and the job mounts it as external.

### Wipe job

**Dokploy.** French: _travail de vidage_. Spanish: _trabajo de vaciado_. Core terms: [job](#job),
[data volume](#data-volume).

The job that empties the data volume of a restored database before Pitrus deletes it, since Dokploy deletes a
database without its volume. Its name is derived from the database's, `<database>--wipe`
([derived name](#derived-name)).
