#!/bin/bash
# Captures d'écran de l'appli en mode démo, sur simulateur :
#   ios/captures/  le jeu App Store (iPhone 6,9 pouces : 01-… ; iPad 13 pouces : pad-…)
#   ios/controle/  les autres écrans, pour vérifier la mise en page
# À lancer après la compilation pour le simulateur (ios/build/Build/Products/Debug-iphonesimulator).
set -e
cd "$(dirname "$0")/.."
APP_PATH=build/Build/Products/Debug-iphonesimulator/NeoHome.app
APP=fr.neovation.neohome
mkdir -p captures controle

demarre() {
  UDID="$1"; WAIT="$2"; shift 2
  xcrun simctl list devices available | grep "$UDID"
  xcrun simctl boot "$UDID" || true
  xcrun simctl bootstatus "$UDID" -b
  xcrun simctl status_bar "$UDID" override --time "9:41" --batteryState charged --batteryLevel 100 --wifiBars 3 "$@" || true
  xcrun simctl install "$UDID" "$APP_PATH"
  # Démarrage à blanc : laisse passer les bannières système du premier démarrage
  # (sur les Mac de GitHub, la notification « Apple Intelligence » arrive une minute après le démarrage)
  xcrun simctl launch "$UDID" $APP -demo -AppleLanguages "(fr)" -AppleLocale fr_FR >/dev/null 2>&1 || true
  sleep 60
}

# Langue des captures : fr par défaut ; langue en, de ou es pour vérifier les traductions
CODE=fr; REGION=fr_FR
langue() { CODE="$1"; REGION="$2"; }

shoot() {
  name="$1"; shift
  xcrun simctl terminate "$UDID" $APP 2>/dev/null || true
  xcrun simctl launch "$UDID" $APP -demo "$@" -AppleLanguages "($CODE)" -AppleLocale "$REGION" >/dev/null
  sleep "$WAIT"
  xcrun simctl io "$UDID" screenshot "$name.png" >/dev/null
}

# --- iPhone 6,9 pouces (1320 x 2868, la taille demandée par l'App Store)
UDID=$(xcrun simctl list devices available | grep -E "iPhone [0-9]+ Pro Max" | grep -m1 -oE "[0-9A-F-]{36}")
demarre "$UDID" 8 --cellularMode active --cellularBars 4 --operatorName ""
shoot captures/01-accueil -tab 0
shoot captures/02-piece -openRoom salon
shoot captures/03-pieces -tab 1
shoot captures/04-energie -tab 2
shoot captures/05-plus -tab 3
shoot captures/07-planning -open planning
shoot captures/08-appareil -openDevice trv-salon
shoot captures/09-chaudiere -open boiler
shoot captures/10-automatismes -open automations
shoot captures/11-invite -guest
shoot captures/12-fioul -open fuel
shoot controle/programme -open planning -openProgram semaine-type
shoot controle/invitation -open settings -openInvite
shoot controle/reglages -open settings
shoot controle/mise-a-jour -open settings -openUpdate
shoot controle/assistant -open assistant
shoot controle/meteo -open weather
shoot controle/piece-historique -openRoom salon -openHistory
shoot controle/piece-appareil -openRoom salon -openRoomDevice plug-salon
shoot controle/piece-volet -openRoom salon -openRoomDevice volet-salon
shoot controle/volet-details -openDevice volet-salon
shoot controle/activite -open activity
shoot controle/ajouter -open add
shoot controle/catalogue -open catalog
shoot controle/connexion -showLogin
shoot controle/scenario -open automations -openScenario gel-chaudiere
# Les deux premières une seconde fois, au cas où une notification système serait passée dessus
shoot captures/01-accueil -tab 0
shoot captures/02-piece -openRoom salon
# Anglais, allemand et espagnol : les écrans les plus chargés en texte (contrôle, pas pour l'App Store)
for L in "en en_GB" "de de_DE" "es es_ES"; do
  langue $L
  shoot controle/$CODE-accueil -tab 0
  shoot controle/$CODE-piece -openRoom salon
  shoot controle/$CODE-pieces -tab 1
  shoot controle/$CODE-energie -tab 2
  shoot controle/$CODE-plus -tab 3
  shoot controle/$CODE-planning -open planning
  shoot controle/$CODE-chaudiere -open boiler
  shoot controle/$CODE-fioul -open fuel
  shoot controle/$CODE-automatismes -open automations
  shoot controle/$CODE-scenario -open automations -openScenario gel-chaudiere
  shoot controle/$CODE-meteo -open weather
  shoot controle/$CODE-activite -open activity
  shoot controle/$CODE-ajouter -open add
  shoot controle/$CODE-reglages -open settings
  shoot controle/$CODE-connexion -showLogin
done
langue fr fr_FR
xcrun simctl shutdown "$UDID" || true

# --- iPad 13 pouces (2064 x 2752), sinon un 11 pouces pour les contrôles
UDID=$(xcrun simctl list devices available | grep -E "iPad (Pro|Air) 13" | grep -m1 -oE "[0-9A-F-]{36}" || true)
[ -n "$UDID" ] || UDID=$(xcrun simctl list devices available | grep -E "iPad (Pro|Air) 11" | grep -m1 -oE "[0-9A-F-]{36}" || true)
[ -n "$UDID" ] || UDID=$(xcrun simctl list devices available | grep "iPad" | grep -m1 -oE "[0-9A-F-]{36}")
demarre "$UDID" 9
shoot captures/pad-01-accueil -tab 0
shoot captures/pad-02-piece -openRoom salon
shoot captures/pad-03-pieces -tab 1
shoot captures/pad-04-energie -tab 2
shoot captures/pad-05-scenarios -open automations
shoot captures/pad-06-planning -open planning
# En paysage (tablette au mur) : l'app se dessine couchée en démo, on redresse les captures
shoot controle/pad-paysage -tab 0 -landscape
shoot controle/pad-paysage-piece -openRoom salon -landscape
shoot controle/pad-paysage-scenarios -open automations -landscape
for f in controle/pad-paysage*.png; do sips -r 270 "$f" >/dev/null || true; done
xcrun simctl shutdown "$UDID" || true

echo "Tailles du jeu App Store :"
for f in captures/*.png; do
  printf "%s %s x %s\n" "$f" "$(sips -g pixelWidth "$f" | awk '/pixelWidth/ {print $2}')" "$(sips -g pixelHeight "$f" | awk '/pixelHeight/ {print $2}')"
done
