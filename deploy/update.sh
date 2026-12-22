#!/usr/bin/env bash
# NeoHome — mise à jour sûre : nouvelles versions, sauvegarde, vérification, retour arrière si besoin.
#   - NeoHome : dernière image publiée ;
#   - Z-Wave JS UI : dernière version de la même version majeure (11.x). Une version majeure
#     (12.0…) n'est jamais installée sans toi : relance avec ALLOW_MAJOR=1.
# Retour arrière : l'image exacte qui tournait est gardée avant le téléchargement. « latest » désigne ensuite la
# nouvelle : sans cette copie, relancer Docker Compose relancerait l'image en panne.
# Une version qui n'a pas démarré n'est pas réessayée chaque dimanche : on attend la suivante (ou RETRY=1).
set -euo pipefail
DIR="${NEOHOME_DIR:-$(cd "$(dirname "$0")" && pwd)}"
cd "$DIR"
C=(docker compose --env-file .env.compose)
log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
touch .env.compose

set_var() { # set_var NOM valeur (dans .env.compose)
  if grep -q "^$1=" .env.compose; then sed -i "s|^$1=.*|$1=$2|" .env.compose; else echo "$1=$2" >>.env.compose; fi
}
get_var() { grep "^$1=" .env.compose | tail -n1 | cut -d= -f2- || true; }
has_zwave() { get_var COMPOSE_PROFILES | grep -qE '(^|,)zwave(,|$)'; }
PORT="$(get_var NEOHOME_PORT)"
PORT="${PORT:-8080}"
WAIT_TRIES="${NEOHOME_WAIT_TRIES:-45}" # un essai toutes les 2 s
ZWAVE_WAIT="${NEOHOME_ZWAVE_WAIT:-20}"
REFUSED=backups/version-refusee
refused() { [ "${RETRY:-0}" != 1 ] && grep -qxF "$1" "$REFUSED" 2>/dev/null; }

# 1. Les images qui tournent, gardées sous un nom à elles (« neohome-precedente:… »).
APPS=(neohome zwave-js-ui neohome-embed)
declare -A PREV_ID PREV_REF
for app in "${APPS[@]}"; do
  id="$(docker inspect -f '{{.Image}}' "$app" 2>/dev/null || true)"
  ref="$(docker inspect -f '{{.Config.Image}}' "$app" 2>/dev/null || true)"
  if [ -n "$id" ] && [ -n "$ref" ] && docker tag "$id" "neohome-precedente:$app"; then
    PREV_ID[$app]="$id"
    PREV_REF[$app]="$ref"
  fi
done

# 2. Z-Wave JS UI : dernière version publiée dans la même majeure.
CUR="$(get_var ZWAVE_JS_UI_TAG)"
NEW=""
if has_zwave; then
  [ -n "$CUR" ] || CUR="$(docker inspect zwave-js-ui --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' 2>/dev/null || true)"
  MAJOR="${CUR%%.*}"
  TAGS="$(curl -fsS 'https://hub.docker.com/v2/repositories/zwavejs/zwave-js-ui/tags?page_size=100' | grep -oE '"name":"[0-9]+\.[0-9]+\.[0-9]+"' | cut -d'"' -f4 | sort -V || true)"
  if [ -n "$MAJOR" ] && [ "${ALLOW_MAJOR:-0}" != 1 ]; then TAGS="$(echo "$TAGS" | grep -E "^$MAJOR\." || true)"; fi
  NEW="$(echo "$TAGS" | tail -n1)"
  if [ -z "$NEW" ] || [ "$NEW" = "$CUR" ]; then
    NEW=""
    log "Z-Wave JS UI : à jour (${CUR:-?})"
  elif refused "zwave-js-ui $NEW"; then
    log "Z-Wave JS UI : $NEW n'a pas démarré la dernière fois, on reste en ${CUR:-?}"
    NEW=""
  else
    log "Z-Wave JS UI : ${CUR:-?} → $NEW"
  fi
fi

# 3. Téléchargement, pendant que tout tourne encore (rien n'est changé dans .env.compose).
pulled=1
if [ -n "$NEW" ]; then ZWAVE_JS_UI_TAG="$NEW" "${C[@]}" pull -q || pulled=0; else "${C[@]}" pull -q || pulled=0; fi

# 4. Sauvegarde (données NeoHome + réseau Z-Wave), on en garde 6. Les conteneurs sont figés quelques secondes :
#    une base SQLite copiée pendant qu'elle écrit peut être inutilisable. Figés et non arrêtés, ils repartent
#    seuls si le courant est coupé à cet instant.
STAMP="$(date +%Y%m%d-%H%M)"
BACKUP="backups/neohome-$STAMP.tgz"
FROZEN=()
unfreeze() {
  local app
  for app in ${FROZEN[@]+"${FROZEN[@]}"}; do docker unpause "$app" >/dev/null 2>&1 || true; done
  FROZEN=()
}
trap unfreeze EXIT
trap 'exit 130' INT TERM
for app in neohome zwave-js-ui; do
  if [ "$(docker inspect -f '{{.State.Status}}' "$app" 2>/dev/null || true)" = running ]; then
    FROZEN+=("$app") # avant de figer : un script coupé juste après sait qui relancer
    docker pause "$app" >/dev/null 2>&1 || true
  fi
