# NeoHome pour iPhone

App iPhone native (SwiftUI, iOS 17 et plus) qui parle au même serveur NeoHome que l'app web.
Pas de Mac nécessaire : le projet Xcode est écrit à la main et c'est **Codemagic** qui compile,
teste, prend les captures d'écran et envoie sur TestFlight (même méthode qu'Oenalto).

## Ce que fait l'app (1.18)

Nouveau en 1.18 (avec un serveur qui connaît les niveaux ; sur un serveur plus ancien, l'accueil reste comme avant) :

- **Accueil vivant** : les pièces sans appareil ne s'affichent plus ; chaque carte montre ce qui vit
  dans la pièce — lampes et prises en boutons (un toucher allume ou éteint), caméra, porte, volet en
  petites icônes, voyant de présence. Sans thermomètre, la carte dit ce qui est allumé
  (`RoomCard`, `RoomTile`, `HomeLayout`, dans `HomeView.swift`).
- **Réorganiser** (admin) : l'ordre des niveaux et des pièces, créer un niveau ou une pièce, changer
  une pièce de niveau, supprimer un niveau vide (`ArrangeSheet`). L'ordre est celui du site.
- **Caméra** : un appui bref fait un petit pas (arrêté par le serveur), un appui gardé fait tourner
  jusqu'au relâchement ; « Mode privé » devient le bouton « Masquer la caméra ».
- **Pièce** : capteur d'ambiance en couleurs, cadran d'une lampe éteinte assombri plutôt que gris.

Depuis la 1.17 :

- **QR code Matter** : dans « Ajouter un appareil », quand la maison a un contrôleur Matter, on scanne
  le QR code de l'appareil (ou on tape le code à 11 chiffres) et l'appairage part. Marche pour les
  appareils Matter en Wi-Fi comme en Thread. L'app demande l'accès à la caméra à ce moment-là.
- **Capteurs en carte** : dans la pièce, un capteur de présence ou d'ambiance (Aeotec MultiSensor…) a
  la même carte que sur le site — présence et dernier passage, puis une tuile par mesure
  (température, humidité, luminosité, pile) (`SensorCard`, dans `RoomDetailView.swift`).

Depuis la 1.16 :

- **Cadran de luminosité** : une lampe qui ne règle que son intensité a le même cadran en fer à
  cheval que les blancs, du sombre au plein feu, à la place du curseur.
- **Réglages qui tiennent** : après un réglage, la valeur demandée reste affichée jusqu'à ce que la
  lampe la confirme (8 s au plus) ; le curseur ne repasse plus par l'ancienne valeur.

Depuis la 1.15 :

- **Mes maisons sur l'accueil** : avec plusieurs maisons, une rangée de boutons en haut de l'accueil
  passe de l'une à l'autre d'un toucher (la liste se gère toujours dans Réglages → Mes maisons).
- **Lumières** : dans la pièce et sur la fiche de l'appareil, la même carte que sur le site —
  marche / arrêt, luminosité, cadran des blancs (chaud ↔ froid), couleurs, scènes et minuterie
  quand la lampe en a (`LightCard.swift`).
- **Caméras** : l'image en direct dans la pièce (une image rafraîchie en continu, pas encore la
  vidéo), plein écran, rotation tant qu'on appuie et mode privé pour les caméras qui les proposent
  (`CameraCard.swift`). L'identifiant du flux d'une caméra locale se saisit une fois sur le site.

