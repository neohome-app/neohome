#!/usr/bin/env bash
# NeoHome — mise à jour sûre : sauvegarde, nouvelles versions, vérification, retour arrière si besoin.
#   - NeoHome : dernière image publiée ;
#   - Z-Wave JS UI : dernière version de la même version majeure (11.x). Une version majeure
#     (12.0…) n'est jamais installée sans toi : relance avec ALLOW_MAJOR=1.
set -euo pipefail
DIR="${NEOHOME_DIR:-$(cd "$(dirname "$0")" && pwd)}"
cd "$DIR"
C=(docker compose --env-file .env.compose)
log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }

# 1. Sauvegarde (données NeoHome + réseau Z-Wave), on en garde 6.
STAMP="$(date +%Y%m%d-%H%M)"
tar -czf "backups/neohome-$STAMP.tgz" --exclude=data/backups data zwave .env .env.zwave .env.compose 2>/dev/null || tar -czf "backups/neohome-$STAMP.tgz" --exclude=data/backups data .env
ls -1t backups/neohome-*.tgz | tail -n +7 | xargs -r rm -f
# Repère lu par la page Santé (le dossier backups n'est pas visible depuis le conteneur).
mark_backup() { printf '{"at":%s000,"file":"%s"}\n' "$(date +%s)" "$DIR/backups/neohome-$STAMP.tgz" >data/last-backup.json || true; }
mark_backup
log "Sauvegarde : backups/neohome-$STAMP.tgz"

set_var() { # set_var NOM valeur (dans .env.compose)
  if grep -q "^$1=" .env.compose; then sed -i "s|^$1=.*|$1=$2|" .env.compose; else echo "$1=$2" >>.env.compose; fi
}
PREV_ZW="$(grep '^ZWAVE_JS_UI_TAG=' .env.compose | cut -d= -f2 || true)"

# 2. Z-Wave JS UI : dernière version publiée dans la même majeure.
if grep -q 'zwave' .env.compose; then
  CUR="${PREV_ZW:-$(docker inspect zwave-js-ui --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' 2>/dev/null || echo "")}"
  MAJOR="${CUR%%.*}"
  TAGS="$(curl -fsS 'https://hub.docker.com/v2/repositories/zwavejs/zwave-js-ui/tags?page_size=100' | grep -oE '"name":"[0-9]+\.[0-9]+\.[0-9]+"' | cut -d'"' -f4 | sort -V)"
  if [ -n "$MAJOR" ] && [ "${ALLOW_MAJOR:-0}" != 1 ]; then TAGS="$(echo "$TAGS" | grep -E "^$MAJOR\." || true)"; fi
  NEW="$(echo "$TAGS" | tail -n1)"
  if [ -n "$NEW" ] && [ "$NEW" != "$CUR" ]; then
    log "Z-Wave JS UI : ${CUR:-?} → $NEW"
    set_var ZWAVE_JS_UI_TAG "$NEW"
  else
    log "Z-Wave JS UI : à jour (${CUR:-?})"
  fi
fi

# 3. Téléchargement et redémarrage
"${C[@]}" pull -q
"${C[@]}" up -d

# 4. Vérification, sinon retour arrière
healthy=0
for _ in $(seq 1 45); do
  if curl -fs http://127.0.0.1:8080/health >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
if [ "$healthy" = 1 ] && grep -q 'zwave' .env.compose; then
  sleep 20
  docker inspect -f '{{.State.Running}}' zwave-js-ui 2>/dev/null | grep -q true || healthy=0
fi
if [ "$healthy" != 1 ]; then
  log "Problème après la mise à jour : retour à la version précédente"
  [ -n "$PREV_ZW" ] && set_var ZWAVE_JS_UI_TAG "$PREV_ZW"
  tar -xzf "backups/neohome-$STAMP.tgz"
  mark_backup
  "${C[@]}" up -d
  exit 1
fi
docker image prune -f >/dev/null
log "Mise à jour terminée"
