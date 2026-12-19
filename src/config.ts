import { z } from "zod";

export const ZWAVE_MODES = ["direct", "mqtt", "simulator", "none"] as const;
export type ZwaveMode = (typeof ZWAVE_MODES)[number];

const bool = z
  .string()
  .optional()
  .transform((v) => v === "1" || v?.toLowerCase() === "true");

const EnvSchema = z.object({
  HTTP_HOST: z.string().default("0.0.0.0"),
  HTTP_PORT: z.coerce.number().int().positive().default(3000),

  MQTT_URL: z.string().url().default("mqtt://localhost:1883"),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  /** Topics à écouter, séparés par des virgules. */
  MQTT_TOPICS: z.string().default("zwave/#"),
  /** Préfixe des topics publiés par Z-Wave JS UI. */
  ZWAVE_PREFIX: z.string().default("zwave"),
  /**
   * Administration du réseau Z-Wave (inclusion, exclusion, ping…) via l'API MQTT
   * de Z-Wave JS UI. Connexion séparée, limitée à une liste blanche d'ordres :
   * MQTT_WRITE_ENABLED reste false pour tout le reste.
   */
  ZWAVE_ADMIN_ENABLED: bool,
  /** Nom du client passerelle Z-Wave JS UI dans les topics `_CLIENTS/…`. */
  ZWAVE_GATEWAY: z.string().default("ZWAVE_GATEWAY-zwave-js-ui"),
  /**
   * Garde-fou : tant que c'est false, NeoHome ne publie RIEN sur le MQTT de Z-Wave JS UI
   * (hors liste blanche de l'administration).
   */
  MQTT_WRITE_ENABLED: bool,
  /**
   * Interrupteur général du pilotage (consignes, modes, prise chaudière).
   */
  COMMANDS_ENABLED: bool,

  /** Prévisions Open-Meteo (nécessite latitude/longitude dans le registre). */
  WEATHER_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === undefined || !["0", "false", "non"].includes(v.toLowerCase())),
  WEATHER_MINUTES: z.coerce.number().int().positive().default(30),

  DB_PATH: z.string().default("./data/neohome.db"),
  DEVICES_FILE: z.string().default("./config/devices.yaml"),
  /** Plan 3D de la maison (facultatif, propre à chaque maison). Par défaut : house3d.json à côté de DEVICES_FILE. */
  HOUSE3D_FILE: z.string().optional(),
  /** Page du tableau de bord servie sur `/`. */
  PUBLIC_INDEX: z.string().default("./public/index.html"),
  /** Durée de conservation du journal brut des messages MQTT. */
  EVENT_RETENTION_DAYS: z.coerce.number().int().positive().default(30),

  /**
   * Comment NeoHome parle au Z-Wave :
   *  - direct    : Z-Wave JS UI autonome, WebSocket (ZWAVE_WS_URL) — par défaut ;
   *  - mqtt      : Z-Wave JS UI écouté par MQTT, administration par son API MQTT ;
   *  - simulator : réseau simulé (démo, essais) ;
   *  - none      : pas de Z-Wave.
   * Une valeur inconnue (ancienne installation) est ignorée : on repart sur le mode par défaut.
   */
  ZWAVE_MODE: z.preprocess((v) => (typeof v === "string" && ZWAVE_MODES.includes(v as ZwaveMode) ? v : undefined), z.enum(ZWAVE_MODES).optional()),
  ZWAVE_WS_URL: z.string().default("ws://127.0.0.1:3001"),
  /**
   * Zigbee via Zigbee2MQTT : adresse du broker MQTT où Zigbee2MQTT publie
   * (ex. mqtt://127.0.0.1:1883). Vide = intégration Zigbee désactivée.
   */
  ZIGBEE_MQTT_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  ZIGBEE_MQTT_USERNAME: z.string().optional(),
  ZIGBEE_MQTT_PASSWORD: z.string().optional(),
  /** Topic de base de Zigbee2MQTT (réglage `mqtt.base_topic`). */
  ZIGBEE_BASE_TOPIC: z.string().min(1).default("zigbee2mqtt"),
  /**
   * Réseaux Zigbee supplémentaires (une autre clé, sur une autre machine, là où la première ne
   * porte pas) : « garage=mqtt://192.168.1.30:1883 », plusieurs séparés par des virgules.
   */
  ZIGBEE_EXTRA: z.string().optional(),
  ZIGBEE_EXTRA_USERNAME: z.string().optional(),
  ZIGBEE_EXTRA_PASSWORD: z.string().optional(),
  /**
   * Matter via matter-server (projet matter.js) : adresse WebSocket du serveur
   * (ex. ws://127.0.0.1:5580/ws). Vide = intégration Matter désactivée.
   */
  MATTER_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  /** API REST du routeur de bordure Thread (OpenThread), pour transmettre le réseau Thread aux appareils. */
  MATTER_OTBR_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  /**
   * Wi-Fi local (Shelly, ESPHome, WiZ) : activé par défaut, aucun matériel requis.
   * WIFI_MDNS : recherche automatique (mDNS). Ne voit rien dans un conteneur Docker sans
   * `network_mode: host` ; l'ajout par adresse IP marche partout.
   */
  WIFI_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === undefined || !["0", "false", "non"].includes(v.toLowerCase())),
  /**
   * Nom annoncé sur le réseau de la maison (mDNS), pour ouvrir http://neohome.local:8080 quel que soit
   * le nom de la machine. « neohome » par défaut ; « non » pour ne rien annoncer.
   */
  LOCAL_NAME: z.string().optional(),
  WIFI_MDNS: z
    .string()
    .optional()
    .transform((v) => v === undefined || !["0", "false", "non"].includes(v.toLowerCase())),
  /** WiZ (ampoules et prises Wi-Fi, UDP 38899 / 38900). `false` pour ne pas ouvrir ces ports. */
  WIFI_WIZ: z
    .string()
    .optional()
    .transform((v) => v === undefined || !["0", "false", "non"].includes(v.toLowerCase())),
  /** Programme ffmpeg, qui lit le flux vidéo local des caméras (paquet « ffmpeg » de Debian). */
  FFMPEG_PATH: z.string().min(1).default("ffmpeg"),
  /** Tuya en local (Smart Life, LSC Smart Connect : UDP 6666 / 6667 / 7000, TCP 6668). `false` pour ne pas ouvrir ces ports. */
  WIFI_TUYA: z
    .string()
    .optional()
    .transform((v) => v === undefined || !["0", "false", "non"].includes(v.toLowerCase())),
  /** HomeKit en local (passerelles de volets, ponts d'éclairage : appairage par code à 8 chiffres). `false` pour le couper. */
  WIFI_HOMEKIT: z
    .string()
    .optional()
    .transform((v) => v === undefined || !["0", "false", "non"].includes(v.toLowerCase())),
  /** Relève des Shelly et des WiZ (secondes). */
  WIFI_POLL_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
  /** builtin : mot de passe NeoHome ; proxy : authentification faite en amont (Caddy…). */
  AUTH_MODE: z.enum(["builtin", "proxy"]).default("builtin"),
  /**
   * Envoi des invitations par e-mail, ex. smtps://utilisateur:motdepasse@smtp.gmail.com:465.
   * Réglable aussi dans Réglages → Envoi des e-mails (prioritaire). Vide = l'admin copie le lien lui-même.
   */
  SMTP_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^smtps?:\/\//i).optional()),
  /** Expéditeur des e-mails, ex. « NeoHome <maison@exemple.fr> ». */
  MAIL_FROM: z.string().optional(),
  /**
   * Adresse publique de NeoHome, utilisée dans les liens d'invitation et de tablette
   * (ex. https://neohome.exemple.fr). Réglable aussi dans Réglages ; vide = l'adresse de la page de l'admin.
   */
  PUBLIC_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  /** Dossier de l'interface web compilée. */
  WEB_DIR: z.string().default("./web/dist"),
  /** Contact (https://… ou mailto:…) donné aux services de notification (Apple, Google, Mozilla). */
  /** Relais des notifications de l'appli iPhone (vide : désactivé). */
  PUSH_RELAY_URL: z.string().url().or(z.literal("")).default("https://push.neohome.fr"),
  /** Relais d'accès à distance (la maison s'y connecte d'elle-même, sans réglage de box). Vide : pas d'accès à distance proposé. */
  REMOTE_RELAY_URL: z.string().url().or(z.literal("")).default("https://relais.neohome.fr"),
  /** Service d'abonnement NeoHome Confort (Stripe). Vide : la rubrique Abonnement n'est pas proposée. */
  ABONNEMENT_URL: z.string().url().or(z.literal("")).default("https://neohome.fr/api/abonnement"),
  PUSH_SUBJECT: z.string().regex(/^(https:\/\/|mailto:)/).default("https://neohome.fr"),
  /** Dossier des sauvegardes (archives neohome-*.tgz), pour la page Santé. Facultatif. */
  BACKUP_DIR: z.string().optional(),
  /**
   * Dossier dont tout le contenu part dans chaque sauvegarde (sous extra/) : on y monte en lecture seule
   * le dossier et les clés du réseau Z-Wave, et les réglages de l'installation (.env…).
   */
  BACKUP_EXTRA_DIR: z.string().optional(),
  /** Clé de l'app Dropbox (connexion par code, sans secret) proposée pour les sauvegardes. */
  DROPBOX_APP_KEY: z.string().optional(),
  /** Client OAuth Google de type « TV et appareils à saisie limitée » (Google Drive), proposé par défaut. */
  GOOGLE_DRIVE_CLIENT_ID: z.string().optional(),
  GOOGLE_DRIVE_CLIENT_SECRET: z.string().optional(),

  /**
   * Borne de recharge (OCPP 1.6J). Elle se connecte toujours sur /ocpp/<identifiant> du serveur principal ;
   * OCPP_PORT ouvre en plus un port réservé à la borne, sur OCPP_HOST (toutes les interfaces par défaut),
   * utile quand l'API n'écoute que sur 127.0.0.1 derrière Caddy. Voir docs/borne-ocpp.md.
   */
  OCPP_PORT: z.coerce.number().int().positive().optional(),
  OCPP_HOST: z.string().default("0.0.0.0"),
  /** Jeton exigé de la borne (dans l'adresse ou en mot de passe) ; vide = pas de jeton. */
  OCPP_TOKEN: z.string().optional(),
  /** Badges RFID acceptés, séparés par des virgules ; vide = tous. */
  OCPP_ID_TAGS: z.string().optional(),
  /** Batteries Zendure (API locale zenSDK) : adresses IP séparées par des virgules ; vide = désactivé. */
  ZENDURE_HOSTS: z.string().optional(),
  /** Démo sans matériel : borne et batterie Zendure simulées. */
  ENERGY_SIMULATOR: bool,

  /**
   * Compréhension locale de l'assistant : serveur d'embeddings EmbeddingGemma (llama.cpp,
   * API compatible OpenAI). Vide = désactivé, l'assistant garde ses règles seules.
   */
  EMBED_URL: z.string().optional(),
  /** Au-dessus de ce score, l'assistant propose l'action (toujours avec validation). */
  EMBED_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.82),
  /** Entre ce score et le précédent, il demande « tu voulais dire… ? ». */
  EMBED_SUGGEST_SCORE: z.coerce.number().min(0).max(1).default(0.7),

  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return EnvSchema.parse(env);
}

export function topicList(config: Config): string[] {
  return config.MQTT_TOPICS.split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}
