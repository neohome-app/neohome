import { EventEmitter } from "node:events";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { Auth } from "./auth.js";
import { Mailer } from "./mail.js";
import { AutomationEngine } from "./automation/engine.js";
import { Notifier } from "./automation/notify.js";
import { SceneRepo } from "./automation/scenes.js";
import { CommandService } from "./commands/service.js";
import type { CommandBackend } from "./commands/types.js";
import { loadConfig, topicList } from "./config.js";
import type { Device } from "./devices.js";
import { loadRegistry } from "./devices.js";
import { LinkyService } from "./energy/linky.js";
import { TariffService } from "./energy/tariffs.js";
import { BoilerService } from "./energy/service.js";
import { FuelService } from "./energy/fuel.js";
import { ZendureService } from "./energy/zendure.js";
import { ViessmannService } from "./viessmann/service.js";
import { registerViessmannApi } from "./http/viessmannApi.js";
import { startZendureSimulator } from "./energy/zendureSimulator.js";
import { OcppServer } from "./ev/ocpp.js";
import { ChargePointSimulator } from "./ev/simulator.js";
import { registerEvApi } from "./http/evApi.js";
import { registerFuelApi } from "./http/fuelApi.js";
import { ApnsService } from "./push/apns.js";
import { LinkWatch } from "./health/watch.js";
import { backupDirsFor, diskInfo, findLastBackup, gitSha, healthReport } from "./health/report.js";
import { openHome } from "./home.js";
import { PushService } from "./push/push.js";
import { PhotoService } from "./photos/photos.js";
import { registerApi, type SiteSettings } from "./http/api.js";
import { registerAddApi } from "./http/addApi.js";
import { AddService } from "./add/service.js";
import { loadCatalog } from "./catalog/catalog.js";
import { registerHeatingApi } from "./http/heatingApi.js";
import { ReliefGuard } from "./heating/relief.js";
import { HeatingService } from "./heating/schedule.js";
import { sunTimes } from "./weather/sun.js";
import { exprContext, VirtualService } from "./virtual.js";
import { run as runExpr } from "./expr.js";
import { registerVirtualApi } from "./http/virtualApi.js";
import { registerBackupApi } from "./http/backupApi.js";
import { applyPendingRestore, BackupService, packageSources } from "./backup.js";
import { CameraService } from "./camera.js";
import { LlmAssistant } from "./assistant/llm.js";
import { DEFAULT_MATCHER, HttpEmbedder, IntentMatcher } from "./assistant/intents.js";
import { registerCameraApi } from "./http/cameraApi.js";
import { buildServer } from "./http/server.js";
import { Ingest } from "./ingest.js";
import { createAdminConnection, createListener, type Listener } from "./mqtt/readonly.js";
import { Store } from "./store/db.js";
import { fetchForecast, fetchPastDays } from "./weather/openmeteo.js";
import { buildNormals } from "./energy/heatModel.js";
import { ADMIN_APIS, ZwaveAdmin, type NetworkAdmin } from "./zwave/admin.js";
import { ZwaveMqttBackend } from "./commands/zwaveMqttBackend.js";
import { ZjsClient } from "./zwave/zjs/client.js";
import { ZwaveNetwork } from "./zwave/zjs/network.js";
import { muteHeads } from "./zwave/muteHeads.js";
import { seedDemoHistory } from "./zwave/zjs/demoHistory.js";
import { startSimulator, type Simulator } from "./zwave/zjs/simulator.js";
import { ZigbeeBridge } from "./zigbee/bridge.js";
import { MatterBridge } from "./matter/bridge.js";
import { MatterConnection } from "./matter/connection.js";
import { createZigbeeTransport } from "./zigbee/mqtt.js";
import { ZigbeeNetworks, parseExtraNetworks } from "./zigbee/networks.js";
import { HomeKitHub } from "./homekit/hub.js";
import { createMdnsScanner } from "./wifi/discovery.js";
import { announceLocalName, machineName, nameToAnnounce } from "./net/localName.js";
import { CameraStreams } from "./cameraStream.js";
import { RemoteTunnel } from "./remote/tunnel.js";
import { Abonnement } from "./abonnement.js";
import { WifiManager } from "./wifi/manager.js";
import { createTuyaListener, TuyaHub } from "./wifi/tuyaHub.js";
import { APT_SOURCES, ENABLED_LINK, REQUEST_FILE, STATUS_FILE, checkUpdate, currentStatus, installedVersion } from "./update.js";
import { AutoUpdate } from "./updateAuto.js";
import { builtinConnections } from "./builtin.js";
import { houseTz } from "./tz.js";
import { createWizSocket } from "./wifi/wiz.js";
import { attachShellyWs } from "./wifi/ws.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const VERSION = (() => {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "dev";
  }
})();

