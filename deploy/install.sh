#!/usr/bin/env bash
# NeoHome — installation en une commande, sur Raspberry Pi OS, Debian ou Ubuntu (arm64 ou x86-64).
#
#   curl -fsSL https://raw.githubusercontent.com/neohome-app/neohome/main/deploy/install.sh | sudo bash
#
# Réinstaller depuis une sauvegarde (machine neuve, carte SD morte) :
#   sudo NEOHOME_RESTORE=/chemin/neohome-20261105-0330.nhb NEOHOME_RESTORE_PASS='phrase secrète' bash install.sh
#
# Ce que fait le script, dans l'ordre :
#   1. installe Docker s'il manque ;
#   2. crée /opt/neohome avec la configuration ;
#   3. détecte une clé Z-Wave branchée en USB et prépare son pilote (Z-Wave JS UI, à jour) ;
#   4. génère les clés de sécurité du réseau Z-Wave (S0/S2), une fois pour toutes,
#      et prépare l'assistant local (EmbeddingGemma) si la machine a assez de mémoire ;
#   5. démarre tout, et programme les mises à jour automatiques (dimanche à 4 h, avec sauvegarde) ;
#   6. au choix : installe l'appli sur une box Android TV du réseau, et/ou prépare l'appli iPhone.
# Il peut être relancé sans risque : ce qui existe déjà est conservé.
#
# L'appli web (toutes les fonctions) est toujours installée. Les applis TV et iPhone sont demandées
# au début ; sans clavier (installation automatisée) : NEOHOME_TV=1 / NEOHOME_IPHONE=1 (0 par défaut).
set -euo pipefail

DIR="${NEOHOME_DIR:-/opt/neohome}"
REPO_RAW="${NEOHOME_RAW:-https://raw.githubusercontent.com/neohome-app/neohome/main}"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo "")"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
info() { printf '  · %s\n' "$*"; }
fail() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "Lance l'installation avec sudo."
case "$(uname -m)" in aarch64 | arm64 | x86_64 | amd64) ;; *) fail "Processeur $(uname -m) non pris en charge (il faut du 64 bits : Raspberry Pi 4/5, mini-PC…)." ;; esac

bold "NeoHome — installation"

# 0. Les applis voulues, en plus de l'appli web (demandées tout de suite, puis plus rien à faire)
tty_ok() { [ -r /dev/tty ] && [ -z "${NEOHOME_NONINTERACTIVE:-}" ] && (: </dev/tty) 2>/dev/null; }
ask() { # ask <variable> <question> : oui / non, 0 ou 1 dans la variable
  local v="${!1:-}" a
  if [ -z "$v" ] && tty_ok; then
    printf '  ? %s [o/N] ' "$2" >/dev/tty
    read -r a </dev/tty || a=""
    case "$a" in o | O | oui | Oui | y | Y | yes) v=1 ;; *) v=0 ;; esac
  fi
  printf -v "$1" '%s' "${v:-0}"
}
info "L'appli web (toutes les fonctions, sur ordinateur, tablette et téléphone) est toujours installée."
ask NEOHOME_TV "Installer aussi l'appli sur une box Android TV du réseau ?"
ask NEOHOME_IPHONE "Utiliser aussi l'appli iPhone ?"

# 1. Docker
if ! command -v docker >/dev/null 2>&1; then
  info "Installation de Docker (2 à 5 minutes)…"
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
docker compose version >/dev/null 2>&1 || fail "Docker Compose est introuvable."
ok "Docker prêt"

# 2. Fichiers
mkdir -p "$DIR"/{data,zwave,backups,models}
fetch() { # fetch <fichier> : copie locale si on lance depuis le dépôt, sinon téléchargement
  if [ -n "$SRC" ] && [ -f "$SRC/$1" ]; then cp "$SRC/$1" "$DIR/$1"; else curl -fsSL "$REPO_RAW/deploy/$1" -o "$DIR/$1"; fi
}
fetch docker-compose.yml
fetch update.sh
fetch tv.sh
chmod +x "$DIR/update.sh" "$DIR/tv.sh"
ok "Configuration dans $DIR"

