# Borne de recharge (OCPP) et batteries solaires

NeoHome parle directement à la borne **Hager Witty Pro** (XVL122SLM) avec le protocole **OCPP 1.6J**, sans cloud : c'est la borne qui appelle NeoHome sur le réseau de la maison. Les batteries **Zendure** (plus tard) sont lues par leur API locale.

## 1. Préparer NeoHome

À La Grange, l'API de NeoHome n'écoute que sur le Pi lui-même (`HTTP_HOST=127.0.0.1`, derrière Caddy). La borne a donc besoin d'une porte à elle, ouverte sur le réseau de la maison. Dans `~/apps/neohome/.env` :

```env
OCPP_PORT=9000
# Facultatif : un jeton que la borne devra donner (voir plus bas)
# OCPP_TOKEN=une-phrase-longue-et-secrete
```

Puis relancer : `GIT_SHA=$(git rev-parse --short HEAD) docker compose up -d --build`.

Le conteneur est en réseau hôte : le port 9000 est directement celui du Pi. Si un pare-feu est actif sur le Pi (ufw), l'ouvrir pour le réseau local seulement, par exemple `sudo ufw allow from 192.168.1.0/24 to any port 9000`.

Donne au Pi **une adresse fixe** (réservation DHCP dans la box) : la borne ne la cherchera pas ailleurs. Une adresse fixe pour la borne aussi, c'est plus simple pour la retrouver.

## 2. Régler la borne dans l'appli Hager Charge

La Witty Pro a deux prises Ethernet : brancher l'une sur la box (ou un switch). Dans l'appli **Hager Charge**, rubrique OCPP (supervision, « CPO ») :

| Champ | Valeur |
|---|---|
| Adresse du serveur (URL du CPO) | `ws://<IP du Pi>:9000/ocpp` |
| Identifiant de la borne (charge point id) | `borne` |

La borne ajoute elle-même son identifiant à l'adresse et se connecte sur `ws://<IP du Pi>:9000/ocpp/borne`. Si l'appli ne demande qu'une adresse complète, mettre directement `ws://<IP du Pi>:9000/ocpp/borne`. Les deux fonctionnent.

Dès que la borne est reliée, la carte **Borne de recharge** de la page Électricité affiche son état, et l'appareil « Borne de recharge » apparaît dans Appareils (dans le garage s'il existe, sinon dans la première pièce : on peut le déplacer).

### Avec un jeton (`OCPP_TOKEN`)

Sans jeton, n'importe quel appareil du réseau local pourrait se faire passer pour une borne. Avec `OCPP_TOKEN`, la borne doit présenter ce jeton, au choix :

- dans l'adresse : `ws://<IP du Pi>:9000/ocpp/<jeton>` + identifiant `borne` (la borne obtient `…/ocpp/<jeton>/borne`) ;
- en mot de passe, si l'appli propose une authentification (OCPP 1.6 « profil de sécurité 1 », authentification basique) : utilisateur `borne`, mot de passe = le jeton ;
- en paramètre `?token=<jeton>` pour les outils de test (pas pour la borne : elle ajoute son identifiant après).

### Badges RFID

Par défaut NeoHome accepte tous les badges. Pour n'en accepter que certains : `OCPP_ID_TAGS=04A2B3C4,04FFEE11` (numéros séparés par des virgules ; ils s'affichent dans les journaux de NeoHome au premier passage). Le démarrage depuis NeoHome utilise le badge interne `NEOHOME`, toujours accepté.

## 3. Ce que fait NeoHome

- Accepte la borne et l'heure (BootNotification, battement toutes les 60 s).
- Suit l'état de la prise : libre, voiture branchée, en charge, en pause, terminé, en défaut.
- Range chaque recharge : début, fin, index du compteur MID au début et à la fin, énergie en kWh, badge. Total du mois.
- Enregistre puissance, énergie et courant par phase envoyés par la borne : graphiques comme pour n'importe quel appareil.
- Boutons **Démarrer**, **Arrêter**, **Limiter à N A** (profil de recharge par défaut « TxDefaultProfile », en ampères par phase ; 0 A = pause).
- Côté programme, aussi : rendre la borne disponible / indisponible, la redémarrer, lire et changer sa configuration (`GetConfiguration` est lu à chaque démarrage de la borne et visible dans `GET /api/ev`).
- **Conseil solaire** (`GET /api/ev/advice`) : le courant qu'il faudrait demander pour ne charger qu'avec le surplus. **Affiché seulement** : NeoHome n'envoie aucun ordre tout seul.

