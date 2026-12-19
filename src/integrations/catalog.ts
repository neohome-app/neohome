import type { Device, DeviceKind, IntegrationId } from "../devices.js";

export type IntegrationStatus = "active" | "needs-hardware" | "planned" | "disabled";

export interface AddMethod {
  id: "manual" | "pairing" | "smartstart" | "discovery";
  label: string;
  available: boolean;
  /** Ce qu'il faut savoir ou faire pour l'utiliser. */
  hint: string;
}

export interface IntegrationInfo {
  id: IntegrationId | "weather";
  name: string;
  description: string;
  status: IntegrationStatus;
  statusText: string;
  devices: number;
  kinds: DeviceKind[];
  addMethods: AddMethod[];
  /** Matériel ou logiciel à installer avant de pouvoir l'utiliser. */
  requirements: string[];
  /** Champ « identifiant » à demander pour un ajout manuel. */
  externalIdLabel?: string;
}

export interface CatalogContext {
  devices: Device[];
  zwaveMode: "zwave-js-ui" | "zwave-js";
  weatherEnabled: boolean;
  /** Appairage Z-Wave via l'API MQTT de Z-Wave JS UI (même avant la bascule). */
  zwaveAdminEnabled?: boolean;
  /** Pont Zigbee2MQTT (absent = ZIGBEE_MQTT_URL non réglé). Lu en direct à chaque appel. */
  zigbee?: { readonly connected: boolean; readonly bridgeOnline: boolean } | null;
  /** Serveur Matter (absent = MATTER_URL non réglé). */
  matter?: { readonly connected: boolean } | null;
  /** Wi-Fi local (absent = WIFI_ENABLED=false). */
  wifi?: { readonly mdnsAvailable: boolean } | null;
}

/**
 * Ce que NeoHome sait brancher, et dans quel état. Les statuts disent la vérité :
 * « à venir » tant que l'intégration n'est pas écrite, « matériel requis » tant que
 * le dongle ou le service n'existe pas sur le Pi.
 */
export function integrationCatalog(ctx: CatalogContext): IntegrationInfo[] {
  const count = (id: IntegrationId) => ctx.devices.filter((d) => d.integration === id).length;
  const zjs = ctx.zwaveMode === "zwave-js";
  const pair = zjs || ctx.zwaveAdminEnabled === true;
  return [
    {
      id: "zwave",
      name: "Z-Wave",
      description: "Vannes thermostatiques, prises, répéteurs. Clé Zooz ZST39 (série 800).",
      status: "active",
      statusText: zjs ? "Z-Wave JS en direct" : "Z-Wave JS UI, par MQTT",
      devices: count("zwave"),
      kinds: ["trv", "thermostat", "boiler-plug", "plug", "switch", "light", "sensor", "contact", "motion", "leak", "smoke", "repeater"],
      externalIdLabel: "Numéro de nœud Z-Wave",
      addMethods: [
        {
          id: "manual",
          label: "Déclarer un nœud existant",
          available: true,
          hint: "Pour un appareil déjà inclus dans le réseau : on donne son numéro de nœud.",
        },
        {
          id: "pairing",
          label: "Inclure un nouvel appareil",
          available: pair,
          hint: pair
            ? "Depuis la page Appairer : inclusion S2 avec le code à 5 chiffres, suivi en direct."
            : "Activer ZWAVE_ADMIN_ENABLED sur le Pi (ou après la bascule de la clé vers Z-Wave JS).",
        },
        {
          id: "smartstart",
          label: "SmartStart (QR code)",
          available: zjs,
          hint: zjs
            ? "On scanne le QR code de l'appareil, puis il s'inclut seul dès qu'on l'alimente sur place. Pratique à distance."
            : "Disponible après la bascule de la clé vers Z-Wave JS.",
        },
      ],
      requirements: [],
    },
    zigbeeEntry(ctx, count("zigbee")),
    wifiEntry(ctx, count("wifi")),
    {
      id: "camera",
      name: "Caméras",
      description: "Webcam jour/nuit sur Raspberry Pi 3 B+, caméras IP (RTSP / ONVIF).",
      status: "active",
      statusText: "Images fixes rafraîchies ; vidéo en direct à venir (go2rtc)",
      devices: count("camera"),
      kinds: ["camera"],
      externalIdLabel: "Adresse du flux (RTSP ou MJPEG)",
      addMethods: [{ id: "manual", label: "Ajouter une caméra", available: true, hint: "Adresse de l'instantané (image JPEG) de la caméra, depuis la page Appareils." }],
      requirements: ["Un relais vidéo sur le Pi (go2rtc) pour afficher les flux dans le navigateur, en HTTPS."],
    },
    matterEntry(ctx, count("matter")),
    {
      id: "weather",
      name: "Météo",
      description: "Open-Meteo, partout dans le monde ; Météo-France (AROME / ARPEGE) en France.",
      status: ctx.weatherEnabled ? "active" : "disabled",
      statusText: ctx.weatherEnabled ? "Prévisions toutes les 30 min" : "Désactivée",
      devices: 0,
      kinds: [],
      addMethods: [],
      requirements: [],
    },
  ];
}