Quatre onglets : **Maison · Pièces · Énergie · Plus** (depuis la 1.10 ; les scénarios et l'activité sont dans Plus). Les invités gardent leur écran à eux
(leurs pièces seulement) ; les tablettes murales ne se connectent pas dans l'app.

- **Connexion** : adresse du serveur (préremplie avec `https://maison.exemple.fr`, modifiable
  pour une autre maison), e-mail, mot de passe. La session est le cookie du serveur, gardé par iOS :
  pas besoin de se reconnecter à chaque ouverture. Le mot de passe n'est jamais enregistré.
- **Accueil** : dedans / dehors (avec la météo), scènes (avec confirmation), mode de la maison
  (Présent, Absent, Hors-gel, « Arrivée prévue »), carte chaudière (touche-la pour la page
  Chaudière), tuiles des pièces, cloche des alertes et accès aux réglages.
- **Pièces** : chaque pièce en une ligne (température, consigne, programme ou dérogation).
  **Fiche d'une pièce** : la consigne en grand entre − et + (on peut appuyer plusieurs fois, l'envoi
  part après une petite pause), Confort / Éco / Nuit / Hors-gel, « Revenir au programme », choix du
  programme de la pièce, **historique** (6 h / 24 h / semaine : température colorée, consigne en
  marches, dehors, fond orangé quand la chaudière chauffe), les **radiateurs** de la pièce avec
  réglage direct (consigne, modes, « Relire »), les autres appareils, et la **sonde de pièce**
  (choix du thermomètre, correction des têtes, détection de fenêtre ouverte).
- **Énergie** : la chaudière en bref, la **réserve de fioul** (1.2), l'électricité (Linky : veille, mois avec l'évolution sur un an,
  depuis janvier, index, jour par jour sur 2 mois, courbe de charge sur 7 jours) et « quel contrat
  te coûte le moins ? » (Base, Heures creuses, Tempo, jours Tempo de l'année). Relier le compteur
  se fait une fois sur le site.
- **Activité** : tout ce qui s'est passé (24 h, 3 jours, semaine), groupé par jour, filtre Réglages /
  Scénarios / Alertes / Comptes ; une ligne liée à un appareil ou une pièce l'ouvre.
- **Plus** :
  - **Planning** : les quatre températures, le programme de chaque pièce, les programmes de la
    semaine en barres colorées ; modifier un programme (nom, horaires jour par jour, copier un jour
    vers d'autres), en créer, en supprimer.
  - **Chaudière** : courant, brûleur, conso, verdict, la dernière heure en graphique (puissance,
    plages de flamme, allumages), repos ou chauffe, l'alerte « brûleur arrêté depuis… », les
    24 dernières heures (frise et puissance), jour par jour.
  - **Appareils** : par pièce, avec recherche, état (en ligne / ne répond pas), piles faibles.
    Fiche : réglage de la tête ou marche / arrêt (la chaudière demande confirmation), historique de
    chaque valeur, tout ce que dit l'appareil, « Vérifier » (ping radio, administrateur) et « Relire ».
  - **Automatismes** : chaque scénario en « Quand / Si / Alors », marche / arrêt, « Lancer », journal,
    trois modèles prêts à l'emploi. L'écriture d'un scénario reste sur le site (« Modifier sur le site »
    ouvre la page dans Safari).
  - **Scènes**, **Assistant** (même assistant que le web : il propose, tu valides), **Alertes**,
    **Météo** (maintenant, gel / neige à venir, 48 h, 7 jours), **Santé** (piles à changer, liaisons,
    système).
  - **Réglages** : mon nom, mon mot de passe, déconnexion ; pour l'administrateur, les comptes :
    inviter la famille ou un invité (dates, pièces, fourchette de températures), lien à partager
    (bouton Partager ou Copier), renvoyer un lien, révoquer.
- **Siri et Raccourcis** : « Passe la maison en Absent avec NeoHome », « Mets NeoHome en Hors-gel »,
  « NeoHome maison en Présent », « Température de la maison avec NeoHome ».
- Tirer pour rafraîchir, mise à jour en direct quand l'app est ouverte (ou toutes les 15 s), bandeau « NeoHome ne
  répond pas » hors connexion (les dernières valeurs restent affichées), vibrations sur les actions,
  VoiceOver et grandes tailles de texte pris en compte. Thème sombre, comme l'app web.

Nouveau en 1.7 (lisibilité) : l'accueil répond d'abord à « comment va la maison » (température dedans
en grand, dehors, mode et arrivée prévue dans une seule carte), puis une ligne d'alerte s'il y a lieu, les
pièces en grandes tuiles (température, consigne, ce qui y est en marche), et un cran plus bas les scènes,
la chaudière et la météo. Barre à quatre onglets. Sur la page d'une pièce, l'historique est replié.
Les explications sont rangées derrière « ⓘ » (`InfoButton`), « dérogation » devient « réglage temporaire ».
« Ce qui est en marche » vient du champ `active` de `/api/home` (serveur du 20/11/2026 ou plus récent).

Nouveau en 1.8 (fluidité) :
- **Réaction immédiate** : ON / OFF d'une prise, mode de la maison et préréglages d'une pièce changent à
  l'écran dès qu'on les touche (`AppModel.switchPower`, `setMode`, `applyPreset`), sans griser le reste de
  l'app ; si l'envoi échoue, l'écran revient en arrière avec le message du serveur. Pour une prise, la
  demande reste affichée jusqu'à la confirmation de l'appareil, 10 s au plus (`Optimistic`).
- **En direct** : tant que l'app est au premier plan, elle écoute `/api/stream` (`LiveAPI.liveEvents`,
  `AppModel.listenWhileActive`). Chaque valeur reçue est reportée sur l'appareil, puis la maison est
  relue (nouvelles groupées, une relecture toutes les 4 s au plus). La relecture régulière passe alors de
  15 s à 1 min ; sans flux (vieux serveur, invité, coupure) elle reste à 15 s.