## 4. Ce qu'il ne fait pas encore

- Piloter la borne automatiquement au soleil : il faut d'abord la mesure en temps réel du compteur (module TIC sur le Linky) et quelques jours d'observation avec le vrai matériel.
- Programmer des plages horaires, gérer les badges depuis l'interface, mettre à jour le logiciel de la borne, OCPP 2.0.1, TLS avec certificats client (profils 2 et 3).
- Lire la batterie de la Tesla : en recharge AC, la voiture ne la transmet pas à la borne.

### Attention à l'abonnement

En triphasé 9 kVA, l'abonnement autorise environ **13 A par phase pour toute la maison**. La Model Y à 16 A × 3 (11 kW) le dépasse à elle seule : le Linky couperait. Garder la **gestion dynamique de charge** de la Witty Pro (avec son capteur de courant) activée, ou limiter la borne à 13 A au plus (moins si la maison consomme en même temps), ou passer à 12 kVA. Le conseil de NeoHome tient compte de l'abonnement (réglable dans `PUT /api/ev/settings`, `subscriptionKva`).

### Réglages utiles de la borne

Pour avoir la puissance et le courant en direct, la borne doit les envoyer : clés OCPP `MeterValuesSampledData` (mettre `Energy.Active.Import.Register,Power.Active.Import,Current.Import`) et `MeterValueSampleInterval` (30 secondes, par exemple). Leurs valeurs actuelles sont dans `GET /api/ev` → `charger.config`.

## 5. Par l'adresse publique (wss://) : à éviter

Préférer `ws://` sur le réseau local : rien ne sort de la maison, et la recharge reste pilotable si internet tombe. Si la borne devait passer par le domaine public en `wss://` (Caddy fait le TLS et transmet les WebSocket sans réglage spécial) :

- l'authentification basique de Caddy bloquerait la borne : laisser passer `/ocpp/*` sans elle, et **régler `OCPP_TOKEN`** (sans jeton, NeoHome refuse toute borne qui arrive par un relais) ;

  ```caddy
  @ocpp path /ocpp/*
  handle @ocpp {
      reverse_proxy 127.0.0.1:3081
  }
  ```

- l'adresse dans Hager Charge devient `wss://<domaine>/ocpp/<jeton>` avec l'identifiant `borne`.

## 6. Batteries solaires Zendure

NeoHome lit les batteries Zendure (SolarFlow 800, 800 Pro, 2400 AC, Hyper…) par leur API locale « zenSDK » ([documentation](https://github.com/Zendure/zenSDK)) :

1. Dans l'appli Zendure, activer l'accès local : ajouter un « HEMS » puis quitter pour appliquer (coupé par défaut depuis la norme EN 18031).
2. Donner une adresse fixe à chaque batterie, puis dans `.env` : `ZENDURE_HOSTS=192.168.1.60` (plusieurs : séparées par des virgules).

La carte **Batteries solaires** affiche alors charge, production des panneaux, puissance envoyée à la maison et charge / décharge ; l'appareil « Batterie solaire » garde l'historique. Les réglages (limite vers la maison, limite de charge, sens charge / décharge) existent dans le code (`ZendureService`) mais ne sont pas encore proposés dans l'interface.

## 7. Essayer sans matériel

```bash
ZWAVE_MODE=none ENERGY_SIMULATOR=1 AUTH_MODE=proxy npm run dev
```

Une borne simulée (voiture branchée, 16 A × 3) se connecte à NeoHome et une batterie Zendure simulée répond sur un port local.

## Réglages (variables d'environnement)

| Variable | Rôle | Par défaut |
|---|---|---|
| `OCPP_PORT` | Port réservé à la borne (en plus de `/ocpp/…` sur le port principal) | aucun |
| `OCPP_HOST` | Interface d'écoute de ce port | `0.0.0.0` |
| `OCPP_TOKEN` | Jeton exigé de la borne | aucun |
| `OCPP_ID_TAGS` | Badges acceptés, séparés par des virgules | tous |
| `ZENDURE_HOSTS` | Adresses des batteries Zendure | désactivé |
| `ENERGY_SIMULATOR` | Borne et batterie simulées | non |
