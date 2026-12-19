# Architecture de NeoHome

Objectif : **une domotique complète**, pour tous les protocoles, sans jamais lier l'interface ni les règles à un protocole particulier.

## Le modèle

```
Pièce ──< Appareil ──< Lectures (température, consigne, pile, état…) ──< Historique
              │
              └── Intégration (zwave · zigbee · wifi · camera · matter · virtual) + identifiant externe
```

- **Pièce** : nom, étage, ordre d'affichage.
- **Appareil** : ce qu'il est pour l'utilisateur (`kind` : vanne, prise, capteur, ouverture, fuite, caméra…), sa pièce, et **par où on lui parle** (`integration` + `externalId` : nœud Z-Wave, adresse IEEE Zigbee, IP d'un Shelly, flux d'une caméra…).
- **Lectures** : des clés métier communes à tous les protocoles. La plus récente gagne, quelle que soit la source, et tout est historisé.

L'interface et, demain, les règles de chauffage ne connaissent que ce modèle. Ajouter un protocole revient à écrire **une intégration** qui traduit ses messages en lectures, et les commandes NeoHome en ordres pour l'appareil.

## Le registre

Les pièces et les appareils sont en base (SQLite) et modifiables depuis l'interface. Au premier démarrage, `config/devices.yaml` est importé, puis la base fait foi. Le YAML garde les réglages du site (coordonnées), et `GET /api/registry/export` en produit une copie lisible pour la sauvegarde.

Retirer un appareil le masque mais **garde son historique**.

## Intégrations

| Intégration | État | Ajout d'un appareil | Prérequis |
|---|---|---|---|
| Z-Wave | Active (Z-Wave JS en direct) | Déclarer un nœud existant · inclusion et SmartStart | Clé ZST39, en place |
| Zigbee | Active dès que `ZIGBEE_MQTT_URL` est réglé (Zigbee2MQTT, `src/zigbee/`) | Ouverture du réseau (2 min) puis « Ajouter à la maison » | Clé SONOFF MG24 (pilote ember) + Zigbee2MQTT + Mosquitto, voir `infra/zigbee2mqtt` |
| Wi-Fi local | Active par défaut (`WIFI_ENABLED`, `src/wifi/`) : Shelly Gen1 à Gen4, ESPHome, WiZ | Recherche mDNS ou adresse IP, puis « Ajouter à la maison » (page Réseau) | Aucun ; ESPHome avec `web_server:` |
| Caméras | À écrire | Adresse du flux | Relais vidéo go2rtc sur le Pi |
| Matter / Thread | Matériel requis | Code d'appairage Matter | matterjs-server (TypeScript), et pour Thread une clé radio en firmware Thread + OpenThread Border Router |
| Borne de recharge (OCPP 1.6J) | Active, testée sur simulateur | La borne se connecte sur `/ocpp/<id>` ; ajoutée au registre à sa première connexion | Borne réglée sur `ws://<IP du Pi>:<OCPP_PORT>/ocpp` ([guide](borne-ocpp.md)) |
| Batteries Zendure (zenSDK) | Active, testée sur simulateur | Adresse IP dans `ZENDURE_HOSTS` | API locale activée dans l'appli Zendure (HEMS) |
| Météo | Active | – | – |

`GET /api/integrations` donne ces états en direct. L'interface ne propose que ce qui fonctionne réellement.

## Sécurité

- Accès distant uniquement par Caddy (HTTPS + authentification) ; l'API écoute sur `127.0.0.1`.
- Les requêtes qui modifient quelque chose sont refusées si elles viennent d'une autre origine que la page.
- Sur le MQTT de Z-Wave JS UI, l'écriture vers les appareils est verrouillée dans le code (`MQTT_WRITE_ENABLED`), hors liste blanche d'administration.

## Appli installable et alertes sur téléphone