- **Plus d'écran d'attente** : l'accueil, le chauffage et les appareils lus la dernière fois sont gardés
  sur le téléphone (`SnapshotCache`, dossier Caches, effacés à la déconnexion) ; l'app s'ouvre dessus et
  vérifie la session derrière. Les autres écrans (chaudière, énergie, météo, santé, activité, scénarios,
  pièce) gardent leur dernière réponse tant que l'app reste ouverte (`ScreenMemo`) : on la revoit tout de
  suite en y revenant, mise à jour dans la foulée.

Nouveau en 1.9 (ajouter un appareil, `AddDeviceView.swift`) :
- **Ajouter un appareil** (Plus → Maison, ou « + » dans Appareils ; administrateur) : un bouton « Chercher
  mon appareil » met à l'écoute tout ce que la maison sait écouter (`POST /api/add/start`), l'écran suit la
  recherche (`GET /api/add`, toutes les 1,5 s), l'appareil trouvé se range avec un nom et une pièce
  (`POST /api/add/adopt`). Le type est deviné par le serveur ; le code à 5 chiffres n'est demandé que si
  l'appareil le réclame.
- **Matériel compatible** (`CatalogView`, pour la famille aussi) : recherche dans le catalogue du serveur
  (`/api/catalog`), filtres par type et « vérifiés », fiche avec ce que le modèle sait faire et comment
  l'ajouter ; « Ajouter cet appareil » lance la recherche et garde la procédure affichée.
- Il faut un serveur du 20/11/2026 au soir ou plus récent ; avant, l'écran reste sur le catalogue vide.

Nouveau en 1.11 (iPad, `PadView.swift`) :
- L'app est **universelle** (iPhone en portrait, iPad dans les quatre sens). Sur une tablette, la famille
  et l'administrateur ont `PadRootView` à la place de la barre d'onglets : un menu vertical (Tableau,
  Pièces, Énergie, Scénarios, Plus) et, en fenêtre étroite (Split View), l'écran iPhone habituel.
- **Tableau** (`PadBoardView`) : à gauche l'état de la maison et son mode, les scènes, la chaudière, la
  météo ; à droite toutes les pièces, avec la consigne réglable par − / + sans quitter l'écran. Toucher
  une pièce l'ouvre par-dessus le tableau (feuille), on la ferme et le tableau est toujours là.
- **Mode mural** (bouton « Mural » du menu, activé par défaut, réglage `padWallMode`) : l'écran ne
  s'éteint plus, l'app revient au tableau après 2 min sans toucher, et entre 23 h et 6 h l'écran
  s'assombrit après 1 min (un toucher le réveille). Règles dans `PadRules`.
- Les invités gardent leur écran à eux, aussi sur tablette.
- 1.12 : sous les pièces, le tableau montre **Prises et appareils** (prises, interrupteurs, éclairages
  non critiques, avec leur bouton marche / arrêt à réaction immédiate) et **Météo à venir** (6 jours) ;
  la ligne Météo de la colonne de gauche disparaît au profit de cette carte.
