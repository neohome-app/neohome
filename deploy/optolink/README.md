# Relais Optolink

Pour lire une chaudière Viessmann, NeoHome parle à son port de service (Optolink) avec le cordon USB Viessmann
(réf. 7856059) ou un cordon compatible. Quand la machine NeoHome n'est pas à portée du cordon, une petite machine
posée près de la chaudière (un vieux Raspberry Pi suffit) fait le relais par le réseau.

Le relais ne comprend rien à ce qui passe : il recopie les octets entre le cordon et NeoHome. Tout le reste
(protocole, adresses, relevés) est dans NeoHome (`src/viessmann/`), qui se met à jour comme d'habitude.

## Installation sur la machine du cordon

Python 3 suffit, rien d'autre à installer.

```bash
sudo mkdir -p /opt/relais-optolink
sudo cp relais-optolink.py /opt/relais-optolink/
sudo cp relais-optolink.service /etc/systemd/system/   # y mettre l'adresse de la machine NeoHome après --allow
sudo systemctl daemon-reload && sudo systemctl enable --now relais-optolink
```

Puis dans NeoHome : Réseau → Chaudière → adresse de cette machine.

- Port d'écoute : 3002 (`--listen`). Seules les adresses données à `--allow` peuvent se connecter.
- Journal : `journalctl -u relais-optolink -f`.
- Le cordon est trouvé tout seul : le seul port série, ou le seul qui ne soit pas une clé radio (ConBee, Sonoff, Z-Wave…), puce CH340 en priorité. Sinon `--port /dev/serial/by-id/…` (réglage utilisé en essai depuis le 12/12, une ConBee II étant branchée sur le même Pi).

## Ce que NeoHome fait de la chaudière

Lecture seule, pour l'instant : températures, brûleur, pompe, vanne d'inversion, réglages, compteurs, horloge,
historique des défauts. Aucune écriture n'est envoyée au régulateur.

Régulateur vérifié : famille 20CB (Vitotronic 200 des Vitodens 200-W, 222-F, 242-F, 333-F), sur une Vitodens
222-F B2SB de 2018. Une autre famille est lue avec les mêmes adresses et signalée « non vérifiée ».