done
FILES=()
for f in data zwave .env .env.zwave .env.compose; do [ -e "$f" ] && FILES+=("$f"); done
saved=1
tar -czf "$BACKUP" --exclude=data/backups "${FILES[@]}" || saved=0
unfreeze
if [ "$saved" != 1 ]; then
  rm -f "$BACKUP"
  log "Sauvegarde impossible (disque plein ?) : pas de mise à jour, NeoHome continue comme avant"
  for app in "${!PREV_ID[@]}"; do docker tag "${PREV_ID[$app]}" "${PREV_REF[$app]}"; done
  exit 1
fi
ls -1t backups/neohome-*.tgz | tail -n +7 | xargs -r rm -f
# Repère lu par la page Santé (le dossier backups n'est pas visible depuis le conteneur).
mark_backup() { printf '{"at":%s000,"file":"%s"}\n' "$(date +%s)" "$DIR/$BACKUP" >data/last-backup.json || true; }
mark_backup
log "Sauvegarde : $BACKUP"

if [ "$pulled" != 1 ]; then
  log "Téléchargement impossible (Internet ?) : pas de mise à jour, NeoHome continue comme avant"
  for app in "${!PREV_ID[@]}"; do docker tag "${PREV_ID[$app]}" "${PREV_REF[$app]}"; done
  exit 1
fi

# 5. Une image de NeoHome déjà refusée : on garde celle qui tourne.
NEW_ID=""
if [ -n "${PREV_ID[neohome]:-}" ]; then
  NEW_ID="$(docker image inspect -f '{{.Id}}' "${PREV_REF[neohome]}" 2>/dev/null || true)"
  if [ -n "$NEW_ID" ] && [ "$NEW_ID" != "${PREV_ID[neohome]}" ] && refused "neohome $NEW_ID"; then
    log "NeoHome : cette version n'a pas démarré la dernière fois, on garde l'actuelle en attendant la suivante"
    docker tag "${PREV_ID[neohome]}" "${PREV_REF[neohome]}"
    NEW_ID="${PREV_ID[neohome]}"
  fi
fi

# 6. Redémarrage et vérification
neohome_ok() {
  local _
  for _ in $(seq 1 "$WAIT_TRIES"); do
    if curl -fs -m 5 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
# Un conteneur qui redémarre en boucle est « Running » pour Docker : on regarde aussi « Restarting » et le compteur.
zwave_ok() {
  has_zwave || return 0
  local before after
  before="$(docker inspect -f '{{.RestartCount}}' zwave-js-ui 2>/dev/null || true)"
  sleep "$ZWAVE_WAIT"
  after="$(docker inspect -f '{{.State.Running}} {{.State.Restarting}} {{.RestartCount}}' zwave-js-ui 2>/dev/null || true)"
  [ -n "$before" ] && [ "$after" = "true false $before" ]
}
[ -z "$NEW" ] || set_var ZWAVE_JS_UI_TAG "$NEW"
broken=""
if ! "${C[@]}" up -d || ! neohome_ok; then broken=neohome; elif ! zwave_ok; then broken=zwave-js-ui; fi

if [ -n "$broken" ]; then
  log "Problème après la mise à jour ($broken) : retour à la version précédente"
  # Ce qui a changé et n'a pas marché ne sera pas repris dimanche prochain.
  if [ "$broken" = neohome ] && [ -n "$NEW_ID" ] && [ "$NEW_ID" != "${PREV_ID[neohome]:-}" ]; then
    echo "neohome $NEW_ID" >>"$REFUSED"
  elif [ -n "$NEW" ]; then
    echo "zwave-js-ui $NEW" >>"$REFUSED"
  fi
  "${C[@]}" stop >/dev/null 2>&1 || true
  for app in "${!PREV_ID[@]}"; do docker tag "${PREV_ID[$app]}" "${PREV_REF[$app]}"; done
  # Le journal SQLite laissé par la nouvelle version ne doit pas s'appliquer à la base restaurée.
  rm -f data/*.db-wal data/*.db-shm
  tar -xzf "$BACKUP" # rend aussi .env.compose, donc l'ancienne version de Z-Wave JS UI
  mark_backup
  if "${C[@]}" up -d && neohome_ok; then
    log "La version précédente tourne de nouveau"
  else
    log "La version précédente ne répond pas non plus : docker compose --env-file .env.compose logs neohome"
  fi
  exit 1
fi
docker image prune -f >/dev/null
log "Mise à jour terminée"