- 1.13 : les pages se rangent en **vignettes** sur tablette au lieu de bandeaux pleine largeur :
  scénarios, pièces et appareils en grille (`CardGrid`), énergie et page d'une pièce sur deux colonnes
  (`TwoColumns`). Les pages pas encore adaptées gardent une colonne lisible (`PadRules.wide`). Sur le
  tableau, les prises passent sous la chaudière et la météo devient une rangée de six vignettes.

Nouveau en 1.6 : **arrivée prévue bien visible** sur l'accueil (jour, heure, compte à rebours, début du
préchauffage, « Modifier » et « Annuler l'arrivée ») et **radiateur de décharge** dans Énergie → Chaudière
(la tête qui s'ouvre quand toutes les autres vannes sont fermées, chaudière allumée).
Le réglage du radiateur de décharge est réservé à l'administrateur ; avec un serveur plus ancien, la carte
n'apparaît pas.

Nouveau en 1.5 : **écrire les scénarios dans l'appli** (Plus → Automatismes → « Nouveau scénario » ou
« Modifier ») — Quand (heure, seuil, état, soleil, mode de la maison, plusieurs « ou quand »), Si (un
appareil, mode, plage horaire, jours, jour / nuit), Alors (scène, radiateur, allumer / couper, mode,
alerte, attente) ; suppression. Les éléments que l'appli ne règle pas (jour Tempo, formule, « sinon »)
sont gardés tels quels. Dans la liste, les pièces et les heures d'une même règle sont regroupées.

