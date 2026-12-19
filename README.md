# NeoHome

La maison connectée, simple. NeoHome pilote le chauffage, surveille la chaudière, lance des scènes et des scénarios, et ajoute un appareil Z-Wave en un bouton : il lit tout ce que l'appareil sait faire, tu gardes ce qui t'intéresse.

Né dans une maison de l'Aubrac, à 950 m, où l'hiver ne pardonne pas une chaudière en panne.

## Installer

Trois parties, installées séparément :

| Partie | Toujours ? | Comment |
|---|---|---|
| **Serveur + appli web** (toutes les fonctions, sur ordinateur, tablette et téléphone) | oui | installateur Linux ou Windows ci-dessous |
| **Appli box Android TV** | au choix | posée sur la box par l'installateur, par le réseau |
| **Appli iPhone** | au choix | App Store (avant-première : TestFlight) ; alertes sans aucun réglage |

### Raspberry Pi, Debian, Ubuntu

Raspberry Pi 4/5 (Raspberry Pi OS 64 bits) ou mini-PC sous Debian/Ubuntu, clé Z-Wave branchée :

```bash
curl -fsSL https://raw.githubusercontent.com/neohome-app/neohome/main/deploy/install.sh | sudo bash
```

Le script demande d'abord les applis voulues en plus de l'appli web (box Android TV, iPhone), puis installe Docker si besoin, détecte la clé Z-Wave, génère les clés de sécurité du réseau, démarre NeoHome, le pilote Z-Wave JS et la compréhension locale de l'assistant (EmbeddingGemma, ~330 Mo, si la machine a au moins 1,5 Go de mémoire ; `NEOHOME_ASSISTANT=0` pour s'en passer), et programme une mise à jour chaque dimanche (sauvegarde avant, retour arrière automatique si ça ne redémarre pas). Il peut être relancé sans risque. Sans clavier : `NEOHOME_TV=1 NEOHOME_IPHONE=1`.

Une box Android TV plus tard : `sudo bash /opt/neohome/tv.sh` (elle est trouvée toute seule sur le réseau ; il faut seulement activer une fois le débogage dans ses options pour les développeurs, sinon l'appli s'installe avec *Downloader* depuis `http://<NeoHome>:8080/downloads/neohome-tv.apk`).

> Tant que le dépôt est privé, l'image `ghcr.io/chris926867/neohome` l'est aussi : `docker login ghcr.io` avant d'installer.

### Windows 10 / 11

`NeoHome-Setup.exe` (version GitHub « windows-latest », reconstruite à chaque envoi sur `main` et essayée en CI : installation, NeoHome répond, désinstallation). Installation native, sans Docker : NeoHome, le pilote Z-Wave (Z-Wave JS UI) et l'assistant local tournent comme services Windows et redémarrent tout seuls. L'installateur propose les applis (web toujours, box Android TV, iPhone) et la clé Z-Wave dans la liste des ports COM. Données dans `C:\ProgramData\NeoHome`, gardées à la mise à jour (relancer le nouvel installateur) et à la désinstallation.

### Ensuite

Ouvre `http://<adresse-de-la-machine>:8080` : un assistant demande le nom de la maison, la commune, les pièces et un mot de passe. C'est tout.

## Ce que fait NeoHome

