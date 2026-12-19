# Sauvegardes

Réglages → **Sauvegardes**. Chaque nuit (03 h 30 par défaut) et sur bouton, NeoHome fait une **archive complète** :

| Dans l'archive | Pourquoi |
|---|---|
| `neohome.db` | Appareils, pièces, scénarios, planning, historique, comptes, réglages (sans le journal brut des messages radio, qui se reconstitue) |
| `config/devices.yaml` | Registre d'origine |
| `extra/…` | Les réglages de la machine et les réseaux radio (voir ci-dessous). Sans eux, une machine neuve devrait réappairer tous les appareils. |
| `manifest.json` | Version, date, type d'installation, liste des fichiers |

Ce que contient `extra/` dépend de l'installation :

| Installation | Dans `extra/` | À régler |
|---|---|---|
| **Paquet** (`apt`, Raspberry Pi, mini-PC) | `etc/` : `/etc/neohome` (réglages, **clés S0/S2 du Z-Wave**) ; `zwave/`, `zigbee/` (**clé du réseau Zigbee**, appareils appairés, sauvegarde de la clé USB) et `matter/` : les dossiers de `/var/lib/neohome` | Rien : c'est automatique |
| **Docker** | Tout ce qui est monté dans `BACKUP_EXTRA_DIR` : dossier et clés du réseau Z-Wave, `.env`, `.env.zwave`, `.env.compose` | Les montages de `docker-compose.yml` |

La page Sauvegardes dit ce que la dernière archive a emporté (« avec la base : réglages, Z-Wave, Zigbee, Matter ✓ »), ou prévient si elle ne contient que la base.

Avec une **phrase secrète**, l'archive est chiffrée (AES-256-GCM, clé dérivée par scrypt) : fichier `.nhb`. Sans phrase : `.tgz` en clair, et **rien ne part hors de la machine**.

## Où elles vont

- **Sur la machine** : `data/backups`, conservation 7 jours + 4 semaines + 6 mois (17 fichiers au plus).
- **Hors de la machine**, une ou plusieurs destinations, chacune avec un bouton **Tester**, toujours chiffrées, avec la même conservation et une alerte (notification, webhook) si un envoi échoue :

| Destination | À saisir |
|---|---|
| **SFTP** (VPS, autre serveur, NAS) | serveur, port, utilisateur, mot de passe ou clé privée, dossier. L'empreinte du serveur est retenue au premier test, puis vérifiée. |
| **S3** (Backblaze B2, Scaleway, OVH, Wasabi, AWS, MinIO) | adresse (endpoint), région, compartiment, dossier, clé d'accès et clé secrète. Une clé limitée à ce compartiment suffit. |
| **Google Drive** | « Se connecter à Google », puis saisir le code affiché sur google.com/device (téléphone ou ordinateur). NeoHome crée un dossier `NeoHome` dans Mon Drive et ne voit que ce dossier (portée `drive.file`). |
| **Dropbox** | clé de l'app Dropbox, sous-dossier (une maison par sous-dossier si plusieurs installations partagent un compte), puis « Ouvrir Dropbox », autoriser, coller le code affiché. NeoHome n'a accès qu'à son dossier `Applications/…`. |
| **WebDAV** (Nextcloud, Synology, kDrive, pCloud, Koofr) | adresse du dossier, identifiant, mot de passe d'application |
| **Dossier / clé USB** | chemin vu depuis le conteneur (monté dans `docker-compose.yml`) |

### Créer le client Google (une fois)

La connexion se fait comme sur une télé : pas d'adresse de retour, donc ça marche sur une box à la maison. Il faut un client OAuth Google de type **Périphériques d'entrée TV et limitée** (libellé de la console en français, relevé le 17/12/2026 ; *TVs and Limited Input devices* en anglais) :

1. <https://console.cloud.google.com/projectcreate> : créer un projet (ex. `NeoHome`).
2. Activer l'**API Google Drive** pour ce projet.
3. **Google Auth Platform → Premiers pas** : nom, e-mail, type *Externe*. Puis page **Audience** : s'ajouter dans **Utilisateurs tests**, ou **Publier l'application**. Publier demande d'abord, page **Branding**, l'adresse d'un site et de ses règles de confidentialité (constaté le 17/12/2026 : le bouton reste grisé sans elles). En mode « Test », Google coupe l'accès au bout de 7 jours. La portée `drive.file` est non sensible : pas de vérification Google à passer.
4. **Clients → Créer un client → Périphériques d'entrée TV et limitée** : copier l'identifiant et le code secret.

Les coller dans la destination, ou, pour les proposer d'office sur une installation, les mettre dans `GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET`. Pour ce type de client, Google considère le « secret » comme non confidentiel (il est livré avec l'appareil).

### Le client Google et la clé Dropbox de Neovation, livrés avec NeoHome

Pour que personne n'ait à faire ce qui précède, NeoHome peut embarquer le client Google et la clé Dropbox de Neovation. L'utilisateur ne voit alors plus que « Se connecter à Google » et un code à saisir.