function zigbeeEntry(ctx: CatalogContext, devices: number): IntegrationInfo {
  const z = ctx.zigbee;
  const live = Boolean(z?.connected && z.bridgeOnline);
  return {
    id: "zigbee",
    name: "Zigbee",
    description: "Capteurs, boutons, prises et ampoules peu chers (Aqara, Sonoff, IKEA, Philips Hue…), et le module ZLinky du compteur Linky.",
    // Pas réglé : il manque le matériel. Réglé mais muet : coupé (dongle débranché, service arrêté).
    status: live ? "active" : z ? "disabled" : "needs-hardware",
    statusText: live
      ? "Zigbee2MQTT en ligne"
      : z?.connected
        ? "Zigbee2MQTT ne répond pas : le dongle est-il branché ?"
        : z
          ? "Serveur MQTT de Zigbee2MQTT injoignable"
          : "Pas encore réglé (ZIGBEE_MQTT_URL)",
    devices,
    kinds: ["sensor", "contact", "motion", "leak", "smoke", "plug", "switch", "light", "trv", "meter", "repeater"],
    externalIdLabel: "Adresse IEEE",
    addMethods: [
      {
        id: "pairing",
        label: "Ouvrir le réseau Zigbee",
        available: live,
        hint: live
          ? "Depuis la page Réseau : le réseau s'ouvre 2 minutes, on met l'appareil en mode appairage, il apparaît tout seul."
          : "Arrive avec le dongle et Zigbee2MQTT (voir infra/zigbee2mqtt).",
      },
    ],
    requirements: live
      ? []
      : [
          "Un coordinateur Zigbee : clé USB (SONOFF Dongle Plus MG24, pilote « ember ») sur une rallonge USB, loin du Pi.",
          "Zigbee2MQTT et un broker Mosquitto en conteneurs sur le Pi, puis ZIGBEE_MQTT_URL dans la configuration de NeoHome.",
        ],
  };
}

function wifiEntry(ctx: CatalogContext, devices: number): IntegrationInfo {
  const w = ctx.wifi;
  return {
    id: "wifi",
    name: "Wi-Fi local",
    description: "Shelly, ESPHome, WiZ, Smart Life et accessoires HomeKit (passerelle de volets) : pilotés en direct sur le réseau local, sans cloud.",
    status: w ? "active" : "disabled",
    statusText: w ? (w.mdnsAvailable ? "Recherche automatique et ajout par adresse IP" : "Ajout par adresse IP") : "Désactivé (WIFI_ENABLED)",
    devices,
    kinds: ["plug", "switch", "light", "cover", "sensor", "meter", "contact", "motion", "boiler-plug"],
    externalIdLabel: "Identifiant de l'appareil Wi-Fi",
    addMethods: [
      {
        id: "discovery",
        label: "Découvrir sur le réseau",
        available: Boolean(w?.mdnsAvailable),
        hint: w?.mdnsAvailable
          ? "Depuis la page Réseau : recherche des Shelly, des ESPHome et des WiZ. Dans Docker, il faut le réseau de l'hôte."
          : "Recherche automatique coupée (WIFI_MDNS) : ajoute l'appareil par son adresse IP.",
      },
      {
        // Pas par le formulaire générique : la page Réseau interroge l'appareil avant de l'ajouter.
        id: "manual",
        label: "Ajouter par adresse IP",
        available: false,
        hint: "Depuis la page Réseau, section Wi-Fi local : l'adresse IP de l'appareil (visible dans sa page web ou sur la box).",
      },
    ],
    requirements: w ? [] : ["Aucun matériel : il suffit que l'appareil soit sur le Wi-Fi de la maison. Réactiver avec WIFI_ENABLED=true."],
  };
}

function matterEntry(ctx: CatalogContext, devices: number): IntegrationInfo {
  const m = ctx.matter;
  const live = Boolean(m?.connected);
  return {
    id: "matter",
    name: "Matter / Thread",
    description: "Le standard récent, multi-marques (IKEA, Eve, Nanoleaf, Aqara…). Thread pour les appareils sur pile.",
    status: live ? "active" : m ? "disabled" : "needs-hardware",
    statusText: live ? "Serveur Matter en ligne" : m ? "Serveur Matter injoignable : le service tourne-t-il ?" : "Pas encore réglé (MATTER_URL)",
    devices,
    kinds: ["plug", "switch", "light", "cover", "sensor", "contact", "motion", "leak", "thermostat"],
    externalIdLabel: "Identifiant Matter",
    addMethods: [
      {
        id: "pairing",
        label: "Appairer (code Matter)",
        available: live,
        hint: live ? "Depuis la page Réseau : saisis le code à 11 chiffres sous le QR code de l'appareil." : "Arrive avec matter-server sur le Pi.",
      },
    ],
    requirements: live
      ? []
      : [
          "Un contrôleur Matter sur le Pi (matter-server, en TypeScript), puis MATTER_URL dans la configuration de NeoHome.",
          "Pour Thread : une clé radio en firmware OpenThread RCP et un routeur de bordure (OpenThread Border Router), puis MATTER_OTBR_URL.",
        ],
  };
}
