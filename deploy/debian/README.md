# NeoHome en paquet Debian (.deb)

Pour Raspberry Pi OS, Debian et Ubuntu, sans Docker : le paquet apporte son propre Node.js et les
pilotes des clés Z-Wave (Z-Wave JS) et Zigbee (Zigbee2MQTT, avec le serveur MQTT mosquitto).
Il faut Debian 11 « Bullseye » ou plus récent.

| Fichier | Pour |
|---|---|
| `neohome_…_arm64.deb` | Raspberry Pi 3, 4, 5 et Zero 2 avec Raspberry Pi OS **64 bits** |
| `neohome_…_armhf.deb` | Raspberry Pi OS **32 bits** |
| `neohome_…_amd64.deb` | PC et mini-PC |

Pour savoir lequel prendre, sur la machine : `dpkg --print-architecture`.

## Installer

```bash
sudo apt install ./neohome_*_arm64.deb
```

`ffmpeg` et `mosquitto` sont installés avec le paquet (recommandés). `ffmpeg` sert à afficher l'image des caméras qui ouvrent un flux vidéo local ; `mosquitto` est le serveur MQTT local par lequel passe le Zigbee. Sans eux, tout le reste fonctionne.


L'appli web est ensuite sur `http://<adresse de la machine>:8080`. Les clés Z-Wave et Zigbee
branchées sont détectées à l'installation ; branchées après coup : `sudo neohome-setup`.
Une clé Sonoff passée en Thread (Matter) n'est jamais prise pour une clé Zigbee quand le routeur
Thread l'utilise déjà ; pour le dire explicitement : `sudo neohome-setup --thread <port>`.

## Matter et Thread

Le contrôleur Matter (matter-server, du projet matter.js) est dans le paquet, coupé par défaut :

```bash
sudo apt install bluez            # Bluetooth, pour appairer les appareils neufs
sudo neohome-setup --matter
```

Les appareils Thread (ampoules IKEA, capteurs sur pile) demandent en plus une clé en firmware
OpenThread RCP et un routeur de bordure Thread (OpenThread Border Router) qui publie son API
REST sur `http://127.0.0.1:8081` : `neohome-setup --matter` le détecte et transmet son réseau aux
appareils à chaque appairage. On appaire depuis Réseau → Matter, avec le code à 11 chiffres
imprimé sous le QR code de l'appareil.

## Au quotidien

| | |
|---|---|
| Réglages | `/etc/neohome/neohome.env`, puis `sudo systemctl restart neohome` |
| Données (base, sauvegardes) | `/var/lib/neohome/data` |
| Clés de sécurité Z-Wave | `/etc/neohome/zwave.env` — repris dans chaque sauvegarde NeoHome |
| Réseau Zigbee (clés comprises) | `/var/lib/neohome/zigbee/configuration.yaml` — repris dans chaque sauvegarde NeoHome |
| Réseau Matter (clés comprises) | `/var/lib/neohome/matter` — repris dans chaque sauvegarde NeoHome |
| Journal | `journalctl -u neohome -f`, `journalctl -u neohome-zwave -f`, `journalctl -u neohome-zigbee -f`, `journalctl -u neohome-matter -f` |
| Mettre à jour | installer le paquet plus récent par-dessus : réglages et données sont gardés |
| Désinstaller | `sudo apt remove neohome` (garde réglages et données) ou `sudo apt purge neohome` (efface tout) |

## Fabriquer le paquet

```bash
npm ci && npm run build && (cd web && npm ci && npm run build)
deploy/debian/build.sh arm64     # ou armhf, amd64
```

Le paquet sort dans `deploy/debian/out/`. Rien n'est compilé : il se fabrique sur n'importe quelle
machine Linux, les modules natifs étant pris précompilés pour l'architecture visée.

## Ce que ce paquet ne fait pas encore

- le routeur de bordure Thread lui-même (à installer à part, par exemple l'image Docker officielle d'OpenThread) ;
- l'assistant local (EmbeddingGemma), trop lourd pour un Raspberry Pi 3 ;
- les mises à jour automatiques.