| | |
|---|---|
| **Maison** | Chaque pièce prend la couleur de sa température. Écart dedans/dehors, état du brûleur, scènes en un clic. |
| **Pièces** | Historique (température, consigne, dehors, périodes de chauffe), réglage des radiateurs. Sonde de pièce qui corrige les têtes (elles mesurent près du radiateur), détection de fenêtre ouverte, alerte si une pièce ne chauffe plus. |
| **Appareils** | Toutes les infos découvertes, à garder ou masquer ; graphique de chaque mesure ; ping, relecture, ré-interview. |
| **Chaudière** | Brûleur en marche ou non, déduit de la seule consommation de sa prise (seuils appris sur l'installation) ; cycles, cycles courts, allumages ratés, brûleur qui ne démarre plus alors que la maison a froid. |
| **Réserve de fioul** | Litres restants estimés à partir du temps de marche du brûleur : tu relèves la jauge et notes les livraisons, NeoHome apprend le débit du brûleur (L/h) entre deux relevés, calcule la consommation par jour, la date où la réserve sera atteinte (en tenant compte des prévisions météo quand il a assez d'historique) et prévient une fois quand il faut commander. API : `GET /api/fuel`, `POST /api/fuel/readings`, `DELETE /api/fuel/readings/:id`, `PUT /api/fuel/settings`. |
| **Automatismes** | Scènes réglées pièce par pièce ou par étage ; scénarios « quand → si → alors » (seuil, état, heure ; scène, consigne, prise, alerte, attente). |
| **Météo** | Prévisions Météo-France (Open-Meteo), gel et neige à 7 jours. |
| **Réseau** | Inclusion S2 avec code, exclusion, nœuds morts, état de chaque nœud. Zigbee (Zigbee2MQTT). Wi-Fi local : Shelly, ESPHome et WiZ trouvés sur le réseau ou ajoutés par adresse IP, sans cloud. HomeKit en local (passerelle de volets Bubendorff iDiamant…) : appairage par le code à 8 chiffres, volets pilotés et suivis en direct. Lumières : luminosité, blancs et couleurs. |
| **Alertes** | Gardées dans NeoHome, envoyées en notification sur les téléphones abonnés (appli installable, Web Push) et, au choix, à un webhook (workflow n8n → Telegram…). |
| **Électricité** | Linky (veille, courbe de charge), comparaison des contrats ; borne de recharge en OCPP (état, recharges, démarrer / arrêter / limiter, conseil solaire) et batteries Zendure — voir [`docs/borne-ocpp.md`](docs/borne-ocpp.md). |
| **Assistant** | Une bulle de discussion : « mets la cuisine à 20 degrés », « tous les matins à 7 h rallume la chaudière », « on se les gèle au salon ». Il montre toujours ce qu'il a compris avant d'agir. Trois étages : des règles (instantané), puis **EmbeddingGemma en local** pour le français de tous les jours, puis, en option, une IA en ligne avec ta clé — voir [`docs/assistant.md`](docs/assistant.md). |
| **Sauvegardes** | Archive complète chaque nuit (base, réglages, clés et réseaux Z-Wave, Zigbee et Matter), chiffrée, gardée 7 jours / 4 semaines / 6 mois, envoyée vers Google Drive, Dropbox, SFTP, S3, WebDAV ou une clé USB ; retour en arrière en un clic, et machine neuve remise sur pied par `sudo neohome-setup --restore`. Voir [docs/sauvegardes.md](docs/sauvegardes.md). |
| **Santé** | Une page qui dit ce qui demande de l'attention, avec quoi faire : piles à changer au prochain passage, appareils muets ou morts, sauvegarde, disque, liaisons (Z-Wave, Zigbee, Linky, météo). |

Les valeurs arrivent en temps réel (WebSocket Z-Wave JS) ; à l'ouverture de l'interface, NeoHome réinterroge les vannes.

## Architecture

```
Appareils ──Z-Wave──▶ Z-Wave JS UI (conteneur, image officielle, à jour)
                          │ WebSocket (protocole zwave-js-server)
                          ▼
                       NeoHome ── SQLite (appareils, entités, historique, scènes, scénarios)
                          │ HTTP + flux temps réel
                          ▼
                    Interface web (Svelte)
```

La radio n'est pas réinventée : Z-Wave JS est le pilote libre de référence, avec sa base de milliers d'appareils. NeoHome se charge du reste.

App iPhone (SwiftUI, compilée par Codemagic, sans Mac) : voir [`ios/README.md`](ios/README.md).

Modes Z-Wave (`ZWAVE_MODE`) :
- `direct` : Z-Wave JS UI autonome (installation normale) ;
- `mqtt` : Z-Wave JS UI écouté par MQTT ;
- `simulator` : réseau simulé, pour essayer NeoHome sans matériel ;
- `none`.

## Essayer sans matériel

```bash
npm install && (cd web && npm install && npm run build)
ZWAVE_MODE=simulator AUTH_MODE=proxy npm run dev
# http://localhost:3000
```

Le simulateur reproduit le réseau de La Grange (vannes Spirit, prise chaudière, répéteur), avec 3 jours d'historique ; l'inclusion fait apparaître une tête Fibaro puis un multicapteur Aeotec.

## Développement

```bash
npm test                    # serveur (vitest)
cd web && npm run dev       # interface, branchée sur un serveur local (port 3999)
cd web && npm run check     # vérification Svelte/TypeScript
```

## Installation de La Grange (Pi5)

NeoHome tourne en Docker (`ZWAVE_MODE=direct`, `AUTH_MODE=proxy` derrière Caddy, API sur `127.0.0.1:3081`), à côté de Z-Wave JS UI, Mosquitto et Zigbee2MQTT (`infra/`).

```bash
cd ~/apps/neohome && git pull && GIT_SHA=$(git rev-parse --short HEAD) docker compose up -d --build
```

Le conteneur `neohome-embed` (EmbeddingGemma) écoute sur `127.0.0.1:1237` et sert aussi la mémoire d'OpenClaw (provider `embed-local`, sans `command`, qui pointe sur cette adresse) : un seul modèle chargé pour toute la maison.

## Licences

NeoHome télécharge à l'installation le modèle **EmbeddingGemma 300M** de Google (format GGUF, via llama.cpp). Il n'est pas inclus dans ce dépôt. Son usage est soumis aux [conditions d'utilisation de Gemma](https://ai.google.dev/gemma/terms) et à sa [politique d'usage](https://ai.google.dev/gemma/prohibited_use_policy).