Nouveau en 1.4, pour une première ouverture sans aide : l'adresse du serveur n'est plus préremplie ;
le **QR code** de Réglages → Mon compte → « Sur ton iPhone » sur le site (ou le lien de l'e-mail
d'invitation, page `/app` du serveur) ouvre l'appli par `neohome://connect?server=…&email=…` avec
l'adresse et l'e-mail déjà remplis. Bouton **« Découvrir avec une maison de démo »** sur l'écran de
connexion (aussi utile pour la relecture Apple), « Quitter la démo » dans les réglages. Sur l'accueil,
les scènes Absence et Hors-gel ne sont plus en double des modes de la maison.

Nouveau en 1.3, comme sur le site : **fiche d'une pièce** réordonnée, de haut en bas **Actionneurs**
(prises, puis les autres appareils), **Chauffage** (sonde de la pièce et radiateurs), consigne et
planning, **Historique** ; un bloc vide n'apparaît pas. **Carte prise** : la prise dessinée avec son
anneau couleur de la consommation, les watts en direct, Allumée / Coupée, moyenne sur 24 h, coût sur
un an (d'après le contrat saisi sur la page Électricité), compteur en kWh, boutons ON / OFF (coupure
confirmée seulement pour un appareil réglé ainsi). **Carte sonde** : thermomètre dessiné dont la colonne
monte avec la température, goutte qui se remplit selon l'humidité (« Humidité · confortable »), pile ;
les réglages de la sonde sont derrière la roue dentée. **Alertes** : corbeille pour tout effacer, avec
confirmation.

Nouveau en 1.2 : **Réserve de fioul**, dans l'onglet Énergie et sur la page Chaudière : litres estimés
(et % de la cuve si sa contenance est connue), « ≈ 18 L/jour », « réserve atteinte vers le 2 décembre
(32 jours) », jauge, graphique (niveau estimé, relevés en points, prévision en pointillés), boutons
« Relever la jauge » et « Livraison de fioul » (litres, date et heure, note). Écran complet (Plus →
Réserve de fioul) : liste des relevés (suppression), réglages de la cuve (contenance, réserve, alerte,
débit manuel avec l'aide du gicleur USgal/h → L/h). Le calcul est fait par le serveur.

Corrigé en 1.1 : sur la fiche d'une pièce, le texte entre − et + affichait le pas (« 0,5 °C ») au lieu
de la consigne.

## Comment c'est construit

```
ios/
  NeoHome.xcodeproj/       projet écrit à la main (identifiants lisibles A1…, B1…, comme Oenalto)
  NeoHome/                 code de l'app
    NeoHomeApp.swift       démarrage, bandeaux
    Navigation.swift       onglets, routes (Route) et onglet « Plus »
    AppModel.swift         état de l'app : session, données, actions (load / act pour les écrans)
    APIClient.swift        appels au serveur (protocole NeoHomeAPI + client réel)
    DemoData.swift, DemoDataPlus.swift, DemoDataFuel.swift  mode démo (« -demo ») : une maison de La Grange en faux
    Models.swift, ModelsPlus.swift, ModelsMore.swift, FuelModels.swift  forme des réponses du serveur
    JSONValue.swift        valeur JSON quelconque (scénarios, relevés, propositions de l'assistant)
    Formatting.swift       « 17,5 °C », couleurs des températures, règles des invités
    AutomationText.swift   scénarios en phrases (Quand / Si / Alors), modèles prêts à l'emploi
    NeoCharts.swift        graphiques (Swift Charts)
    Components.swift       petits éléments communs (titres, pastilles, lignes, chiffres clés)
    *View.swift, *Card.swift  écrans
    ShortcutsIntents.swift Siri et Raccourcis
  NeoHomeTests/            tests (Swift Testing) + Fixtures/ : vraies réponses JSON du serveur
  tools/generate_icon.py   régénère l'icône (python3 ios/tools/generate_icon.py, Pillow)
codemagic.yaml             (à la racine du dépôt) les deux circuits de Codemagic
```

Points du serveur utilisés : `GET /api/auth`, `POST /api/auth/login`, `POST /api/auth/logout`,
`GET /api/home` (vue complète, ou vue invité), `GET /api/heating`, `PUT /api/heating/mode`,
`GET /api/heating/rooms/:room`, `POST` et `DELETE /api/heating/rooms/:room/override`,
`GET /api/notifications`, `POST /api/notifications/read`.
Depuis la 1.1 : `PUT /api/heating/presets`, `PUT /api/heating/rooms/:room` (programme),
`POST /api/heating/programs`, `PUT` et `DELETE /api/heating/programs/:id`,
`GET` et `PUT /api/heating/rooms/:room/sensor`, `GET /api/rooms/:id/detail?range=`,
`GET /api/devices`, `GET /api/devices/:id/history`, `POST /api/devices/:id/command`,
`POST /api/devices/:id/refresh`, `POST /api/zwave/nodes/:node/ping` (administrateur),
`GET /api/boiler`, `PUT /api/boiler/alert`, `GET /api/linky`, `GET /api/tariffs`, `GET /api/weather`,
`GET /api/health/report`, `GET /api/activity?days=`, `GET /api/automations`, `/runs`, `/catalog`,
`POST /api/automations` (modèles, assistant), `POST /api/automations/:id/enabled` et `/run`,
`POST /api/scenes/:id/apply`, `GET` et `POST /api/users`, `POST /api/users/:id/resend` et `/revoke`
(administrateur), `PUT /api/me`, `POST /api/me/password`, `POST /api/assistant`, `POST /api/assistant/run`.
Depuis la 1.2 : `GET /api/fuel`, `POST /api/fuel/readings`, `DELETE /api/fuel/readings/:id`,
`PUT /api/fuel/settings` (chacun renvoie le rapport à jour).
Depuis la 1.3 : `DELETE /api/notifications` (→ `{ removed }`) ; `GET /api/tariffs` sert aussi au prix
moyen du kWh des cartes prise (`settings`), `GET /api/devices/:id/history?key=powerW&range=24h` à leur moyenne.

### Codemagic

- **ios-verification** : à chaque push sur une autre branche que `main`, si `ios/` ou
  `codemagic.yaml` ont changé. Compile sans signature, lance l'app en mode démo dans le simulateur
  pour prendre 15 captures (les quatre onglets, pièce, planning, programme, appareil, chaudière,
  automatismes, invité, réserve de fioul, invitation, assistant, météo), les imprime dans le journal en base64 entre
  `===CAPTURE nom===` et `===FIN nom===`, puis lance les tests.
- **ios-testflight** : à chaque push sur `main`, mêmes conditions. Compile une version signée et
  l'envoie sur TestFlight. Le numéro de build vient de Codemagic (`$BUILD_NUMBER`).

Les changements du serveur ou de l'app web seuls ne déclenchent pas Codemagic, et l'image Docker
du serveur ignore `ios/` (voir `.dockerignore`).

Mode démo (captures) : arguments de lancement `-demo`, puis `-tab N` (0 accueil, 1 pièces,
2 énergie, 3 activité, 4 plus), `-openRoom salon`, `-openDevice trv-salon`,
`-open planning|devices|automations|scenes|boiler|fuel|weather|health|alerts|assistant|settings`,
`-openProgram semaine-type` (avec `-open planning`), `-openInvite` (avec `-open settings`),
`-guest`, `-showLogin`, `-openArrival`.

### Refaire les fichiers de test

Les fichiers de `NeoHomeTests/Fixtures` sont de vraies réponses du serveur en mode simulateur :

```
ZWAVE_MODE=simulator AUTH_MODE=proxy WEATHER_ENABLED=false COMMANDS_ENABLED=true \
DB_PATH=/tmp/neohome-test.db HTTP_PORT=3998 HTTP_HOST=127.0.0.1 npx tsx src/index.ts
curl -s 127.0.0.1:3998/api/home > ios/NeoHomeTests/Fixtures/home-admin.json
```

(`AUTH_MODE=builtin` pour les comptes et la vue invité : créer l'administrateur avec
`POST /api/auth/first-admin`, puis inviter avec `POST /api/users`.) `room-sensor.json` et
`room-sensor-settings.json` sont construits à la main (le simulateur ne propose pas de sonde de
pièce). `weather.json`, `linky.json` et `tariffs.json` sortent des vraies fonctions du serveur
(`normalize()` d'Open-Meteo, `LinkyService.summary()`, `TariffService.simulate()`) appliquées à des
relevés inventés : la machine de développement ne joint ni Open-Meteo ni Enedis. Les longues séries
(`boiler.json`, `linky.json`, `devices.json`) sont raccourcies.
`fuel.json` : deux entrées postées sur le simulateur (`POST /api/fuel/readings`, une livraison puis un
relevé), contenance réglée à 2000 L ; `fuel-empty.json` : la même base après suppression des relevés.

## À faire une seule fois (mainteneur)

1. **developer.apple.com** → Certificates, Identifiers & Profiles → Identifiers → « + » →
   App IDs → App → description « NeoHome », Bundle ID explicite **`fr.neovation.neohome`**.
   Aucune capacité particulière à cocher.
2. **App Store Connect** → Apps → « + » → Nouvelle app → iOS, nom **NeoHome**, langue principale
   Français, Bundle ID `fr.neovation.neohome`, SKU au choix (ex. `neohome-ios`).
3. **Codemagic** → Add application → GitHub → dépôt **neohome** → type « codemagic.yaml ».
   La clé API App Store Connect « Oenalto ASC » est déjà dans les réglages de l'équipe : rien à
   recréer (même compte Apple).
4. Pousser une branche qui touche `ios/` pour lancer **ios-verification** et regarder les captures ;
   fusionner dans `main` pour l'envoi sur TestFlight.

Ne jamais mettre de secret dans le dépôt (clé `.p8`, mot de passe, jeton) : tout passe par
les réglages de Codemagic.

## Plus tard

- **Widgets** (écran d'accueil, écran verrouillé) : demandent une extension et un « App Group »
  pour partager la session avec l'app.
- **Notifications push (APNs)** : demandent une clé `.p8` côté Apple et un envoi côté serveur
  (aujourd'hui le serveur n'envoie que du Web Push).
- **Apple Watch**.
- **Live Activities** (préchauffage avant une arrivée, fenêtre ouverte…).
- Serveur en `http://` sur le réseau local : iOS n'accepte que `https://` ; il faudrait une
  exception App Transport Security (fichier Info.plist dédié).
- Restent sur le site : écrire un scénario ou une scène, relier le compteur Linky, réglages des prix
  de l'électricité, tablettes murales, réseau Z-Wave / Zigbee / Wi-Fi, sauvegardes, caméras.