- `web/public/manifest.webmanifest`, `sw.js` (service worker) et `icons/` font de l'interface une appli installable. Le service worker garde l'appli en cache, passe par le réseau d'abord pour `/api`, et affiche les alertes.
- Web Push : clés VAPID créées au premier démarrage (réglage `push.vapid`), abonnements dans la table `push_subscriptions`. Chaque alerte (`Notifier.send`) part sur les téléphones abonnés ; un abonnement qui répond 404/410 est supprimé. Le webhook (n8n…) reste possible en plus.
- Derrière Caddy en authentification basique (`AUTH_MODE=proxy`) : le manifeste est demandé avec les identifiants (`crossorigin="use-credentials"`), mais le plus fiable est de laisser passer sans mot de passe ces fichiers publics et sans données :

  ```caddy
  @public path /manifest.webmanifest /sw.js /favicon.svg /icons/*
  handle @public {
      reverse_proxy 127.0.0.1:3081
  }
  handle {
      basic_auth { … }
      reverse_proxy 127.0.0.1:3081
  }
  ```

  Sur iPhone, une appli ajoutée à l'écran d'accueil gère mal l'authentification basique : `AUTH_MODE=builtin` (comptes NeoHome par e-mail et mot de passe, session de 30 jours) y est plus confortable. Voir [comptes.md](comptes.md).
- Sur iPhone (iOS 16.4 ou plus), les alertes ne marchent qu'une fois NeoHome ajouté à l'écran d'accueil.

## Wi-Fi local (Shelly, ESPHome, WiZ)

100 % local, sans cloud ni broker : NeoHome parle HTTP directement aux appareils (`src/wifi/`).

- **Shelly Gen2/Gen3/Gen4** : RPC HTTP (`GET /shelly`, `POST /rpc` → `Shelly.GetStatus`, `Switch.Set`, `Light.Set`), relève toutes les `WIFI_POLL_SECONDS` (30 s). Lectures : `on`, `powerW`, `energyKWh`, `voltage`, `currentA`, `deviceTemperature` (température interne, jamais celle de la pièce), `wifiRssi` ; Pro 3EM : total et par phase (`powerW1..3`, `voltage1..3`, `currentA1..3`, `energyKWh1..3`, `energyReturnedKWh`) ; EM Gen3 / Pro EM (`em1`) : une voie par pince ; H&T : `temperature`, `humidity`, `battery`. Les voies suivantes d'un module multiple prennent un suffixe (`on2`, `powerW3`…), « marche / arrêt » commande la première. Mot de passe : Digest SHA-256 (utilisateur `admin`).
- **Shelly sur pile (H&T)** : il dort, la relève échoue sans le déclarer mort. Ses mesures arrivent par le **WebSocket sortant** de l'appareil (réglage « Outbound WebSocket » → `ws://<NeoHome>:<port>/wifi/shelly`, trames `NotifyFullStatus` / `NotifyStatus`). N'accepte que des adresses du réseau local ; seul un Shelly déjà ajouté écrit des lectures, un inconnu apparaît dans « trouvés ».
- **Shelly Gen1** : `/shelly`, `/status`, `/relay/<n>?turn=on|off`, authentification Basic. Prise en charge de base.
- **ESPHome** : il faut `web_server:` (version 2 ou 3) dans la configuration. NeoHome suit le flux `GET /events` (SSE) et commande `POST /switch/<entité>/turn_on|turn_off` (ou `light`). Chaque entité reçoit une clé stable, gardée dans la configuration de l'appareil : la première mesure d'un genre prend la clé commune (`temperature`, `humidity`, `powerW`, `on`, `open`…), les autres `esp_<nom>`. Identifiants d'entité ancien (`sensor-temp`) et nouveau format (`sensor/Température`, ESPHome 2026.1.3 et plus) acceptés.
- Les appareils suivis (adresse, génération, mot de passe, clés ESPHome) sont dans le réglage `wifi.devices` de la base. Le mot de passe n'est jamais renvoyé par l'API. Un appareil qui ne répond pas 3 fois de suite passe en « ne répond pas » (`nodeStatus = Dead`) ; le pilotage lui est alors refusé.
- API : `GET /api/wifi`, `POST /api/wifi/scan`, `POST /api/wifi/add {host, password?}`, `DELETE /api/wifi/devices/:id`, `POST /api/wifi/devices/:id/adopt {name, room, kind?}`. Seules les adresses du réseau local (10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10) et les noms `.local`, `.lan`, `.home` sont acceptés.