# Profils Docker Compose actifs (zwave, assistant…), dans .env.compose
add_profile() {
  touch "$DIR/.env.compose"
  if grep -q '^COMPOSE_PROFILES=' "$DIR/.env.compose"; then
    grep -qE "^COMPOSE_PROFILES=(.*,)?$1(,|$)" "$DIR/.env.compose" || sed -i "s/^COMPOSE_PROFILES=\(.*\)/COMPOSE_PROFILES=\1,$1/" "$DIR/.env.compose"
  else
    echo "COMPOSE_PROFILES=$1" >>"$DIR/.env.compose"
  fi
}
# Restauration d'une sauvegarde (base, clés et dossier Z-Wave, réglages), avant de créer quoi que ce soit.
if [ -n "${NEOHOME_RESTORE:-}" ]; then
  [ -f "$NEOHOME_RESTORE" ] || fail "Sauvegarde introuvable : $NEOHOME_RESTORE"
  IMG="${NEOHOME_IMAGE:-ghcr.io/neohome-app/neohome}:${NEOHOME_TAG:-latest}"
  info "Restauration de $(basename "$NEOHOME_RESTORE")…"
  # NeoHome déjà installé ici : on l'arrête avant de remplacer sa base et le dossier Z-Wave.
  if [ -f "$DIR/.env" ]; then (cd "$DIR" && docker compose --env-file .env.compose down >/dev/null 2>&1 || true); fi
  docker pull -q "$IMG" >/dev/null
  docker run --rm --user 0 -v "$(realpath "$NEOHOME_RESTORE"):/restore.in:ro" -v "$DIR:/out" --entrypoint node "$IMG" \
    dist/tools/restore-backup.js /restore.in /out "${NEOHOME_RESTORE_PASS:-}" || fail "Restauration impossible (phrase secrète ?)"
  ok "Sauvegarde restaurée : NeoHome repart avec ses réglages, ses appareils et les clés du réseau Z-Wave"
fi
# Les données appartiennent à l'utilisateur de NeoHome dans le conteneur (uid 1000).
chown -R 1000:1000 "$DIR/data"

