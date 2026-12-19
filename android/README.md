# NeoHome pour Android TV (bêta)

> **Bêta.** Essayée sur une seule box (Mi Box 4, décembre 2026) : on y voit la maison, les pièces, les volets et
> les lampes, mais la mise en page et la navigation à la télécommande sont encore à reprendre. Les retours et les
> contributions sont les bienvenus.

Deux APK sortent de la même source :

- **`neohome-tv-app.apk`** (forme « appli », `fr.neovation.neohome.tv.app`) : NeoHome comme une appli ordinaire.
  L'écran d'accueil de la box ou de la télé ne change pas ; NeoHome apparaît dans la liste des applis.
  S'installe sans ordinateur : autoriser les « sources inconnues », puis ouvrir l'APK depuis une clé USB ou
  une appli de téléchargement. Connexion à la télécommande (adresse du serveur, e-mail, mot de passe).
- **`neohome-tv.apk`** (forme « box », `fr.neovation.neohome.tv`) : la même appli, plus l'accueil NeoHome qui
  remplace celui de la box (réglage par adb, voir plus bas). Les deux peuvent être installés ensemble.

Même mise en page sur tous les écrans, en Full HD comme en 4K : l'interface est dessinée pour 1 600 dp de
large quelle que soit la densité annoncée par la box (`NeoTheme`, `Ui.kt`).

Ce que contient la forme « box » (Mi Box) :

- **Accueil NeoHome** (`LauncherActivity`) : remplace l'accueil Google TV. L'heure et la date, 6 apps (NeoHome
  toujours en premier, puis les apps épinglées et les plus utilisées sur 30 jours), et les pièces en fond :
  température réelle en grand (couleur selon l'écart à la consigne), consigne, et − / + à la télécommande
  (envoi 1,3 s après le dernier appui).
- **NeoHome** (`MainActivity`) : piloter la maison à la télécommande. Lot 1 : Accueil (mode, scènes, pièces),
  Pièces, fiche d'une pièce (dans l'ordre du site : Actionneurs — prises en direct avec ON / OFF, autres
  appareils —, Chauffage — consigne, sonde, têtes —, Planning — préréglages, retour au programme, choix du
  programme ; en colonnes, des onglets de pages au-delà de 4 colonnes, jamais de défilement), Planning (les
  quatre températures, programmes de la semaine), Réglages.
- **Assistant** (onglet, ou bouton micro de la télécommande) : on parle, la box transcrit (reconnaissance
  vocale d'Android, donc Google), le serveur NeoHome comprend (règles, puis EmbeddingGemma en local) et
  propose ; on valide « Faire maintenant » / « Non » à la télécommande. Les 5 derniers échanges tiennent sur l'écran.

Pièces, comme sur le site (`homeLevels`, `Models.kt`) : les niveaux et les pièces dans l'ordre choisi dans
NeoHome (Réglages → Maison et pièces, ou « Réorganiser » sur l'accueil), les pièces sans appareil masquées.
Une tuile sans thermomètre dit ce qui est allumé (« 1 lumière et 2 prises allumées »), avec le voyant de
présence quand la pièce a un détecteur. Sur un serveur plus ancien, l'ordre reste celui d'avant.

Kotlin + Jetpack Compose, aucune bibliothèque réseau (HttpURLConnection + org.json). Même API que l'iPhone,
session par cookie gardée dans les préférences.

## Compiler

GitHub, workflow « Android TV » (`.github/workflows/android.yml`) :

- sur une branche, à chaque envoi qui touche `android/` : vérifie que l'appli compile ;
- sur `main` (ou lancé à la main) : fabrique les deux applis signées et les publie dans la version « tv-latest »
  (`neohome-tv.apk`, `neohome-tv-app.apk`).

Signées avec la clé fixe NeoHome TV, rangée dans quatre secrets du dépôt (`CM_KEYSTORE` en base64,
`CM_KEYSTORE_PASSWORD`, `CM_KEY_ALIAS`, `CM_KEY_PASSWORD`) : une nouvelle version s'installe par-dessus l'ancienne.
La clé n'est pas dans le dépôt. Avant de publier, le workflow compare la signature à celle de l'appli déjà publiée
et s'arrête si la clé a changé.

Jusqu'au 17/12/2026, c'était Codemagic (workflow `android-tv`, retiré de `codemagic.yaml`).

## Installer sur la box (adb)

```bash
adb connect <ip-de-la-box>:5555
adb install -r app-release.apk
# Apps les plus utilisées
adb shell appops set fr.neovation.neohome.tv GET_USAGE_STATS allow
# Accueil par défaut (l'accueil Google reste installé, désactivé)
adb shell cmd package set-home-activity fr.neovation.neohome.tv/.LauncherActivity
# Connexion sans clavier : lien de tablette créé dans NeoHome (Réglages → Comptes)
adb shell am start -a android.intent.action.VIEW -d "neohome://tablette?jeton=<jeton>"
```

Revenir à l'accueil Google : `adb shell pm enable <paquet du launcher Google>` puis le choisir comme accueil.