### mDNS et Docker

La recherche automatique écoute le multicast (UDP 5353 : `_shelly._tcp`, `_esphomelib._tcp`, `_http._tcp`). **Le multicast ne traverse pas le pont réseau de Docker** :

- `docker-compose.yml` (Pi5 de La Grange) est en `network_mode: host` : la recherche fonctionne. En revanche `HTTP_HOST=127.0.0.1` y rend NeoHome injoignable depuis le Wi-Fi : le WebSocket sortant des H&T ne peut pas arriver (il faudrait `HTTP_HOST=0.0.0.0` sur un port réservé au réseau local, Caddy imposant un mot de passe que les Shelly ne savent pas donner).
- `deploy/docker-compose.yml` (installation par `install.sh`) est en réseau pont avec `ports: 8080:3000` : **la recherche ne trouve rien**, l'ajout par adresse IP fonctionne (les requêtes sortantes passent), et les H&T joignent `ws://<IP du Pi>:8080/wifi/shelly`. Pour la recherche, passer `neohome` en `network_mode: host` (retirer `ports`, `HTTP_PORT=8080`) et publier le port 3000 de `zwave-js-ui` sur `127.0.0.1` (`ZWAVE_WS_URL=ws://127.0.0.1:3000`).
- **WiZ** (ampoules et prises Wi-Fi de Signify, `src/wifi/wiz.ts`) : JSON en UDP, port 38899, sans clé ni cloud. Recherche par appel diffusé (`registration`), identité par `getSystemConfig` (le nom de module dit ce que l'appareil sait faire : `RGB` couleur, `TW` blancs réglables, `DW` variation, `SOCKET` prise), état par `getPilot` à chaque relève, ordres par `setPilot`. NeoHome s'inscrit auprès de chaque appareil : les changements faits ailleurs (appli WiZ, télécommande) arrivent tout de suite sur le port UDP 38900 (`syncPilot`). Lectures : `on`, `brightness` (%), `colorTemp` (K), `color` (`#rrggbb`), `lightMode` (`white` / `color` / `scene`), `wifiRssi`. Condition : « Autoriser la communication locale » dans l'appli WiZ. `WIFI_WIZ=false` pour ne pas ouvrir ces ports.
- **HomeKit** (`src/homekit/`, `WIFI_HOMEKIT=false` pour le couper) : NeoHome tient le rôle du contrôleur (celui de l'iPhone) auprès des accessoires et des ponts « compatibles Apple Home », par exemple la passerelle de volets Bubendorff iDiamant. Tout est local, sans compte Apple. Recherche par mDNS (`_hap._tcp`, indispensable : un accessoire change de port à chaque redémarrage), appairage une seule fois avec le code à 8 chiffres (SRP-6a 3072 bits, `srp.ts`), puis à chaque connexion un échange X25519 signé Ed25519 et un tunnel ChaCha20-Poly1305 (`client.ts`). Le code n'est pas gardé ; l'identité de NeoHome (`homekit.controller`) et la clé publique de chaque pont (`homekit.bridges`) restent dans les réglages du serveur et ne sont jamais envoyées à l'interface. Un pont expose ses appareils par numéro (`aid`) ; chacun devient un appareil Wi-Fi suivi (`homekit-<pont>-<aid>`). NeoHome garde la session ouverte : le pont y pousse ses changements (volet manœuvré au mur), une relecture complète a lieu toutes les 5 minutes, et la session est rouverte à la relève suivante si elle tombe. Pris en charge : volets, stores et portes motorisés (`cover`), prises, interrupteurs, ampoules (marche / arrêt, luminosité), sondes de température et d'humidité. Un accessoire HomeKit n'accepte qu'un contrôleur : il ne doit pas être dans l'appli Maison d'Apple en même temps. Les tests parlent à un vrai accessoire tenu par `hap-nodejs` (dépendance de développement).
- **Volets, tous protocoles** : un seul ordre `{ action: "cover", value: { position } | { stop: true } }` (0 = fermé, 100 = ouvert), lectures `position`, `positionTarget`, `moving` ; action « Manœuvrer un volet » dans les scénarios. HomeKit est le premier moteur à le traduire.
- **Lumières, tous protocoles** : un seul ordre `{ action: "light", value: { on?, brightness?, kelvin?, color? } }` (`src/commands/types.ts`), borné par `cleanLight` selon ce que l'appareil annonce (`ActionSet.light`). Chaque moteur le traduit ; WiZ est le premier à le faire.
- `WIFI_MDNS=false` coupe la recherche (l'interface ne propose alors que l'adresse IP). Donner une IP fixe aux appareils sur la box reste le plus sûr ; une recherche met à jour l'adresse d'un appareil déjà suivi si elle a changé.

## Santé

`GET /api/health/report` (page « Santé ») rassemble : piles sous 20 % (et la liste des piles à prévoir, sous 30 %), appareils muets depuis plus de 2 h, nœuds Z-Wave morts, dernière sauvegarde (repère `data/last-backup.json` écrit par `deploy/update.sh`, ou archives `neohome-*.tgz` dans `BACKUP_DIR`), espace disque du volume des données, taille de la base, version (`GIT_SHA`) et durée de fonctionnement, liaisons Z-Wave et Zigbee, Linky, météo. Chaque point a un niveau (`ok`, `info`, `warn`, `alert`) et, s'il le faut, l'action à faire.

## Sonde de pièce (régulation des têtes)

Une Spirit mesure la température collée au radiateur : la pièce finit plus froide que la consigne. Dans la fiche d'une pièce, « Sonde de la pièce » choisit un thermomètre (Zigbee, Shelly H&T, appareil virtuel, Fibaro…) ; la logique est dans `src/heating/calibration.ts` (fonctions pures), appelée par le planning (`HeatingService.tick`).

- **Régulation** (`regulation` par pièce) : `none` (la sonde mesure seulement), `hysteresis` (tout ou rien, par défaut quand on active le pilotage) ou `offset` (correction douce, option avancée). Un ancien réglage `correction: true` sans `regulation` vaut `offset` ; l'API renvoie toujours `correction` (= `regulation ≠ none`) pour l'app iPhone, et un `PUT` avec seulement `correction: true` garde le mode en place (tout ou rien s'il n'y en avait pas).
- **Tout ou rien** : pièce (lissée, sonde fraîche) ≤ voulue − écart/2 → radiateur **ouvert** (consigne voulue + 4 °C, au plus le max de la tête) ; ≥ voulue + écart/2 → **fermé** (minimum de la tête : 8 °C sur la Spirit, jamais le mode arrêt) ; entre les deux, rien ne change. Écart `hysteresis` de 0,4 à 3 °C (1 °C par défaut : 20 °C → 19,5 – 20,5 °C). Mise en route ou consigne voulue changée : ouvert si la pièce est sous la consigne, sinon fermé, tout de suite ; sinon 10 min au moins entre deux bascules d'une tête. Un ordre par bascule (la consigne seule si la tête est déjà en chauffe). Hors-gel, fenêtre ouverte, sonde muette : l'état est oublié et la tête reçoit la consigne normale. Si la pièce n'a plus de consigne (dérogation finie sans programme), les têtes reprennent la dernière consigne voulue (`pilot` dans `heating.calibration`). La pièce affiche la consigne voulue ; sur la carte d'un radiateur piloté, − / + crée une dérogation de la pièce. « Vanne qui ne ferme pas » : dans une pièce en tout ou rien, la consigne demandée est la consigne voulue (pas les 8 °C du radiateur fermé).
- **Consigne de la pièce (« Manuel »)** : `manualSetpoint` dans `heating.rooms` (bornes acceptées par toutes les têtes de la pièce, pas de 0,5). C'est la température voulue d'une pièce sans programme quand aucune dérogation n'est active : priorité dérogation > mode de la maison (si la pièce le suit ; Absent = min(Éco, consigne), l'arrivée prévue reprend la consigne) > programme > consigne de la pièce > rien. Elle est fixée toute seule quand on active la régulation dans une pièce sans programme (médiane des consignes des têtes en chauffe, sinon Confort ; ligne dans le fil d'activité). Dans une pièce sans programme, − / + du planning et d'un radiateur piloté la changent (et lèvent la dérogation en cours). Sans régulation, elle s'applique comme une cible normale, sans réveiller une tête déjà à cette consigne. `null` (la valeur de toutes les pièces au déploiement) : rien n'est envoyé, comme avant. API : `PUT /api/heating/rooms/:room` `{ manualSetpoint: number | null }` (famille et admin), lue dans `GET /api/heating/rooms/:room` et `GET /api/heating`.
- **Correction douce** : consigne envoyée = consigne voulue + (température de la tête − température de la pièce), mesures lissées sur 30 min, écart limité à ±5 °C, arrondi au pas de la tête (0,5) et borné. Seule la **consigne** change (aucun paramètre Z-Wave) : ça marche avec toutes les têtes. Les têtes à capteur déporté (Fibaro) et les thermostats muraux ne sont pas corrigés.
- **Frein (piles)** : une tête n'est réveillée que pour un écart ≥ 0,5 °C et 20 min après sa correction précédente ; un changement de consigne voulue (programme, dérogation, mode) part tout de suite. Seules les têtes dont la consigne change reçoivent un ordre.
- **Repli** : sonde ou tête muette depuis plus de 45 min → consigne normale (et la pièce le dit). Une tête qui donne encore d'autres nouvelles garde sa dernière température jusqu'à 6 h (la Spirit n'envoie sa température qu'aux changements).
- **Fenêtre ouverte** : la pièce perd 1 °C en 10 min pendant la chauffe → hors-gel 15 min, puis reprise ; nouvelle surveillance seulement quand la pièce ne refroidit plus.
- **Panne de chauffe** : pièce 1,5 °C sous la consigne pendant 2 h, montée de moins de 0,3 °C → une alerte (au plus une toutes les 12 h par pièce).
- Réglages : `heating.sensors` ; état (dernières corrections, fenêtre, panne) : `heating.calibration` ; événements du fil d'activité : `heating.events`. API : `GET/PUT /api/heating/rooms/:room/sensor` (famille et admin), état dans `GET /api/heating/rooms/:room` (`calibration`).
- Simulateur : la Spirit lit plus chaud que l'air de la pièce quand elle chauffe. Pour essayer, créer un appareil virtuel « calcul » en °C dans le salon (ou inclure le multicapteur Aeotec, qui suit l'air du salon) et le choisir comme sonde.

## Radiateur de décharge

`src/heating/relief.ts`. Tant que la prise de la chaudière est allumée, le circulateur doit trouver une
vanne ouverte. L'utilisateur désigne une tête (Chaudière → « Radiateur de décharge », site et appli
iPhone ; réglage `heating.relief`). Chaque minute, `ReliefGuard` regarde l'ouverture de toutes les têtes
(`valvePosition`, sinon consigne contre température) :

- toutes fermées depuis 2 min : la tête désignée reçoit sa consigne la plus haute ; elle est rendue au
  planning quand une autre vanne reste ouverte 5 min, ou dès que la chaudière est coupée ;
- pile de la tête désignée à 10 % ou moins : elle est laissée en hors-gel et une autre tête (la meilleure
  pile parmi celles qui répondent) prend le relais, avec une alerte ;
- une tête qui ne confirme pas son ouverture en 10 min est relâchée et la suivante est essayée ; si
  aucune ne confirme et que toutes sont connues fermées, la prise de la chaudière est coupée, avec une
  alerte (jamais si une tête ne donne plus de nouvelles : on ne sait pas si l'eau passe).

Le planning n'envoie rien aux têtes tenues par la règle (`HeatingDeps.held`), et la tête forcée ne compte
pas comme une « demande de chaleur » pour l'alerte brûleur. La règle logicielle ne remplace pas un bypass
hydraulique : une tête sans pile ou hors de portée reste dans sa dernière position.

Les piles des têtes sous 20 % déclenchent une alerte sur le téléphone (`LinkWatch`, une fois par pile,
levée à 25 %), en plus de la ligne de la page Santé.