# 3. Clé Z-Wave
SERIAL="${NEOHOME_SERIAL_DIR:-/dev/serial/by-id}"
ZW=""
for d in "$SERIAL"/*; do
  [ -e "$d" ] || continue
  case "$(basename "$d" | tr '[:upper:]' '[:lower:]')" in
    *zooz* | *aeotec* | *z-wave* | *zwave* | *uzb* | *silicon_labs* | *0658_0200* | *zst*) ZW="$d"; break ;;
  esac
done
ZIGBEE=""
for d in "$SERIAL"/*; do
  [ -e "$d" ] || continue
  case "$(basename "$d" | tr '[:upper:]' '[:lower:]')" in *sonoff* | *conbee* | *skyconnect* | *zigbee* | *ember*) ZIGBEE="$d" ;; esac
done

# 4. Réglages (gardés s'ils existent)
if [ ! -f "$DIR/.env" ]; then
  cat >"$DIR/.env" <<EOF
# Réglages NeoHome (modifiables ; relancer : cd $DIR && docker compose up -d)
AUTH_MODE=builtin
# Invitations par e-mail (facultatif, réglable aussi dans Réglages) :
# SMTP_URL=smtps://utilisateur%40gmail.com:motdepasse@smtp.gmail.com:465
# MAIL_FROM=NeoHome <utilisateur@gmail.com>
# PUBLIC_URL=https://neohome.exemple.fr
COMMANDS_ENABLED=true
ZWAVE_MODE=$([ -n "$ZW" ] && echo direct || echo none)
WEATHER_ENABLED=true
LOG_LEVEL=info
EOF
  ok "Réglages créés"
fi
if [ -n "$ZW" ]; then
  # Clé branchée après une première installation sans clé : NeoHome était réglé sans Z-Wave.
  if grep -q '^ZWAVE_MODE=none$' "$DIR/.env"; then
    sed -i 's/^ZWAVE_MODE=none$/ZWAVE_MODE=direct/' "$DIR/.env"
    ok "Z-Wave activé dans NeoHome"
  fi
  # « Sans clés de sécurité » et non « sans fichier » : une installation sans clé USB laisse un fichier vide.
  if ! grep -q '^KEY_' "$DIR/.env.zwave" 2>/dev/null; then
    k() { openssl rand -hex 16 | tr '[:lower:]' '[:upper:]'; }
    umask 077
    cat >"$DIR/.env.zwave" <<EOF
# Clés de sécurité du réseau Z-Wave : à sauvegarder, sans elles les appareils seraient à ré-inclure.
KEY_S0_Legacy=$(k)
KEY_S2_Unauthenticated=$(k)
KEY_S2_Authenticated=$(k)
KEY_S2_AccessControl=$(k)
KEY_LR_S2_Authenticated=$(k)
KEY_LR_S2_AccessControl=$(k)
EOF
    umask 022
    ok "Clés de sécurité Z-Wave générées"
  fi
  if [ ! -f "$DIR/zwave/settings.json" ]; then
    if [ -n "$SRC" ] && [ -f "$SRC/zwave-settings.json" ]; then cp "$SRC/zwave-settings.json" "$DIR/zwave/settings.json"; else curl -fsSL "$REPO_RAW/deploy/zwave-settings.json" -o "$DIR/zwave/settings.json"; fi
  fi
  grep -q '^ZWAVE_DEVICE=' "$DIR/.env.compose" 2>/dev/null || echo "ZWAVE_DEVICE=$ZW" >>"$DIR/.env.compose"
  add_profile zwave
  ok "Clé Z-Wave détectée : $(basename "$ZW")"
else
  touch "$DIR/.env.compose"
  info "Pas de clé Z-Wave détectée : branche-la puis relance ce script."
fi
[ -n "$ZIGBEE" ] && info "Clé Zigbee repérée ($(basename "$ZIGBEE")) : sa prise en charge arrive dans une prochaine version."
touch "$DIR/.env.zwave" "$DIR/.env.compose"
# Lisibles par NeoHome (utilisateur 1000 dans le conteneur) pour partir dans les sauvegardes, pas par les autres.
chown root:1000 "$DIR/.env" "$DIR/.env.zwave" "$DIR/.env.compose" 2>/dev/null || true
chmod 640 "$DIR/.env" "$DIR/.env.zwave" "$DIR/.env.compose" 2>/dev/null || true

# Assistant : compréhension locale du langage courant (EmbeddingGemma, ~330 Mo, tout reste sur la machine).
# NEOHOME_ASSISTANT=0 pour s'en passer ; il faut au moins 1,5 Go de mémoire.
MEM_KB="$(awk '/MemTotal/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
if [ "${NEOHOME_ASSISTANT:-1}" = 1 ] && [ "${MEM_KB:-0}" -ge 1500000 ]; then
  add_profile assistant
  grep -q '^EMBED_URL=' "$DIR/.env" || echo "EMBED_URL=http://embed:8080" >>"$DIR/.env"
  ok "Assistant local prêt (EmbeddingGemma, modèle de Google sous conditions Gemma : https://ai.google.dev/gemma/terms)"
else
  info "Assistant local non installé : l'assistant comprendra des phrases simples (règles)."
fi

# 5. Démarrage
cd "$DIR"
info "Téléchargement et démarrage…"
docker compose --env-file .env.compose pull -q
docker compose --env-file .env.compose up -d
for _ in $(seq 1 60); do curl -fs http://127.0.0.1:8080/health >/dev/null 2>&1 && break; sleep 2; done
curl -fs http://127.0.0.1:8080/health >/dev/null || fail "NeoHome ne répond pas : docker compose logs neohome"
ok "NeoHome tourne"

# Mises à jour automatiques
cat >/etc/systemd/system/neohome-update.service <<EOF
[Unit]
Description=Mise à jour de NeoHome et de Z-Wave JS
After=docker.service
[Service]
Type=oneshot
ExecStart=$DIR/update.sh
EOF
cat >/etc/systemd/system/neohome-update.timer <<EOF
[Unit]
Description=Mise à jour hebdomadaire de NeoHome
[Timer]
OnCalendar=Sun *-*-* 04:00:00
RandomizedDelaySec=1800
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload && systemctl enable --now neohome-update.timer >/dev/null
ok "Mises à jour automatiques programmées (dimanche, 4 h)"

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
URL="http://${IP:-cette-machine}:8080"

# 6. Applis choisies
if [ "$NEOHOME_TV" = 1 ]; then
  echo
  NEOHOME_URL="$URL" bash "$DIR/tv.sh" || info "Appli TV : relance plus tard avec  sudo bash $DIR/tv.sh"
fi
if [ "$NEOHOME_IPHONE" = 1 ]; then
  echo
  bold "NeoHome — appli iPhone"
  # Adresse App Store de l'appli (remplie dès sa publication) ; d'ici là, invitation TestFlight.
  IOS_URL="${NEOHOME_IOS_URL:-}"
  if [ -n "$IOS_URL" ]; then
    command -v qrencode >/dev/null 2>&1 || apt-get install -y -qq qrencode >/dev/null 2>&1 || true
    info "1. Installe l'appli NeoHome depuis l'App Store (scanne ce code avec l'appareil photo de l'iPhone) :"
    if command -v qrencode >/dev/null 2>&1; then qrencode -t ANSIUTF8 -m 1 "$IOS_URL"; else printf '      %s\n' "$IOS_URL"; fi
  else
    info "1. Installe l'appli NeoHome sur l'iPhone (en avant-première : invitation TestFlight envoyée par Neovation)."
  fi
  info "2. Ouvre-la et donne l'adresse de NeoHome : $URL"
  info "   (à distance : l'adresse publique réglée dans Réglages → Système)."
  info "Les alertes arrivent ensuite sur l'iPhone sans rien régler : il suffit d'accepter les notifications."
fi

echo
bold "C'est prêt 🎉  Ouvre $URL et laisse-toi guider."
[ "$NEOHOME_TV" = 1 ] || info "Une box Android TV plus tard ?  sudo bash $DIR/tv.sh"