async function main() {
  const config = loadConfig();
  // Restauration demandée depuis l'interface : appliquée avant d'ouvrir la base.
  const restored = applyPendingRestore(config.DB_PATH);
  const store = new Store(config.DB_PATH);
  const intents = config.EMBED_URL
    ? new IntentMatcher(new HttpEmbedder(config.EMBED_URL), { ...DEFAULT_MATCHER, minScore: config.EMBED_MIN_SCORE, suggestScore: config.EMBED_SUGGEST_SCORE })
    : undefined;
  // Le YAML ne sert qu'au premier démarrage (import) et aux réglages du site par défaut.
  const yamlRegistry = existsSync(config.DEVICES_FILE) ? loadRegistry(config.DEVICES_FILE) : { site: { name: "Ma maison" }, devices: [] };
  const home = openHome(yamlRegistry, store);
  const ingest = new Ingest(store, config.ZWAVE_PREFIX, home.devices);
  home.repo.on("changed", () => ingest.setDevices(home.devices));
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  const startedAt = Date.now();
  // Une installation existante (appareils déjà là) n'a pas besoin de l'assistant.
  if (!store.setting<boolean>("setup.done", false) && !home.repo.isEmpty()) store.setSetting("setup.done", true);
  const site = (): SiteSettings => ({ ...yamlRegistry.site, ...store.setting<Partial<SiteSettings>>("site", {}) }) as SiteSettings;

  const zwaveMode = config.ZWAVE_MODE ?? "direct";
  const log = (level: "info" | "warn" | "error", msg: string) => app.log[level](msg);

  // ---- Z-Wave : direct (WebSocket Z-Wave JS) ou simulé ----
  let simulator: Simulator | null = null;
  let network: ZwaveNetwork | undefined;
  if (zwaveMode === "direct" || zwaveMode === "simulator") {
    let url = config.ZWAVE_WS_URL;
    if (zwaveMode === "simulator") {
      simulator = await startSimulator({ tickMs: 60_000 });
      url = simulator.url;
      seedDemoHistory(store, home.devices);
    }
    const client = new ZjsClient({ url, log });
    network = new ZwaveNetwork(client, { store, ingest, devices: () => home.devices, log });
    network.on("change", () => bus.emit("event", { type: "zwave-admin", data: network!.state() }));
    client.start();
  }

  // ---- Z-Wave : Z-Wave JS UI écouté par MQTT (administration par son API MQTT) ----
  let listener: Listener | null = null;
  let mqttAdmin: ZwaveAdmin | null = null;
  if (zwaveMode === "mqtt") {
    listener = createListener({ url: config.MQTT_URL, username: config.MQTT_USERNAME, password: config.MQTT_PASSWORD, topics: topicList(config), writeEnabled: config.MQTT_WRITE_ENABLED, log });
    listener.onMessage((topic, payload, retained) => ingest.handle(topic, payload, retained));
    const apiBase = `${config.ZWAVE_PREFIX.replace(/\/+$/, "")}/_CLIENTS/${config.ZWAVE_GATEWAY}/api/`;
    const adminConn = config.ZWAVE_ADMIN_ENABLED
      ? createAdminConnection({
          url: config.MQTT_URL,
          username: config.MQTT_USERNAME,
          password: config.MQTT_PASSWORD,
          topics: ZwaveAdmin.topics(config.ZWAVE_PREFIX, config.ZWAVE_GATEWAY),
          allowTopic: (t) => t.startsWith(apiBase) && t.endsWith("/set") && (ADMIN_APIS as readonly string[]).includes(t.slice(apiBase.length, -4)),
          log,
        })
      : null;
    mqttAdmin = new ZwaveAdmin(adminConn ?? { connected: false, publish: () => {}, onMessage: () => {} }, {
      prefix: config.ZWAVE_PREFIX,
      gateway: config.ZWAVE_GATEWAY,
      enabled: config.ZWAVE_ADMIN_ENABLED,
      log: (e) => store.logCommand({ deviceId: e.node ? `zwave-nœud-${e.node}` : "réseau-zwave", action: e.action, value: e.value, backend: "zwave-js-ui", origin: "interface", status: e.status, error: e.error }),
    });
    mqttAdmin.on("change", (s) => bus.emit("event", { type: "zwave-admin", data: s }));
  }
  const admin: NetworkAdmin | undefined = network ?? mqttAdmin ?? undefined;

  // ---- Zigbee : Zigbee2MQTT (activé dès que ZIGBEE_MQTT_URL est réglé) ----
  // Réseaux supplémentaires (ZIGBEE_EXTRA) : une autre clé là où la première ne porte pas.
  let zigbee: ZigbeeNetworks | undefined;
  {
    const bridges: ZigbeeBridge[] = [];
    if (config.ZIGBEE_MQTT_URL) {
      const transport = createZigbeeTransport({ url: config.ZIGBEE_MQTT_URL, username: config.ZIGBEE_MQTT_USERNAME, password: config.ZIGBEE_MQTT_PASSWORD, baseTopic: config.ZIGBEE_BASE_TOPIC, log });
      bridges.push(new ZigbeeBridge(transport, { baseTopic: config.ZIGBEE_BASE_TOPIC, devices: () => home.devices, ingest, store, log }));
    }
    for (const n of parseExtraNetworks(config.ZIGBEE_EXTRA)) {
      const transport = createZigbeeTransport({ url: n.url, username: config.ZIGBEE_EXTRA_USERNAME, password: config.ZIGBEE_EXTRA_PASSWORD, baseTopic: n.baseTopic, log });
      bridges.push(new ZigbeeBridge(transport, { baseTopic: n.baseTopic, label: n.label, devices: () => home.devices, ingest, store, log }));
    }
    if (bridges.length) {
      zigbee = new ZigbeeNetworks(bridges);
      zigbee.on("change", (s) => bus.emit("event", { type: "zigbee", data: s }));
    }
  }

  // ---- Matter : matter-server (activé dès que MATTER_URL est réglé) ----
  let matter: MatterBridge | undefined;
  if (config.MATTER_URL) {
    matter = new MatterBridge(new MatterConnection(config.MATTER_URL, { log }), {
      devices: () => home.devices,
      ingest,
      otbrUrl: config.MATTER_OTBR_URL,
      log,
      // Empreintes des codes déjà appairés, pour répondre « déjà relié » à qui scanne deux fois le même appareil.
      codes: { get: () => store.setting<Record<string, number>>("matter.codes", {}), set: (codes) => store.setSetting("matter.codes", codes) },
    });
    matter.on("change", (s) => bus.emit("event", { type: "matter", data: s }));
  }

  // ---- Wi-Fi local : Shelly, ESPHome, WiZ (aucun matériel ; WIFI_ENABLED=false pour couper) ----
  const mdns = config.WIFI_ENABLED && config.WIFI_MDNS ? createMdnsScanner() : undefined;
  // HomeKit : NeoHome s'appaire aux accessoires avec leur code à 8 chiffres et leur parle en local.
  const homekit = config.WIFI_ENABLED && config.WIFI_HOMEKIT ? new HomeKitHub({ store, mdns, log }) : undefined;
  const wifi = config.WIFI_ENABLED
    ? new WifiManager({ store, devices: () => home.devices, ingest, pollMs: config.WIFI_POLL_SECONDS * 1000, mdns, wiz: config.WIFI_WIZ ? createWizSocket({ log }) : undefined, homekit, log })
    : undefined;
  homekit?.on("change", () => bus.emit("event", { type: "homekit", data: null }));
  wifi?.on("change", (s) => bus.emit("event", { type: "wifi", data: s }));
  // Tuya : le projet Tuya de l'utilisateur ne sert qu'à récupérer les clés locales ; le pilotage est local.
  const tuya = wifi && config.WIFI_TUYA ? new TuyaHub({ store, listen: createTuyaListener({ log }), log }) : undefined;
  tuya?.on("announce", (a) => wifi!.tuyaMoved(a.id, a.ip));
  // Image en direct des caméras qui ouvrent un flux local (RTSP) : lue par ffmpeg, à la demande.
  const streams = wifi
    ? new CameraStreams({ store, ffmpeg: config.FFMPEG_PATH, hostOf: (id) => { const d = home.repo.get(id); return d ? wifi.hostOf(d) : null; }, log: { warn: (m) => log("warn", m) } })
    : undefined;

  // ---- Accès à distance : la maison ouvre elle-même un tunnel vers le relais (éteint par défaut) ----
  const remote = new RemoteTunnel({
    store,
    relayUrl: config.REMOTE_RELAY_URL,
    localPort: config.HTTP_PORT,
    houseName: () => site().name ?? "",
    blocked: () => (config.AUTH_MODE === "proxy" ? "L'accès à distance demande les comptes NeoHome : ici, la connexion est confiée à un autre logiciel." : null),
    log: { info: (m) => log("info", m), warn: (m) => log("warn", m) },
  });
  remote.on("change", () => bus.emit("event", { type: "remote", data: remote.state() }));
  // ---- Abonnement Confort : seulement lu et affiché ; rien de local n'en dépend ----
  const abonnement = new Abonnement({
    store,
    url: config.ABONNEMENT_URL,
    houseName: () => site().name ?? "",
    version: VERSION,
    log: { warn: (m) => log("warn", m) },
    // Abonnement tout juste payé : l'accès à distance s'allume tout seul, sauf si on l'avait éteint exprès.
    onActif: async () => {
      if (store.setting("remote.access", null) || !remote.state().available) return;
      await remote.enable();
      log("info", "Abonnement Confort actif : accès à distance allumé");
    },
  });
  // Les relais doivent reconnaître la maison : on prévient le service d'abonnement à chaque changement.
  remote.on("change", () => abonnement.signaler());

  // ---- Pilotage ----
  const backends: CommandBackend[] = [];
  if (network) backends.push(network);
  if (zigbee) backends.push(zigbee);
  if (matter) backends.push(matter);
  const virtual = new VirtualService(store, home.repo, ingest);
  backends.push(virtual);
  if (wifi) backends.push(wifi);
  if (mqttAdmin && config.ZWAVE_ADMIN_ENABLED) backends.push(new ZwaveMqttBackend(mqttAdmin));
  const commands = new CommandService(store, backends, {
    enabled: config.COMMANDS_ENABLED || zwaveMode === "simulator",
    getDevice: (id) => home.repo.get(id),
    listDevices: () => home.devices,
    getStatus: (id) => (store.readingsFor(id).find((r) => r.key === "nodeStatus")?.value as string | undefined) ?? null,
  });

  // Zigbee : ce que chaque appareil accepte n'est connu qu'une fois la liste de Zigbee2MQTT reçue.
  zigbee?.on("devices", () => {
    for (const d of home.devices) if (d.integration === "zigbee") void commands.actions(d, true).catch(() => {});
  });
  matter?.on("nodes", () => {
    for (const d of home.devices) if (d.integration === "matter") void commands.actions(d, true).catch(() => {});
  });

  // Lecture à la demande : on interroge l'appareil lui-même.
  const refresh = async (device: Device, force = false) => {
    if (network?.connected && device.integration === "zwave") return network.refresh(device, force);
    if (wifi && device.integration === "wifi") return wifi.refresh(device);
    return { refreshed: [], skipped: "lecture à la demande indisponible" };
  };

  // ---- Chaudière, scènes, scénarios, alertes ----
  const scenes = new SceneRepo(store);
  const push = new PushService(store, undefined, config.PUSH_SUBJECT, undefined, new ApnsService(store, { relayUrl: config.PUSH_RELAY_URL || undefined, version: VERSION, site: () => site().name ?? "", relaisChange: () => abonnement.signaler() }));
  push.keys(); // créées une fois pour toutes au premier démarrage
  const notifier = new Notifier(store, fetch, push);
  const linky = new LinkyService(store);
  // Zigbee2MQTT arrêté plus de 3 min (clé débranchée, plantage) : alerte ; puis « de retour ».
  if (zigbee) {
    let downTimer: ReturnType<typeof setTimeout> | null = null;
    let alerted = false;
    const send = (title: string, message: string, level: "info" | "alert") => {
      const n = { at: Date.now(), title, message, source: "zigbee", level, url: "/#/reglages" };
      void notifier.send(n).then((r) => bus.emit("event", { type: "notification", data: { ...n, ...r } }));
    };
    zigbee.on("bridge", (state) => {
      if (state === "offline") {
        downTimer ??= setTimeout(() => {
          downTimer = null;
          alerted = true;
          send("Zigbee arrêté", "Zigbee2MQTT ne tourne plus depuis 3 min : les sondes Zigbee ne transmettent plus rien et les radiateurs qu'elles pilotent repassent à leur consigne normale. Vérifie la clé Sonoff (câble, rallonge) puis relance Zigbee2MQTT.", "alert");
        }, 3 * 60e3);
      } else {
        if (downTimer) clearTimeout(downTimer);
        downTimer = null;
        if (alerted) send("Zigbee de retour", "Zigbee2MQTT tourne de nouveau : les sondes Zigbee transmettent.", "info");
        alerted = false;
      }
    });
  }
  const tariffs = new TariffService(store);
  const boiler = new BoilerService(store, ingest, () => home.devices, (title, message) => {
    const n = { at: Date.now(), title, message, source: "chaudiere", level: "alert" as const };
    void notifier.send(n).then((r) => bus.emit("event", { type: "notification", data: { ...n, ...r } }));
  });
  const fuel = new FuelService({
    store,
    plugId: () => boiler.plug()?.id,
    heaterIds: () => home.devices.filter((d) => d.kind === "trv" || d.kind === "thermostat").map((d) => d.id),
    notify: ({ title, message, level }) => {
      const n = { at: Date.now(), title, message, source: "fioul", level };
      void notifier.send(n).then((r) => bus.emit("event", { type: "notification", data: { ...n, ...r } }));
    },
  });
  const engine = new AutomationEngine({
    store,
    scenes,
    commands,
    devices: () => home.devices,
    rooms: () => home.repo.rooms(),
    read: (deviceId, key) => store.readingsFor(deviceId).find((r) => r.key === key)?.value,
    // Relecture à l'instant, pour vérifier qu'un volet a vraiment bougé après un ordre.
    refresh: async (deviceId) => {
      const d = home.devices.find((x) => x.id === deviceId);
      if (d) await refresh(d);
    },
    sun: (t) => {
      const { latitude, longitude } = site();
      return latitude === undefined || longitude === undefined ? null : sunTimes(t, latitude, longitude);
    },
    tempo: (day) => tariffs.colors()[day] ?? null,
    houseMode: () => heating.effectiveMode().mode,
    expr: (src) => runExpr(src, exprContext(store)),
    setHouseMode: (mode) => void heating.setMode({ mode }, "Scénario"),
    notify: async (n) => {
      const r = await notifier.send(n);
      bus.emit("event", { type: "notification", data: { ...n, ...r } });
    },
    log,
  });
  // Appui sur un bouton sans fil : déclencheur « bouton » des scénarios.
  zigbee?.on("action", (e) => engine.onButton(e.deviceId, e.action));
  const heating = new HeatingService({
    store,
    devices: () => home.devices,
    rooms: () => home.repo.rooms(),
    apply: (plan, origin) => commands.applyPlan(plan, origin),
    enabled: () => commands.enabled,
    log: (level, msg) => log(level, msg),
    onModeChange: (m) => engine.onModeChange(m),
    notify: async (n) => {
      const r = await notifier.send(n);
      bus.emit("event", { type: "notification", data: { ...n, ...r } });
    },
    held: () => relief.held(),
  });
  // Radiateur de décharge : une vanne reste ouverte tant que la chaudière est sous tension.
  const relief: ReliefGuard = new ReliefGuard({
    store,
    devices: () => home.devices,
    rooms: () => home.repo.rooms(),
    boilerPlug: () => boiler.plug(),
    apply: (plan, origin) => commands.applyPlan(plan, origin),
    planFor: (id) => heating.planFor(id),
    enabled: () => commands.enabled,
    log: (level, msg) => log(level, msg),
    notify: async (n) => {
      const r = await notifier.send(n);
      bus.emit("event", { type: "notification", data: { ...n, ...r } });
    },
  });
  boiler.ignoreDemand = () => relief.forced();
  // Loi du brûleur : la pièce de référence est la pièce à sonde qui a le plus de radiateurs (le séjour).
  boiler.insideRef = () => {
    const heaters = (roomId: string) => home.devices.filter((d) => d.room === roomId && (d.kind === "trv" || d.kind === "thermostat")).length;
    const withProbe = home.repo
      .rooms()
      .map((r) => ({ room: r.name, deviceId: heating.sensorSettings(r.id).referenceSensor?.deviceId, n: heaters(r.id) }))
      .filter((x): x is { room: string; deviceId: string; n: number } => !!x.deviceId && home.devices.some((d) => d.id === x.deviceId))
      .sort((a, b) => b.n - a.n);
    return withProbe[0] ? { deviceId: withProbe[0].deviceId, room: withProbe[0].room } : null;
  };
  const builtin = builtinConnections(new URL("../", import.meta.url));
  const backup = new BackupService({
    store,
    dataDir: dirname(resolve(config.DB_PATH)),
    configFiles: [config.DEVICES_FILE],
    extraDir: config.BACKUP_EXTRA_DIR,
    // Installation par paquet : réglages, réseaux Z-Wave, Zigbee et Matter partent aussi, sans rien régler.
    extraDirs: config.BACKUP_EXTRA_DIR ? [] : packageSources(dirname(resolve(config.DB_PATH))),
    // Le réglage de l'installation d'abord ; sinon les connexions livrées avec NeoHome (connexions.json).
    dropboxAppKey: config.DROPBOX_APP_KEY || builtin.dropboxAppKey,
    googleClientId: config.GOOGLE_DRIVE_CLIENT_ID || builtin.googleClientId,
    googleClientSecret: config.GOOGLE_DRIVE_CLIENT_ID ? config.GOOGLE_DRIVE_CLIENT_SECRET : builtin.googleClientSecret,
    version: VERSION,
    // Envoi automatique hors de la machine : compris dans NeoHome Confort (tout est permis sans service d'abonnement).
    envoiPermis: () => abonnement.etat().droits.sauvegardes,
    onAlert: (title, message) => {
      const n = { at: Date.now(), title, message, source: "sauvegarde", level: "alert" as const, url: "/#/reglages?onglet=sauvegardes" };
      void notifier.send(n).then((r) => bus.emit("event", { type: "notification", data: { ...n, ...r } }));
    },
  });
  const cameras = new CameraService(store, home.repo);
  const auth = new Auth(store, config.AUTH_MODE);
  // La version du paquet installé (avec sa date), pas le « 0.1.0 » du package.json : c'est elle qu'on compare au rayon apt.
  const installed = installedVersion(new URL("../", import.meta.url), VERSION);
  // Mises à jour automatiques (option, éteinte par défaut) : vers 4 h, la même demande que le bouton « Mettre à jour ».
  const readIf = (f: string) => {
    try {
      return readFileSync(f, "utf8");
    } catch {
      return null;
    }
  };
  const autoUpdate = new AutoUpdate({
    getSetting: (k) => store.setting<unknown>(k, undefined),
    setSetting: (k, v) => store.setSetting(k, v),
    now: () => Date.now(),
    tz: houseTz,
    check: () => checkUpdate({ version: installed, sourcesText: readIf(APT_SOURCES) ?? "" }),
    status: () => currentStatus(readIf(STATUS_FILE), readIf(REQUEST_FILE)),
    canApply: () => existsSync(ENABLED_LINK),
    request: (to) => writeFileSync(REQUEST_FILE, JSON.stringify({ at: Date.now(), from: installed, to })),
    notify: (m) => {
      const n = { at: Date.now(), source: "systeme", url: "/#/reglages?onglet=systeme", ...m };
      void notifier.send(n).then((r) => bus.emit("event", { type: "notification", data: { ...n, ...r } }));
    },
    audit: (what, detail) => auth.audit(what, detail, "info"),
  });
  const mailer = new Mailer(store, { SMTP_URL: config.SMTP_URL, MAIL_FROM: config.MAIL_FROM });

  // ---- Borne de recharge (OCPP) et batteries Zendure ----
  // Un appareil vu pour la première fois est ajouté au registre (dans le garage s'il existe),
  // sauf s'il y a déjà été, même retiré : on ne le remet pas contre l'avis de l'utilisateur.
  const ensureDevice = (d: { id: string; name: string; kind: Device["kind"]; integration: Device["integration"]; externalId: string; model?: string }, where = /garage|ext[ée]rieur|dehors|parking|cour|abri|carport/i) => {
    const existing = home.repo.get(d.id);
    if (existing) {
      // Ajoutée à la connexion, avant que la borne ne donne sa marque et son modèle.
      if (d.model && !existing.model && existing.integration === d.integration) home.repo.update(d.id, { model: d.model });
      return;
    }
    if (store.db.prepare("SELECT 1 FROM devices WHERE id = ?").get(d.id)) return;
    const rooms = home.repo.rooms();
    const room = rooms.find((r) => where.test(r.name)) ?? rooms[0];
    if (!room) return;
    try {
      home.repo.add({ ...d, room: room.id });
      log("info", `${d.name} ajoutée aux appareils (pièce « ${room.name} »)`);
    } catch (err) {
      log("warn", `${d.name} : ajout au registre impossible (${(err as Error).message})`);
    }
  };
  const record = (deviceId: string, key: string, value: unknown, time: number) => ingest.recordReading(deviceId, key, value, time, "ocpp");
  const ocpp = new OcppServer({
    store,
    record,
    token: config.OCPP_TOKEN || undefined,
    idTags: (config.OCPP_ID_TAGS ?? "").split(",").map((t) => t.trim()).filter(Boolean),
    onNewCharger: (c) => ensureDevice({ id: c.deviceId, name: "Borne de recharge", kind: "ev-charger", integration: "ocpp", externalId: c.id, model: c.info ? `${c.info.vendor} ${c.info.model}` : undefined }),
    log,
  });
  ocpp.on("change", (v) => bus.emit("event", { type: "ev", data: v }));
  const zendureSim = config.ENERGY_SIMULATOR ? await startZendureSimulator() : null;
  const zendureHosts = [...(config.ZENDURE_HOSTS ?? "").split(","), ...(zendureSim ? [zendureSim.host] : [])].map((h) => h.trim()).filter(Boolean);
  const zendure = new ZendureService({
    hosts: zendureHosts,
    record: (deviceId, key, value, time) => ingest.recordReading(deviceId, key, value, time, "zendure"),
    onNewBattery: (b) => ensureDevice({ id: b.deviceId, name: "Batterie solaire", kind: "home-battery", integration: "zendure", externalId: b.host, model: b.product ?? undefined }),
    log,
  });

  // ---- Chaudière Viessmann (port Optolink, lecture seule) ----
  const viessmann = new ViessmannService({
    setting: (key, fallback) => store.setting(key, fallback),
    setSetting: (key, value) => store.setSetting(key, value),
    record: (deviceId, key, value, time) => ingest.recordReading(deviceId, key, value, time, "viessmann"),
    onFirstContact: (c) => ensureDevice({ id: c.deviceId, name: "Chaudière", kind: "boiler", integration: "viessmann", externalId: c.address, model: `Viessmann ${c.model}` }, /chauff|chaudi|sous-sol|cave|buanderie|cellier|garage|technique/i),
    log,
  });

  // ---- Santé de l'installation ----
  const sha = gitSha();
  const dataDir = dirname(resolve(config.DB_PATH));
  const backupDirs = backupDirsFor(config.DB_PATH, config.BACKUP_DIR);
  // Pannes de liaison (Z-Wave muet, ordres du chauffage en échec, sondes muettes) : alerte si ça dure.
  const watch = new LinkWatch({
    startedAt,
    devices: () => home.devices,
    lastSeen: (id) => store.readingsFor(id).reduce<number | null>((m, r) => (m === null || r.time > m ? r.time : m), null),
    battery: (id) => {
      const v = store.readingsFor(id).find((r) => r.key === "battery")?.value;
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    },
    memory: { get: () => store.setting<string[]>("health.batteryAlerted", []), set: (ids) => store.setSetting("health.batteryAlerted", ids) },
    ...(zigbee ? { zigbeeNetworks: () => zigbee!.state().networks ?? [] } : {}),
    roomName: (id) => home.repo.rooms().find((r) => r.id === id)?.name ?? id,
    rooms: () =>
      heating.overview().rooms.map((r) => ({
        room: r.room,
        name: r.name,
        lastError: r.lastError,
        sensorName: r.calibration.sensor?.name ?? null,
        sensorFallback: r.calibration.fallback ?? null,
      })),
    notify: (n) => {
      const msg = { at: Date.now(), ...n };
      void notifier.send(msg).then((r) => bus.emit("event", { type: "notification", data: { ...msg, ...r } }));
    },
  });
  watch.start();
  const health = () =>
    healthReport({
      watch: () => watch.items(),
      store,
      devices: () => home.devices,
      rooms: () => home.repo.rooms(),
      version: VERSION,
      sha,
      startedAt,
      zwaveMode,
      zwaveConnected: () => (zwaveMode === "none" ? null : (listener?.connected ?? network?.connected ?? null)),
      weatherEnabled: config.WEATHER_ENABLED,
      hasPosition: () => site().latitude !== undefined && site().longitude !== undefined,
      lastBackup: () => findLastBackup(dataDir, backupDirs),
      disk: () => diskInfo(dataDir),
      dbBytes: () => {
        try {
          // La base et son journal (mode WAL).
          return statSync(store.db.name).size + (existsSync(`${store.db.name}-wal`) ? statSync(`${store.db.name}-wal`).size : 0);
        } catch {
          return null;
        }
      },
      pushCount: () => push.count(),
      webhookSet: () => Boolean(notifier.settings().webhookUrl),
      fuel: () => fuel.report(),
    });

  const app = buildServer({
    registry: home,
    store,
    ingest,
    mqttConnected: () => listener?.connected ?? network?.connected ?? false,
    writeEnabled: config.MQTT_WRITE_ENABLED,
    logLevel: config.LOG_LEVEL,
    dashboardHtml: existsSync(config.PUBLIC_INDEX) ? readFileSync(config.PUBLIC_INDEX, "utf8") : undefined,
    newUi: existsSync(resolve(config.WEB_DIR, "index.html")),
    repo: home.repo,
    commands,
    zwaveAdmin: admin,
    integrations: { zwaveMode: zwaveMode === "mqtt" ? "zwave-js-ui" : "zwave-js", weatherEnabled: config.WEATHER_ENABLED, zwaveAdminEnabled: Boolean(admin?.enabled), zigbee: zigbee ?? null, matter: matter ?? null, wifi: wifi ?? null },
    extend: (a) => {
      registerHeatingApi(a, heating, { store, engine, notifier, devices: () => home.devices }, relief);
      registerVirtualApi(a, virtual);
      registerBackupApi(a, backup);
      registerCameraApi(a, cameras);
      registerFuelApi(a, fuel);
      registerEvApi(a, { store, ocpp, zendure, tariffs, ocppPort: config.OCPP_PORT ?? config.HTTP_PORT, tokenRequired: Boolean(config.OCPP_TOKEN) });
      registerViessmannApi(a, { viessmann });
      const catalog = loadCatalog(undefined, (msg) => log("warn", msg));
      registerAddApi(a, { add: new AddService({ zwave: network, zigbee, matter, wifi, catalog, devices: () => home.devices }), catalog, zwave: network, wifi });
      registerApi(a, {
        store,
        house3dFile: config.HOUSE3D_FILE ?? join(dirname(config.DEVICES_FILE), "house3d.json"),
        home,
        ingest,
        commands,
        scenes,
        engine,
        notifier,
        boiler,
        linky,
        tariffs,
        llm: new LlmAssistant(store),
        intents,
        auth,
        mailer,
        publicUrl: config.PUBLIC_URL,
        remoteAddress: () => { const r = remote.state(); return r.connected ? r.appAddress : null; },
        heating,
        bus,
        network,
        admin,
        zigbee,
        matter,
        wifi,
        tuya,
        homekit,
        streams,
        remote,
        abonnement,
        refresh,
        site,
        push,
        photos: new PhotoService(store, join(dataDir, "photos")),
        health,
        autoUpdate,
        info: { version: installed, zwaveMode, startedAt, webDir: resolve(config.WEB_DIR) },
      });
    },
  });

  // Chaque nouvelle valeur : scénarios, et chaudière quand la prise bouge.
  let boilerTimer: NodeJS.Timeout | null = null;
  const plugId = () => boiler.plug()?.id;
  ingest.on("reading", (r) => {
    engine.onReading(r.deviceId, r.key, r.value);
    if (r.deviceId === plugId() && (r.key === "powerW" || r.key === "on") && !boilerTimer) {
      boilerTimer = setTimeout(() => {
        boilerTimer = null;
        boiler.publish();
      }, 2_000);
    }
  });

  const purge = () => {
    const removed = store.purgeRaw(config.EVENT_RETENTION_DAYS * DAY_MS);
    if (removed) app.log.info(`Journal brut : ${removed} messages purgés`);
  };
  purge();
  if (intents) {
    // Le serveur Gemma peut démarrer après NeoHome : on réessaie quelques fois.
    const warm = async (left: number): Promise<void> => {
      if (await intents.warmup()) return void app.log.info("Assistant : compréhension locale (EmbeddingGemma) prête");
      if (left > 0) return void setTimeout(() => void warm(left - 1), 30_000);
      app.log.warn(`Assistant : serveur d'embeddings injoignable (${config.EMBED_URL}), règles seules`);
    };
    void warm(10);
  }
  const timers = [setInterval(purge, 6 * 60 * 60 * 1000), setInterval(() => boiler.publish(), 60_000), setInterval(() => fuel.check(), 30 * 60_000)];
  timers.push(setTimeout(() => fuel.check(), 90_000) as unknown as NodeJS.Timeout);
  // Comptes : sessions échues, liens périmés, invités dont la période est passée.
  auth.sweep();
  timers.push(setInterval(() => auth.sweep(), 15 * 60_000));
  // Mises à jour automatiques : un coup d'œil toutes les 10 minutes (il ne se passe quelque chose que vers 4 h),
  // et, une minute après le démarrage, le compte rendu d'une mise à jour faite pendant la nuit.
  const autoTick = () => void autoUpdate.tick().catch((err) => log("warn", `Mise à jour automatique : ${(err as Error).message}`));
  timers.push(setInterval(autoTick, 10 * 60_000), setTimeout(autoTick, 60_000) as unknown as NodeJS.Timeout);

  // Prises Z-Wave incluses depuis NeoHome : certaines (Fibaro Wall Plug) n'envoient pas leur
  // puissance d'elles-mêmes. On relit leur compteur (Meter, CC 50 : watts et kWh) toutes les 20 s.
  if (mqttAdmin && config.ZWAVE_ADMIN_ENABLED) {
    timers.push(
      setInterval(() => {
        for (const d of home.devices) {
          if (d.integration !== "zwave" || !["plug", "switch", "light"].includes(d.kind)) continue;
          const node = Number(d.externalId);
          if (!Number.isInteger(node) || node < 2) continue;
          void mqttAdmin.refreshCC(node, 50).catch(() => {});
        }
      }, 20_000),
    );
  }
  boiler.publish();
  engine.start();
  heating.start();
  relief.start();
  virtual.start();
  backup.start();
  if (restored) app.log.warn("Sauvegarde restaurée au démarrage (l'ancienne base est dans data/backups/avant-restauration-…)");
  // Linky : relève du matin (la veille, vers 8 h), vérifiée toutes les 10 minutes.
  timers.push(
    setInterval(() => {
      void linky.tick().catch((e: Error) => app.log.warn(`Linky : ${e.message}`));
      void tariffs.refreshColors().catch(() => 0);
    }, 10 * 60_000),
  );
  void linky.tick().catch(() => {});

  // Une tête Fibaro qui n'envoie plus sa température d'elle-même est relue toutes les 10 min.
  // Sans cela la pièce garde une valeur vieille de plusieurs heures, et le rallumage de la chaudière en hors-gel
  // (« une pièce refroidit ») la voit trop tard.
  if (network) {
    const direct = network;
    const asked = new Map<string, number>();
    const temperatureAt = (d: Device) => store.readingsFor(d.id).find((r) => r.key === "temperature")?.time;
    timers.push(
      setInterval(() => {
        if (!direct.connected) return;
        for (const d of muteHeads(home.devices, temperatureAt, asked)) void direct.refresh(d, true, ["temperature"]).catch(() => {});
      }, 120_000),
    );
  }

  if (config.WEATHER_ENABLED) {
    let normalsTriedAt = 0;
    const runWeather = async () => {
      const { latitude, longitude, elevation } = site();
      if (latitude === undefined || longitude === undefined) return;
      try {
        const f = await fetchForecast({ latitude, longitude, elevation });
        store.setExtra("forecast", f, f.fetchedAt);
        store.setExtra("outside", { temperature: f.current.temp, humidity: f.current.humidity, apparent: f.current.apparent, code: f.current.code, isDay: f.current.isDay, wind: f.current.wind, source: f.model }, f.current.t);
        ingest.recordReading("outside", "temperature", f.current.temp, f.current.t, "open-meteo");
        app.log.info(`Météo : ${f.current.temp} °C (${f.model})`);
      } catch (err) {
        app.log.warn(`Météo : ${(err as Error).message}`);
      }
      // Normales de saison (3 hivers passés), une fois par semaine : projection du fioul au-delà des prévisions.
      const normals = store.extra<unknown>("climateNormals");
      if ((!normals || Date.now() - normals.time > 7 * DAY_MS) && Date.now() - normalsTriedAt > 6 * 3600e3) {
        normalsTriedAt = Date.now();
        try {
          const days = await fetchPastDays({ latitude, longitude, elevation });
          if (days.length > 300) store.setExtra("climateNormals", buildNormals(days), Date.now());
        } catch (err) {
          app.log.warn(`Normales de saison : ${(err as Error).message}`);
        }
      }
    };
    void runWeather();
    timers.push(setInterval(runWeather, config.WEATHER_MINUTES * 60 * 1000));
  }

  if (commands.enabled) {
    const prefetch = () => void commands.prefetch().then(() => app.log.info("Pilotage actif : actions des appareils chargées"));
    // Tout de suite pour ce qui ne dépend pas de la clé Z-Wave (Wi-Fi, Zigbee…) : une clé absente ou
    // lente à démarrer ne doit pas priver les autres appareils de leurs commandes. Puis à nouveau quand elle est prête.
    prefetch();
    if (network) network.client.on("ready", prefetch);
    home.repo.on("changed", () => void commands.prefetch());
  }

  // Borne : sur /ocpp/… du serveur principal, et sur un port à elle si OCPP_PORT est réglé.
  ocpp.attach(app.server);
  let ocppServer: HttpServer | null = null;
  if (config.OCPP_PORT && config.OCPP_PORT !== config.HTTP_PORT) {
    ocppServer = createHttpServer((_req, res) => {
      res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8", Upgrade: "websocket" });
      res.end("NeoHome OCPP 1.6J : la borne doit se connecter en WebSocket sur /ocpp/<identifiant>\n");
    });
    ocpp.attach(ocppServer, { exclusive: true });
    await new Promise<void>((resolve, reject) => {
      ocppServer!.once("error", reject);
      ocppServer!.listen(config.OCPP_PORT, config.OCPP_HOST, () => resolve());
    });
    app.log.info(`OCPP : la borne peut se connecter sur ws://<IP>:${config.OCPP_PORT}/ocpp/<identifiant>`);
  }
  zendure.start();
  viessmann.start();
  // Shelly sur pile (H&T) : notifications par WebSocket sortant vers ws://<NeoHome>/wifi/shelly.
  if (wifi) {
    attachShellyWs(app.server, wifi, log);
    wifi.start();
    tuya?.start();
  }

  await app.listen({ host: config.HTTP_HOST, port: config.HTTP_PORT });
  // http://neohome.local:8080, quel que soit le nom de la machine (pas dans un conteneur : le multicast n'en sort pas)
  const localName = nameToAnnounce(config.LOCAL_NAME, machineName());
  const stopLocalName = localName
    ? await announceLocalName({ name: localName, port: config.HTTP_PORT, log: { info: (m) => app.log.info(m), warn: (m) => app.log.warn(m) } }).catch((e: unknown) => {
        app.log.warn(`Annonce de ${localName}.local impossible : ${String(e)}`);
        return null;
      })
    : null;
  remote.start();
  abonnement.start();
  app.log.info(`NeoHome ${VERSION} démarré — ${home.devices.length} appareils, Z-Wave : ${zwaveMode}${zigbee ? ", Zigbee : Zigbee2MQTT" : ""}${wifi ? `, Wi-Fi local${config.WIFI_MDNS ? " (mDNS)" : ""}` : ""}`);

  // Démo : une borne simulée se branche sur NeoHome, avec une voiture déjà garée.
  let chargeSim: ChargePointSimulator | null = null;
  if (config.ENERGY_SIMULATOR) {
    const port = config.OCPP_PORT ?? config.HTTP_PORT;
    const token = config.OCPP_TOKEN ? `${encodeURIComponent(config.OCPP_TOKEN)}/` : "";
    chargeSim = new ChargePointSimulator({ url: `ws://127.0.0.1:${port}/ocpp/${token}borne`, tickMs: 15_000 });
    void chargeSim
      .run()
      .then(() => chargeSim!.plugIn())
      .catch((e: Error) => app.log.warn(`Borne simulée : ${e.message}`));
  }

  const shutdown = async (signal: string) => {
    app.log.info(`${signal} reçu, arrêt…`);
    for (const t of timers) clearInterval(t);
    await stopLocalName?.().catch(() => {});
    engine.stop();
    heating.stop();
    relief.stop();
    virtual.stop();
    backup.stop();
    network?.close();
    mqttAdmin?.close();
    watch.stop();
    void zigbee?.close();
    matter?.close();
    chargeSim?.close();
    zendure.stop();
    viessmann.stop();
    ocpp.close();
    wifi?.stop();
    tuya?.stop();
    streams?.stop();
    remote.stop();
    abonnement.stop();
    await Promise.allSettled([app.close(), listener?.close(), simulator?.close(), zendureSim?.close(), ocppServer ? new Promise((r) => ocppServer!.close(r)) : null]);
    store.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Démarrage impossible :", err);
  process.exit(1);
});
