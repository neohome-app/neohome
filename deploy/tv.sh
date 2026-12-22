#!/usr/bin/env bash
# NeoHome — installe l'appli NeoHome sur une box Android TV du réseau (Mi Box, Chromecast avec Google TV,
# Nvidia Shield, téléviseur Android…), depuis la machine où tourne NeoHome.
#
#   sudo bash /opt/neohome/tv.sh                 # cherche la box tout seul
#   sudo bash /opt/neohome/tv.sh 192.168.1.31    # ou avec son adresse
#
# Par défaut, la forme « appli » : NeoHome rejoint la liste des applis, l'écran d'accueil de la box ne change pas.
# NEOHOME_TV_FORME=box installe la forme « box », qui propose aussi l'accueil NeoHome (voir android/README.md).
#
# Une seule chose à faire sur la box, une fois : activer le « débogage réseau » (ou « débogage ADB »)
# dans les options pour les développeurs. Le script l'explique s'il ne trouve aucune box.
# Relançable sans risque : il installe la nouvelle version par-dessus l'ancienne, réglages gardés.
set -euo pipefail

if [ "${NEOHOME_TV_FORME:-appli}" = box ]; then
  PKG="fr.neovation.neohome.tv"
  FICHIER="neohome-tv.apk"
else
  PKG="fr.neovation.neohome.tv.app"
  FICHIER="neohome-tv-app.apk"
fi
# L'écran principal porte le même nom dans les deux formes (l'identifiant, lui, diffère).
ACTIVITY="fr.neovation.neohome.tv.MainActivity"
PORT="${NEOHOME_PORT:-8080}"
IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
URL="${NEOHOME_URL:-http://${IP:-127.0.0.1}:$PORT}"
APK_URL="${NEOHOME_TV_APK_URL:-http://127.0.0.1:$PORT/downloads/$FICHIER}"
BOX="${1:-${NEOHOME_TV_BOX:-}}"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
info() { printf '  · %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
tty_ok() { [ -r /dev/tty ] && [ -z "${NEOHOME_NONINTERACTIVE:-}" ] && (: </dev/tty) 2>/dev/null; }

fallback() {
  echo
  warn "$1"
  info "Autre façon, sans réglage sur la box : installe l'appli « Downloader » depuis le Play Store de la box,"
  info "puis tape cette adresse dans Downloader :"
  printf '\n      \033[1m%s/downloads/%s\033[0m\n\n' "$URL" "$FICHIER"
  info "Au premier lancement, l'appli demande l'adresse de NeoHome : $URL"
  exit 0
}

bold "NeoHome — appli Android TV"

# 1. L'outil qui parle à la box (adb)
if ! command -v adb >/dev/null 2>&1; then
  info "Installation de l'outil Android (adb)…"
  { apt-get update -qq && { apt-get install -y -qq adb || apt-get install -y -qq android-tools-adb; }; } >/dev/null 2>&1 ||
    fallback "Impossible d'installer adb sur cette machine."
fi
ok "Outil Android prêt"

# 2. L'appli à installer (servie par NeoHome lui-même)
APK="$(mktemp --suffix=.apk)"
trap 'rm -f "$APK"' EXIT
curl -fsSL "$APK_URL" -o "$APK" 2>/dev/null || fallback "L'appli TV n'est pas disponible sur ce NeoHome ($APK_URL)."
ok "Appli TV téléchargée ($(du -h "$APK" | cut -f1))"

# 3. Trouver la box
if [ -z "$BOX" ]; then
  NET="${IP%.*}"
  info "Recherche des box Android TV sur le réseau ${NET}.0/24…"
  FOUND=()
  if [ -n "$IP" ]; then
    for i in $(seq 1 254); do
      (timeout 1 bash -c "</dev/tcp/$NET.$i/5555" 2>/dev/null && echo "$NET.$i") &
    done >"${APK}.scan"
    wait
    mapfile -t FOUND < <(sort -t. -k4 -n "${APK}.scan")
    rm -f "${APK}.scan"
  fi
  if [ "${#FOUND[@]}" -eq 1 ]; then
    BOX="${FOUND[0]}"
  elif [ "${#FOUND[@]}" -gt 1 ] && tty_ok; then
    info "Plusieurs box trouvées :"
    for k in "${!FOUND[@]}"; do printf '      %d) %s\n' "$((k + 1))" "${FOUND[$k]}"; done
    printf '  ? Laquelle ? [1] ' >/dev/tty
    read -r n </dev/tty || n=""
    BOX="${FOUND[$(( ${n:-1} - 1 ))]:-${FOUND[0]}}"
  elif [ "${#FOUND[@]}" -gt 1 ]; then
    BOX="${FOUND[0]}"
  else
    echo
    warn "Aucune box ne répond. Sur la box, une seule fois :"
    info "Paramètres → Préférences de l'appareil → À propos → appuie 7 fois sur « Build »"
    info "puis Paramètres → Préférences de l'appareil → Options pour les développeurs → « Débogage USB » (ou réseau) : activé."
    if tty_ok; then
      printf '  ? Adresse de la box (Paramètres → Réseau), ou Entrée pour passer : ' >/dev/tty
      read -r BOX </dev/tty || BOX=""
    fi
    [ -n "$BOX" ] || fallback "Appli TV non installée."
  fi
fi
BOX="${BOX%:5555}"
ok "Box : $BOX"

# 4. Connexion (la box demande d'autoriser cet ordinateur la première fois)
adb disconnect "$BOX:5555" >/dev/null 2>&1 || true
adb connect "$BOX:5555" >/dev/null 2>&1 || true
state=""
for k in $(seq 1 45); do
  state="$(adb -s "$BOX:5555" get-state 2>/dev/null || true)"
  [ "$state" = device ] && break
  [ "$k" = 2 ] && info "Sur la télé, accepte « Autoriser le débogage » (coche « Toujours autoriser »)…"
  sleep 2
  [ $((k % 5)) = 0 ] && adb connect "$BOX:5555" >/dev/null 2>&1 || true
done
[ "$state" = device ] || fallback "La box $BOX n'a pas accepté la connexion."
ok "Box connectée"

# 5. Installation, micro autorisé, adresse de NeoHome préremplie
adb -s "$BOX:5555" install -r "$APK" >/dev/null || fallback "L'installation sur la box a échoué."
adb -s "$BOX:5555" shell pm grant "$PKG" android.permission.RECORD_AUDIO >/dev/null 2>&1 || true
adb -s "$BOX:5555" shell am start -n "$PKG/$ACTIVITY" --es address "$URL" >/dev/null 2>&1 || true
adb disconnect "$BOX:5555" >/dev/null 2>&1 || true
ok "Appli NeoHome installée sur la box et ouverte"
info "Connecte-toi sur la télé avec ton compte NeoHome (ou un lien de tablette : Réglages → Personnes)."