- Trois secrets dans le dépôt GitHub (Settings → Secrets and variables → Actions) : `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `DROPBOX_APP_KEY`. Google va par deux ; Dropbox est indépendant.
- À la fabrication (paquets Debian, image Docker, installateur Windows), `scripts/connexions.mjs` les écrit dans `connexions.json`, rangé dans le dossier de l'appli à côté de `VERSION`. Rien dans le code source, et le journal de fabrication ne montre jamais les valeurs.
- Au démarrage, NeoHome lit ce fichier (`src/builtin.ts`). Un réglage de l'installation (`GOOGLE_DRIVE_CLIENT_ID`…, `DROPBOX_APP_KEY`) passe devant.
- Sans ces secrets, rien ne change : pas de fichier, et chacun crée son client comme ci-dessus.
- L'essai 4 des paquets vérifie le trajet entier : secrets présents → l'appli installée propose bien la connexion d'office ; absents → elle ne la propose pas.

Côté Google, le projet doit être **publié** (pas « Test » : accès coupé au bout de 7 jours, et 100 comptes au plus). La portée `drive.file` figure dans la liste des portées permises pour ce type de client et elle est non sensible : pas de vérification Google obligatoire. Pour afficher le nom et le logo NeoHome sur l'écran de Google, il existe une vérification « de marque », plus légère.

### Créer l'app Dropbox (une fois)

La page de Dropbox s'affiche dans la langue du compte. Libellés relevés le 17/12/2026 sur la page en français (les libellés anglais d'origine entre parenthèses) :

1. <https://www.dropbox.com/developers/apps/create> → **Accès à portée limitée** (*Scoped access*, le seul choix) → **Dossier de l'application** (*App folder*, et non « Intégralité de la Dropbox ») → nom (ex. `NeoHome Sauvegardes`).
2. Onglet **Autorisations** (*Permissions*) : cocher `files.metadata.read`, `files.content.write`, `files.content.read`, `account_info.read`, puis **Enregistrer les modifications**.
3. Onglet **Paramètres** (*Settings*) : copier la **Clé de l'application** (*App key* ; pas besoin du code secret : connexion PKCE). La coller dans la destination (les étapes sont aussi rappelées dans l'interface, dans la langue de l'utilisateur), ou, pour la proposer d'office, la mettre dans le secret `DROPBOX_APP_KEY` du dépôt.

Chaque utilisateur peut ainsi utiliser sa propre app Dropbox : aucune app « officielle » NeoHome n'est nécessaire.

En mode développement, une app Dropbox est limitée à quelques comptes ; pour la proposer à tout le monde, demander la mise en production de l'app à Dropbox.

## Restaurer

### Revenir en arrière sur la même machine

Dans la liste « Sur la machine », **Restaurer**, ou **Restaurer depuis un fichier…** (sauvegarde récupérée d'une destination). NeoHome fait d'abord une sauvegarde de l'état actuel, garde l'ancienne base dans `data/backups/avant-restauration-….db`, puis redémarre (une minute environ).

D'ici, **seule la base** est remise en place : appareils, pièces, scénarios, planning, historique, comptes. Les réseaux radio et les réglages de la machine ne bougent pas : ils n'ont pas changé.

### Machine neuve (carte SD morte, nouveau Raspberry Pi)

**Installation par paquet.** Installer NeoHome normalement, copier la sauvegarde sur la machine, puis :

```bash
sudo neohome-setup --restore /chemin/neohome-20261215-0330.nhb
```

Le fichier peut être un `.nhb` (chiffré) ou le `.tgz` du bouton « Télécharger » d'une maison sans phrase secrète. Pour un `.nhb`, la phrase secrète est demandée (ou donnée dans `NEOHOME_RESTORE_PASS`, jamais en argument) ; un `.tgz` se restaure directement. La base, les réglages, les clés Z-Wave, le réseau Zigbee et Matter reviennent à leur place avec les bons droits, puis le réglage normal reprend : les ports des clés USB sont redétectés. Rebrancher les **mêmes clés USB** : les appareils répondent sans réappairage. Une mauvaise phrase secrète ne pose rien.

**Installation Docker.**

```bash
curl -fsSL https://raw.githubusercontent.com/neohome-app/neohome/main/deploy/install.sh -o install.sh
sudo NEOHOME_RESTORE=/chemin/neohome-20261105-0330.nhb NEOHOME_RESTORE_PASS='phrase secrète' bash install.sh
```

**D'un type d'installation à l'autre** (une sauvegarde Docker restaurée sur un paquet) : la base est reprise ; les réglages et le réseau Z-Wave, rangés autrement, sont laissés de côté et la commande le dit. Passer La Grange de Docker au paquet demandera donc de reporter les clés Z-Wave à la main, sur place.

**À la main** : `node dist/tools/restore-backup.js sauvegarde.nhb --paquet` (paquet) ou `node dist/tools/restore-backup.js sauvegarde.nhb /opt/neohome` (Docker), NeoHome arrêté.

Chaque destination a un interrupteur **Ménage là-bas** (conservation 7/4/6). Il est coupé pour les destinations reprises d'une ancienne version, pour ne pas effacer l'historique déjà envoyé.

Si des fichiers à sauvegarder sont illisibles (droits), la page le signale : `sudo neohome-setup` (paquet) ou `install.sh` (Docker, `.env*` en 640 root:1000) remet les droits.

Attention, une réinstallation restaure aussi `.env.compose`, donc le chemin de l'ancienne clé Z-Wave : avec une nouvelle clé USB, corriger `ZWAVE_DEVICE` dans `/opt/neohome/.env.compose`.

## Installations existantes

Les montages `extra` sont dans `deploy/docker-compose.yml` depuis cette version : relancer `install.sh` les ajoute (rien n'est perdu). Pi5 de La Grange (transition Jeedom) : voir les lignes commentées de `docker-compose.yml` pour monter le dossier de Z-Wave JS UI.
