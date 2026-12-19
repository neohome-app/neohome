#!/usr/bin/env bash
# Chien de garde du Pi NeoHome : relance ce qui tombe après une coupure de courant.
#  - la clé Zigbee plantée (Zigbee2MQTT en boucle « ASH Adapter reset »)
#  - Zigbee2MQTT arrêté après un décrochage USB de la clé
# À lancer par root toutes les 2 minutes (voir README.md).
set -u
Z2M=${Z2M_CONTAINER:-zigbee2mqtt}
DONGLE=${ZIGBEE_DONGLE:-$(ls /dev/serial/by-id/*SONOFF*Dongle* 2>/dev/null | head -1)}
HERE=$(cd "$(dirname "$0")" && pwd)
STATE=/var/lib/neohome-watchdog
LOG=/var/log/neohome-watchdog.log
mkdir -p "$STATE"
date +%s >"$STATE/last-run" # preuve de passage (cron bien en place)
log() { echo "$(date '+%F %T') $*" >>"$LOG"; }
# Pas plus d'une réparation de chaque sorte toutes les 10 minutes
cooled() { local f="$STATE/$1"; [ ! -f "$f" ] || [ $(( $(date +%s) - $(stat -c %Y "$f") )) -gt 600 ]; }

# 1. Zigbee2MQTT arrêté sur une erreur (clé USB débranchée puis rebranchée : « Adapter disconnected »,
#    code 2). Docker relance une fois, mais si la clé n'est pas encore revenue le conteneur ne démarre
#    pas et Docker abandonne. Un arrêt voulu (docker stop : code 0, 137 ou 143) est respecté.
#    Remise à zéro de la clé avant de relancer : après un décrochage, elle revient souvent figée.
if [ "$(docker inspect -f '{{.State.Running}}' "$Z2M" 2>/dev/null)" = "false" ] && [ -n "$DONGLE" ]; then
  code=$(docker inspect -f '{{.State.ExitCode}}' "$Z2M" 2>/dev/null)
  case "$code" in
    0 | 137 | 143) ;;
    *)
      if cooled zigbee; then
        touch "$STATE/zigbee"
        log "Zigbee : Zigbee2MQTT arrêté (code $code), remise à zéro de la clé"
        python3 "$HERE/zigbee-run-firmware.py" "$DONGLE" >>"$LOG" 2>&1
        sleep 2
        docker start "$Z2M" >/dev/null 2>&1 && log "Zigbee : Zigbee2MQTT relancé"
      fi
      ;;
  esac
fi

# 2. Zigbee2MQTT : n'arrive plus à parler à la clé
if [ "$(docker inspect -f '{{.State.Running}}' "$Z2M" 2>/dev/null)" = "true" ] && [ -n "$DONGLE" ]; then
  # Les dernières lignes (pas « --since » : après une coupure, l'horloge du Pi peut fausser le filtre par heure),
  # et seulement ce qui suit le dernier démarrage réussi
  logs=$(docker logs --tail 200 "$Z2M" 2>&1)
  ok=$(grep -n 'Zigbee2MQTT started' <<<"$logs" | tail -1 | cut -d: -f1)
  after=$(tail -n +"$(( ${ok:-0} + 1 ))" <<<"$logs")
  resets=$(grep -c 'ASH Adapter reset' <<<"$after")
  if { grep -qE 'Failed to start zigbee-herdsman|HOST_FATAL_ERROR' <<<"$after" || [ "$resets" -ge 8 ]; } && cooled zigbee; then
    touch "$STATE/zigbee"
    log "Zigbee : clé bloquée ($resets resets), remise à zéro"
    docker stop -t 15 "$Z2M" >/dev/null 2>&1 || docker kill "$Z2M" >/dev/null 2>&1
    sleep 2
    python3 "$HERE/zigbee-run-firmware.py" "$DONGLE" >>"$LOG" 2>&1
    sleep 2
    docker start "$Z2M" >/dev/null 2>&1 && log "Zigbee : Zigbee2MQTT relancé"
  fi
fi
