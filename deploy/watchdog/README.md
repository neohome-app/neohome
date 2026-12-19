# Chien de garde du Pi

Après une coupure de courant, la **clé Zigbee** SONOFF (EFR32 MG24) peut rester plantée : Zigbee2MQTT boucle sur « ASH Adapter reset ».

Autre panne, vue le 21/11/2026 : la clé fait un **décrochage USB** (débranchée puis rebranchée dans la même seconde), Zigbee2MQTT s'arrête (« Adapter disconnected », code 2), Docker le relance une fois avant le retour de la clé puis abandonne. Le conteneur reste arrêté.

`neohome-watchdog.sh` répare les deux, au plus une fois toutes les 10 minutes chacun, et note tout dans `/var/log/neohome-watchdog.log`.
La clé est débloquée comme avec `ember-zli` : remise à zéro par DTR/RTS (bootloader), puis « run firmware ».

## Installation (une fois)

```
sudo apt-get install -y python3-serial
sudo crontab -l 2>/dev/null | grep -v neohome-watchdog | { cat; echo "*/2 * * * * $HOME/apps/neohome/deploy/watchdog/neohome-watchdog.sh"; } | sudo crontab -
```

Noms par défaut : conteneur `zigbee2mqtt`, clé `/dev/serial/by-id/*SONOFF*Dongle*`
(variables `Z2M_CONTAINER`, `ZIGBEE_DONGLE` pour changer).

Test à blanc de la clé (arrête Zigbee2MQTT le temps du test) :
```
docker stop zigbee2mqtt && sudo python3 deploy/watchdog/zigbee-run-firmware.py /dev/serial/by-id/usb-SONOFF_* ; docker start zigbee2mqtt
```
