import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { APT_SOURCES, STATUS_FILE, ENABLED_LINK, REQUEST_FILE, NOTES_PAGES, checkUpdate, currentStatus, fetchNotes, notesBetween, type ReleaseNote } from "../update.js";
import { AUTO_UPDATE_HOUR, type AutoUpdate } from "../updateAuto.js";
import { roomLabels } from "../registry/roomLabels.js";
import { extname, join, normalize } from "node:path";
import type { EventEmitter } from "node:events";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Auth, Principal } from "../auth.js";
import type { HeatingService } from "../heating/schedule.js";
import type { Mailer } from "../mail.js";
import { registerAccountsApi, startSession, type Appearance, type SavedHouse } from "./accountsApi.js";
import type { LlmAssistant } from "../assistant/llm.js";
import type { IntentMatcher } from "../assistant/intents.js";
import { respond, type Card } from "../assistant/assistant.js";
import { AutomationInput, type AutomationEngine } from "../automation/engine.js";
import type { Notifier } from "../automation/notify.js";
import { applyScene, type SceneRepo } from "../automation/scenes.js";
import { followsHouseMode } from "../heating/schedule.js";
import { CommandError, type CommandService } from "../commands/service.js";
import { DeviceKind, type Device } from "../devices.js";
import { KNOWN, knownReading } from "../entities/view.js";
import type { BoilerService } from "../energy/service.js";
import type { LinkyService } from "../energy/linky.js";
import { defaultSettings, type TariffService } from "../energy/tariffs.js";
import type { Home } from "../home.js";
import type { HealthReport } from "../health/report.js";
import type { Ingest } from "../ingest.js";
import { glanceOf } from "./glance.js";
import { profileFor } from "../profiles.js";
import type { PushService } from "../push/push.js";
import { registerPushRoutes } from "../push/routes.js";
import type { PhotoService } from "../photos/photos.js";
import { registerPhotoRoutes } from "../photos/routes.js";
import { RegistryError } from "../registry/repo.js";
import type { Store } from "../store/db.js";
import type { Forecast } from "../weather/openmeteo.js";
import { AdminError, type NetworkAdmin } from "../zwave/admin.js";
import type { ZwaveNetwork } from "../zwave/zjs/network.js";
import type { ZigbeeNetworks } from "../zigbee/networks.js";
import { uiEntry } from "./ui.js";
import type { MatterBridge } from "../matter/bridge.js";
import type { CameraStreams } from "../cameraStream.js";
import type { RemoteTunnel } from "../remote/tunnel.js";
import type { Abonnement, AdresseStatut } from "../abonnement.js";
import type { WifiManager } from "../wifi/manager.js";
import type { HomeKitHub } from "../homekit/hub.js";
import type { TuyaHub } from "../wifi/tuyaHub.js";
import { wizLabel } from "../wifi/wiz.js";
import { toRow } from "../zwave/zjs/network.js";
import { deviceView, downsample, dailyStats, RANGES } from "./server.js";
import { advancedText, advancedView } from "./advanced.js";

export interface SiteSettings {
  name: string;
  latitude?: number;
  longitude?: number;
  elevation?: number;
  address?: string;
  /** Adresse publique de NeoHome (liens d'invitation et de tablette). */
  publicUrl?: string;
  /** Comment la maison est chauffée (demandé au premier démarrage) : décide ce que l'accueil propose de suivre. */
  heating?: HeatingSource;
}

/** Les chauffages qu'on sait nommer ; « autre » couvre le reste (réseau de chaleur, plusieurs…). */
export const HEATING_SOURCES = ["fioul", "gaz", "pac", "electrique", "bois", "autre"] as const;
export type HeatingSource = (typeof HEATING_SOURCES)[number];
const Heating = z.enum(HEATING_SOURCES);

export interface AppContext {
  store: Store;
  /** Plan 3D de cette maison (fichier facultatif, absent d'une installation neuve). */
  house3dFile?: string;
  home: Home;
  ingest: Ingest;
  commands: CommandService;
  scenes: SceneRepo;
  engine: AutomationEngine;
  notifier: Notifier;
  boiler: BoilerService;
  linky?: LinkyService;
  tariffs?: TariffService;
  llm?: LlmAssistant;
  /** Compréhension locale (EmbeddingGemma), entre les règles et l'IA en ligne. */
  intents?: IntentMatcher;
  auth: Auth;
  /** Envoi des invitations par e-mail. */
  mailer?: Mailer;
  /** PUBLIC_URL de l'environnement. */
  publicUrl?: string;
  /** Planning de chauffage (vue des invités). */
  heating?: HeatingService;
  bus: EventEmitter;
  /** Réseau Z-Wave direct (après la bascule ou en simulation). */
  network?: ZwaveNetwork;
  admin?: NetworkAdmin;
  /** Pont Zigbee2MQTT (absent tant que ZIGBEE_MQTT_URL n'est pas réglé). */
  zigbee?: ZigbeeNetworks;
  /** Serveur Matter (absent tant que MATTER_URL n'est pas réglé). */
  matter?: MatterBridge;
  /** Wi-Fi local : Shelly, ESPHome, WiZ (absent si WIFI_ENABLED=false). */
  wifi?: WifiManager;
  /** Image en direct des caméras à flux local. */
  streams?: CameraStreams;
  /** Accès à distance par le relais. */
  remote?: RemoteTunnel;
  remoteAddress?: () => string | null;
  /** Abonnement NeoHome Confort (services de Neovation ; rien de local n'en dépend). */
  abonnement?: Abonnement;
  /** Compte Smart Life relié, pour les appareils Tuya (absent si WIFI_TUYA=false). */
  tuya?: TuyaHub;
  homekit?: HomeKitHub;
  /** Lecture à la demande (l'appareil est interrogé directement). */
  refresh: (device: Device, force?: boolean) => Promise<{ refreshed: string[]; skipped?: string }>;
  site: () => SiteSettings;
  /** Alertes sur téléphone (Web Push). */
  push?: PushService;
  /** Photos du diaporama de la box. */
  photos?: PhotoService;
  /** Rapport de santé de l'installation. */
  health?: () => HealthReport;
  /** Mises à jour automatiques la nuit (option). */
  autoUpdate?: AutoUpdate;
  info: { version: string; zwaveMode: string; startedAt: number; webDir?: string };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".apk": "application/vnd.android.package-archive",
};

function fail(reply: FastifyReply, err: unknown) {
  const e = err as Error & { status?: number };
  if (err instanceof z.ZodError) return reply.code(400).send({ error: "Données invalides", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) });
  if (err instanceof CommandError || err instanceof RegistryError || err instanceof AdminError) return reply.code((err as { status: number }).status).send({ error: e.message });
  if (typeof e.status === "number") return reply.code(e.status).send({ error: e.message });
  return reply.code(502).send({ error: e.message });
}

const isHeating = (d: Device) => d.kind === "trv" || d.kind === "thermostat";

export function registerApi(app: FastifyInstance, ctx: AppContext) {
  const { store, home } = ctx;
  const devices = () => home.devices;
  const device = (id: string) => home.repo.get(id);
  const read = (deviceId: string, key: string) => store.readingsFor(deviceId).find((r) => r.key === key);

  /* ---------- Comptes, connexion et contrôle d'accès ---------- */
  const setupDone = () => store.setting<boolean>("setup.done", false);
  registerAccountsApi(app, { auth: ctx.auth, mailer: ctx.mailer, site: ctx.site, publicUrl: ctx.publicUrl, remoteAddress: ctx.remoteAddress, setupDone, motDePasse: ctx.abonnement ? (o) => ctx.abonnement!.motDePasse(o) : undefined, houses: { get: (id) => store.setting<SavedHouse[]>(`houses.${id}`, []), set: (id, list) => store.setSetting(`houses.${id}`, list) }, appearance: { get: (id) => store.setting<Appearance>(`appearance.${id}`, { palette: null, accent: null }), set: (id, value) => store.setSetting(`appearance.${id}`, value) } });

  /* ---------- Premier démarrage ---------- */
  app.get<{ Querystring: { q?: string } }>("/api/setup/geocode", async (req, reply) => {
    const q = (req.query.q ?? "").trim();
    if (q.length < 2) return [];
    try {
      const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=fr&format=json`, { signal: AbortSignal.timeout(8000) });
      const j = (await res.json()) as { results?: Array<{ name: string; admin1?: string; country?: string; postcodes?: string[]; latitude: number; longitude: number; elevation?: number }> };
      return (j.results ?? []).map((r) => ({ label: [r.name, r.postcodes?.[0], r.admin1, r.country].filter(Boolean).join(", "), latitude: r.latitude, longitude: r.longitude, elevation: r.elevation }));
    } catch {
      return reply.code(502).send({ error: "Recherche indisponible : saisis la position à la main" });
    }
  });

  app.post("/api/setup", async (req, reply) => {
    if (setupDone() && req.user?.scope !== "admin") return reply.code(403).send({ error: "Installation déjà faite" });
    try {
      const b = z
        .object({
          name: z.string().trim().min(1).max(60),
          latitude: z.number().min(-90).max(90).optional(),
          longitude: z.number().min(-180).max(180).optional(),
          elevation: z.number().optional(),
          address: z.string().max(200).optional(),
          /** Premier compte administrateur (mode builtin, aucun compte encore). */
          admin: z.object({ name: z.string(), email: z.string(), password: z.string().max(200) }).optional(),
          rooms: z.array(z.object({ name: z.string().trim().min(1).max(60), floor: z.string().max(40).nullable().optional() })).max(40).optional(),
          /** Case « Recevoir l'aide au démarrage et les nouveautés », décochée par défaut. */
          inscription: z.boolean().optional(),
          /** Langue inconnue de cette version (appli plus récente que la maison) : on fait comme si rien n'était dit. */
          langue: z.enum(["fr", "en", "de", "es"]).optional().catch(undefined),
          /** Le chauffage de la maison (facultatif : « plus tard »). */
          chauffage: Heating.optional(),
        })
        .parse(req.body);
      const needsAdmin = ctx.auth.needsAdmin();
      if (needsAdmin && !b.admin) return reply.code(400).send({ error: "Crée ton compte administrateur (nom, e-mail, mot de passe de 10 caractères minimum)" });
      const admin = needsAdmin && b.admin ? ctx.auth.createUser({ name: b.admin.name, email: b.admin.email, role: "admin" }, { status: "active", password: b.admin.password }) : null;
      if (admin) {
        ctx.auth.forgetLegacyPassword();
        ctx.auth.audit("Compte administrateur créé", `${admin.name} (${admin.email}) administre maintenant NeoHome`, "ok");
      }
      store.setSetting("site", { ...ctx.site(), name: b.name, latitude: b.latitude, longitude: b.longitude, elevation: b.elevation, address: b.address, ...(b.chauffage ? { heating: b.chauffage } : {}) });
      const existing = new Set(home.repo.rooms().map((r) => r.name.toLowerCase()));
      for (const r of b.rooms ?? []) if (!existing.has(r.name.toLowerCase())) home.repo.addRoom(r.name, r.floor ?? null);
      store.setSetting("setup.done", true);
      if (admin) startSession(req, reply, ctx.auth, admin.id);
      // Inscription confirmée par e-mail, sans retenir l'installation : sans Internet, NeoHome démarre pareil.
      if (b.inscription && admin?.email && ctx.abonnement) {
        const email = admin.email;
        void ctx.abonnement
          .inscrire(email, b.langue ?? "fr")
          .then((r) => ctx.auth.audit("Inscription à l'aide au démarrage", r.statut === "deja" ? `${email} était déjà inscrit` : `E-mail de confirmation envoyé à ${email}`, "ok"))
          .catch((e: Error) => app.log.warn(`Inscription à l'aide au démarrage impossible : ${e.message}`));
      }
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Vue d'ensemble ---------- */
  /** Les appareils d'une pièce, dans l'ordre de leurs cartes quand on les a rangées (sinon l'ordre d'arrivée). */
  const inRoom = (roomId: string) => {
    const list = devices().filter((d) => d.room === roomId);
    return list.some((d) => d.sort !== undefined) ? [...list].sort((a, b) => (a.sort ?? 1e9) - (b.sort ?? 1e9)) : list;
  };

  function roomSummary(roomId: string) {
    const ds = inRoom(roomId);
    const heat = ds.filter(isHeating);
    const now = Date.now();
    const vals = (key: string) =>
      heat
        .map((d) => read(d.id, key))
        .filter((r): r is NonNullable<typeof r> => typeof r?.value === "number")
        .map((r) => ({ v: r.value as number, t: r.time }));
    const sensors = ds.filter((d) => d.kind === "sensor" || d.kind === "motion");
    // Une sonde de pièce choisie pour le chauffage fait foi (les têtes mesurent près du radiateur).
    const ref = ctx.heating?.referenceReading(roomId);
    const temps =
      ref && now - ref.at < 3 * 3600e3
        ? [{ v: ref.value, t: ref.at }]
        : [...vals("temperature"), ...sensors.map((d) => read(d.id, "temperature")).filter((r) => typeof r?.value === "number").map((r) => ({ v: r!.value as number, t: r!.time }))];
    // Têtes corrigées par la sonde : la consigne à montrer est celle voulue, pas celle envoyée.
    const wanted = ctx.heating?.wantedSetpoint(roomId) ?? null;
    const sps = wanted !== null ? [{ v: wanted, t: now }] : vals("setpoint");
    const pos = vals("valvePosition");
    const hum = ds.map((d) => read(d.id, "humidity")).find((r) => typeof r?.value === "number");
    const avg = (xs: Array<{ v: number }>) => (xs.length ? Math.round((xs.reduce((a, x) => a + x.v, 0) / xs.length) * 10) / 10 : null);
    const dead = ds.filter((d) => /dead/i.test(String(read(d.id, "nodeStatus")?.value ?? "")));
    const lowBatt = ds.filter((d) => {
      const b = read(d.id, "battery")?.value;
      return typeof b === "number" && b < 25;
    });
    const temperature = avg(temps);
    const setpoint = avg(sps);
    // Pièce sans température (local technique, couloir…) : l'état de ses appareils, en bref (TV, iPhone).
    const brief = ds
      .filter((d) => d.kind !== "controller")
      .slice(0, 6)
      .map((d) => {
        const on = read(d.id, "on")?.value;
        const w = read(d.id, "powerW")?.value;
        const state = dead.includes(d)
          ? "ne répond pas"
          : typeof on === "boolean"
            ? `${on ? "allumée" : "coupée"}${typeof w === "number" ? `, ${Math.round(w)} W` : ""}`
            : d.kind === "repeater"
              ? "relaie le réseau"
              : "en ligne";
        return { name: d.name, state, alert: dead.includes(d) };
      });
    // Ce qui est allumé dans la pièce (prises, lumières) : affiché sur la tuile de l'accueil.
    // Un appareil critique (la prise de la chaudière) est allumé en permanence : il n'y figure pas.
    const active = ds.filter((d) => !d.critical && !isHeating(d) && d.kind !== "controller" && read(d.id, "on")?.value === true && !dead.includes(d)).map((d) => d.name);
    // Chaque appareil en un coup d'œil (icône vivante sur la carte de la pièce), et la présence s'il y a un détecteur.
    const glance = ds.flatMap((d) => {
      const r = Object.fromEntries(store.readingsFor(d.id).map((x) => [x.key, x.value]));
      const g = glanceOf(d, r, { offline: dead.includes(d), canPower: ctx.commands.enabled && Boolean(ctx.commands.cachedActions(d.id)?.power) });
      return g ? [g] : [];
    });
    const seen = glance.filter((g) => g.icon === "presence" && !g.offline);
    return {
      glance,
      presence: seen.length ? seen.some((g) => g.on === true) : null,
      temperature,
      temperatureAt: temps.length ? Math.max(...temps.map((x) => x.t)) : null,
      setpoint,
      humidity: typeof hum?.value === "number" ? hum.value : null,
      heating: pos.some((p) => p.v > 5) || (temperature !== null && setpoint !== null && temperature < setpoint - 0.3),
      valve: pos.length ? Math.max(...pos.map((p) => p.v)) : null,
      devices: ds.length,
      heaters: heat.length,
      issues: [...dead.map((d) => ({ device: d.id, name: d.name, kind: "dead" })), ...lowBatt.map((d) => ({ device: d.id, name: d.name, kind: "battery" }))],
      brief,
      active,
      stale: temps.length > 0 && now - Math.max(...temps.map((x) => x.t)) > 3 * 3600e3,
    };
  }

  /** Vue d'un invité : ses pièces seulement, température et consigne, rien d'autre. */
  function guestHome(u: Principal) {
    const outside = store.extras().outside;
    const o = outside?.value as { temperature?: number; code?: number; isDay?: boolean } | undefined;
    const temps = ctx.heating?.temps();
    const clamp = (v: number) => Math.min(u.bounds.max, Math.max(u.bounds.min, v));
    const rooms = home.repo
      .rooms()
      .filter((r) => u.rooms.includes(r.id))
      .map((r) => {
        const s = roomSummary(r.id);
        const v = ctx.heating?.view(r.id);
        return {
          id: r.id,
          name: r.name,
          icon: r.icon ?? null,
          temperature: s.temperature,
          temperatureAt: s.temperatureAt,
          humidity: s.humidity,
          heating: s.heating,
          setpoint: v?.target?.setpoint ?? s.setpoint,
          preset: v?.target?.preset ?? null,
          override: v?.override ? { until: v.override.until, setpoint: v.override.setpoint ?? null, preset: v.override.preset ?? null } : null,
        };
      });
    return {
      guest: true as const,
      site: { name: ctx.site().name },
      now: Date.now(),
      outside: o ? { temperature: o.temperature ?? null, code: o.code ?? null, isDay: o.isDay ?? true } : null,
      rooms,
      bounds: u.bounds,
      presets: temps ? { comfort: clamp(temps.comfort), eco: clamp(temps.eco) } : null,
      validFrom: u.validFrom,
      validTo: u.validTo,
      control: ctx.commands.enabled,
    };
  }

  app.get("/api/home", async (req) => {
    if (req.user?.scope === "guest") return guestHome(req.user);
    const f = store.extras().forecast?.value as Forecast | undefined;
    const outside = store.extras().outside;
    const rooms = home.repo.rooms().map((r) => ({ ...r, ...roomSummary(r.id) }));
    // Tant que personne n'a rangé les pièces à la main : les pièces chauffées d'abord, les locaux techniques ensuite.
    if (!store.setting<boolean>("layout.custom", false)) rooms.sort((a, b) => Number(b.temperature !== null) - Number(a.temperature !== null) || a.sort - b.sort);
    const b = ctx.boiler.report();
    // « Dedans » : les pièces chauffées par NeoHome ; sans radiateur piloté (plancher chauffant, chaudière
    // seule), les pièces dont le thermomètre répond encore, plutôt qu'un tiret.
    const heated = rooms.filter((r) => r.temperature !== null && r.heaters > 0);
    const indoor = heated.length ? heated : rooms.filter((r) => r.temperature !== null && !r.stale);
    const notes = ctx.notifier.list();
    return {
      site: ctx.site(),
      now: Date.now(),
      // Les niveaux dans l'ordre choisi ; les pièces arrivent déjà rangées.
      floors: home.repo.floors().map((f) => f.name),
      outside: outside ? { ...(outside.value as Record<string, unknown>), at: outside.time } : null,
      today: f?.daily?.[0] ?? null,
      boiler: b
        ? { phase: b.phase, burnerOn: b.burnerOn, powered: b.powered, verdict: b.verdict, lastStartAt: b.lastStartAt, health: b.health, headline: b.headline, detail: b.detail, watts: b.watts, plugOn: b.plugOn, since: b.since, today: b.today, lastHour: { cycles: b.lastHour.cycles, burnMinutes: b.lastHour.burnMinutes, dutyPct: b.lastHour.dutyPct, starts: b.lastHour.starts }, consumption: b.consumption, plugId: ctx.boiler.plug()?.id ?? null }
        : null,
      indoor: indoor.length ? Math.round((indoor.reduce((a, r) => a + r.temperature!, 0) / indoor.length) * 10) / 10 : null,
      rooms,
      scenes: ctx.scenes.list(),
      lastScene: store.setting<{ id: string; at: number } | null>("scene.last", null),
      notifications: { unread: notes.filter((n) => !(n as { read?: boolean }).read).length, latest: notes.slice(0, 5) },
      control: { enabled: ctx.commands.enabled, zwave: ctx.info.zwaveMode },
      house3d: Boolean(ctx.house3dFile && existsSync(ctx.house3dFile)),
    };
  });

  // Plan 3D : propre à chaque maison, jamais livré avec NeoHome.
  app.get("/api/house3d", async (_req, reply) => {
    if (!ctx.house3dFile || !existsSync(ctx.house3dFile)) return reply.code(404).send({ error: "Pas de plan 3D pour cette maison" });
    try {
      return JSON.parse(readFileSync(ctx.house3dFile, "utf8"));
    } catch {
      return reply.code(500).send({ error: "Plan 3D illisible" });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { range?: string } }>("/api/rooms/:id/detail", async (req, reply) => {
    const room = home.repo.rooms().find((r) => r.id === req.params.id);
    if (!room) return reply.code(404).send({ error: "Pièce inconnue" });
    const ds = inRoom(room.id);
    const range = req.query.range && RANGES[req.query.range] ? req.query.range : "24h";
    const since = Date.now() - RANGES[range]!;
    const series = (d: Device, key: string) => {
      const before = store.lastPointBefore(d.id, key, since);
      return downsample([...(before ? [[since, before[1]] as [number, number]] : []), ...store.historyPoints(d.id, key, since)], 600);
    };
    const main = ds.find(isHeating) ?? ds.find((d) => d.kind === "sensor");
    const plug = ctx.boiler.plug();
    const ref = ctx.heating?.sensorSettings(room.id).referenceSensor;
    const refDevice = ref ? devices().find((d) => d.id === ref.deviceId) : undefined;
    return {
      room: { ...room, ...roomSummary(room.id) },
      devices: ds.map((d) => deviceView(d, store, Date.now(), ctx.commands)),
      history: main
        ? {
            range,
            temperature: ref && refDevice ? series(refDevice, ref.key) : series(main, "temperature"),
            setpoint: series(main, "setpoint"),
            valve: series(main, "valvePosition"),
            outside: downsample(store.historyPoints("outside", "temperature", since), 400),
            burner: plug ? store.historyPoints("boiler", "burnerOn", since) : [],
          }
        : null,
    };
  });

  /* ---------- Appareils : entités, lecture à la demande ---------- */
  app.post<{ Params: { id: string } }>("/api/devices/:id/refresh", async (req, reply) => {
    const d = device(req.params.id);
    if (!d) return reply.code(404).send({ error: "Appareil inconnu" });
    try {
      return await ctx.refresh(d, true);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** À l'ouverture de l'interface : relit les vannes et capteurs (au plus une fois par minute chacun). */
  app.post("/api/refresh", async () => {
    const targets = devices().filter((d) => isHeating(d) || d.kind === "sensor" || d.kind === "boiler-plug");
    const results = await Promise.allSettled(targets.map((d) => ctx.refresh(d)));
    return { devices: targets.length, refreshed: results.filter((r) => r.status === "fulfilled" && r.value.refreshed.length).length };
  });

  app.patch<{ Params: { id: string; key: string } }>("/api/devices/:id/entities/:key", async (req, reply) => {
    const d = device(req.params.id);
    if (!d) return reply.code(404).send({ error: "Appareil inconnu" });
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    if (!store.setEntityEnabled(d.id, req.params.key, enabled)) return reply.code(404).send({ error: "Information inconnue" });
    return { ok: true };
  });

  app.post<{ Params: { id: string; key: string } }>("/api/devices/:id/entities/:key/value", async (req, reply) => {
    const d = device(req.params.id);
    if (!d) return reply.code(404).send({ error: "Appareil inconnu" });
    if (!ctx.network?.connected) return reply.code(409).send({ error: "Réglage direct disponible après la bascule vers Z-Wave JS" });
    try {
      const { value } = z.object({ value: z.union([z.number(), z.boolean(), z.string()]) }).parse(req.body);
      await ctx.network.writeEntity(d, req.params.key, value);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Page « Avancé » d'un appareil : tout ce que NeoHome sait de lui, en lecture seule ---------- */
  app.get<{ Params: { id: string } }>("/api/devices/:id/advanced", async (req, reply) => {
    if (req.user?.scope !== "admin") return reply.code(403).send({ error: "Réservé à l'administrateur" });
    const d = ctx.home.devices.find((x) => x.id === req.params.id);
    if (!d) return reply.code(404).send({ error: "Appareil inconnu" });
    const room = ctx.home.repo.rooms().find((r) => r.id === d.room);
    // Zigbee : la même adresse peut traîner sur un ancien réseau (sonde réappairée ailleurs) ; la fiche vivante est la plus récente.
    const zState = d.integration === "zigbee" ? ctx.zigbee?.state() : undefined;
    const ieee = (d.externalId ?? "").toLowerCase();
    const zAll = (zState?.devices ?? []).filter((z) => z.owner?.id === d.id || (ieee !== "" && z.ieee.toLowerCase() === ieee)).sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
    const zDev = zAll[0];
    const wifiCfg = d.integration === "wifi" ? (ctx.wifi?.config(d.externalId ?? d.id) ?? ctx.wifi?.config(d.id) ?? null) : null;
    let homekit: { accessory?: Awaited<ReturnType<HomeKitHub["dump"]>>[number]; error?: string } | null = null;
    if (wifiCfg?.homekit) {
      if (!ctx.homekit) homekit = { error: "HomeKit est désactivé sur le serveur" };
      else
        try {
          const accessory = (await ctx.homekit.dump(wifiCfg.homekit.bridge)).find((a) => a.aid === wifiCfg.homekit!.aid);
          homekit = accessory ? { accessory } : { error: "le pont ne connaît plus cet accessoire" };
        } catch (err) {
          homekit = { error: (err as Error)?.message ?? "pont injoignable" };
        }
    }
    const view = advancedView({
      device: d,
      roomName: room ? [room.name, room.floor].filter(Boolean).join(", ") : null,
      readings: ctx.store.readingsFor(d.id),
      controls: ctx.commands.enabled ? ((ctx.commands.cachedActions(d.id) as Record<string, unknown> | undefined) ?? {}) : {},
      zigbee: zDev ? { device: zDev, network: zState!.networks.find((n) => (n.label ?? null) === (zDev.network ?? null)) ?? null, elsewhere: zAll.slice(1).map((z) => z.network ?? "principal") } : null,
      ...(d.integration === "zwave" && d.nodeId !== null ? { zwave: ctx.store.valuesForNode(d.nodeId) } : {}),
      wifi: wifiCfg,
      homekit,
      matter: d.integration === "matter" ? (ctx.matter?.state().nodes.find((n) => n.owner?.id === d.id) ?? null) : null,
    });
    return { ...view, text: advancedText(view, ctx.info.version) };
  });

  /* ---------- Caméras pilotées en local (Tuya) : réglages et rotation ---------- */
  const PTZ = z.enum(["up", "up-right", "right", "down-right", "down", "down-left", "left", "up-left", "stop"]);
  /** Amplitude du glissement sur l'image, réglée caméra par caméra (100 = réglage d'origine). */
  const dragScale = (id: string) => Math.min(300, Math.max(25, store.setting<number>(`camera.drag.${id}`, 100)));
  const camera = async (d: Device) => ({ ...ctx.wifi!.cameraView(d), stream: (await ctx.streams?.ready(d.id)) ?? null, drag: { scale: dragScale(d.id) } });
  app.get<{ Params: { id: string } }>("/api/devices/:id/camera", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      return await camera(d);
    } catch (err) {
      return fail(reply, err);
    }
  });
  /** Règle l'image en direct : identifiant et mot de passe du flux local de la caméra, vérifiés tout de suite. */
  app.post<{ Params: { id: string } }>("/api/devices/:id/camera/stream", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi || !ctx.streams) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      ctx.wifi.cameraView(d);
      const b = z.object({ user: z.string().trim().max(60).default("admin"), password: z.string().max(120) }).parse(req.body);
      await ctx.streams.configure(d.id, b);
      return await camera(d);
    } catch (err) {
      return fail(reply, err);
    }
  });
  /** Recense de nouveau les flux de la caméra (après un changement de réglage dans l'appli du fabricant, par exemple). */
  app.post<{ Params: { id: string } }>("/api/devices/:id/camera/stream/rescan", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi || !ctx.streams) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      await ctx.streams.rescan(d.id);
      return await camera(d);
    } catch (err) {
      return fail(reply, err);
    }
  });
  /** Réglages fins du flux : réception TCP ou UDP, choix du flux en pleine définition. */
  app.post<{ Params: { id: string } }>("/api/devices/:id/camera/stream/options", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi || !ctx.streams) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      const b = z.object({ transport: z.enum(["tcp", "udp"]).optional(), hd: z.string().max(200).nullable().optional(), sd: z.string().max(200).optional() }).parse(req.body);
      ctx.streams.options(d.id, b);
      return await camera(d);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.delete<{ Params: { id: string } }>("/api/devices/:id/camera/stream", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi || !ctx.streams) return reply.code(404).send({ error: "Caméra inconnue" });
    ctx.streams.forget(d.id);
    try {
      return await camera(d);
    } catch (err) {
      return fail(reply, err);
    }
  });
  /**
   * Vidéo en continu de la caméra, pour le lecteur de l'appli : une suite de trames
   * (1 octet de type, 4 octets de longueur, contenu) — 0 = type du flux (JSON), 1 = en-tête MP4,
   * 2 = fragment, 3 = fin (JSON, avec l'erreur éventuelle).
   */
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>("/api/devices/:id/camera/video", (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.streams) return reply.code(404).send({ error: "Caméra inconnue" });
    const quality = req.query.q === "sd" ? "sd" : "hd";
    const st = ctx.streams.state(d.id);
    if (!st.configured) return reply.code(409).send({ error: "Le flux vidéo de cette caméra n'est pas réglé" });
    if (!st.video.some((v) => v.quality === quality)) return reply.code(404).send({ error: "Cette caméra n'a pas de flux en pleine définition" });
    const raw = reply.raw;
    reply.hijack();
    raw.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    const frame = (type: number, body: Buffer) => {
      if (raw.destroyed || raw.writableEnded) return;
      // Un écran qui ne suit plus (réseau lent) est décroché plutôt que de remplir la mémoire.
      if (raw.writableLength > 16 * 1024 * 1024) return void raw.destroy();
      const head = Buffer.alloc(5);
      head.writeUInt8(type, 0);
      head.writeUInt32BE(body.length, 1);
      raw.write(head);
      raw.write(body);
    };
    const finish = (error: string | null) => {
      frame(3, Buffer.from(JSON.stringify({ error })));
      raw.end();
    };
    try {
      const off = ctx.streams.watch(d.id, quality, { meta: (info) => frame(0, Buffer.from(JSON.stringify(info))), init: (b) => frame(1, b), fragment: (b) => frame(2, b), end: finish });
      req.raw.on("close", off);
    } catch (err) {
      finish((err as Error).message);
    }
  });

  /** Dernière image de la caméra (JPEG). Tant qu'un écran la demande, NeoHome lit le flux. */
  app.get<{ Params: { id: string } }>("/api/devices/:id/camera/frame", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.streams) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      const f = await ctx.streams.frame(d.id);
      return reply.header("content-type", "image/jpeg").header("cache-control", "no-store").header("x-frame-at", String(f.at)).send(f.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.post<{ Params: { id: string } }>("/api/devices/:id/camera/settings", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      const b = z.object({ key: z.string().min(1).max(40), value: z.union([z.boolean(), z.string().max(40), z.number()]) }).parse(req.body);
      await ctx.wifi.cameraSet(d, b.key, b.value);
      return await camera(d);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.post<{ Params: { id: string } }>("/api/devices/:id/camera/move", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      // `ms` : un pas (la caméra tourne ce temps-là, puis le serveur l'arrête) ; sans lui, elle tourne jusqu'à l'ordre d'arrêt.
      const b = z.object({ direction: PTZ, seq: z.number().int().nonnegative().optional(), ms: z.number().int().min(150).max(5000).optional() }).parse(req.body);
      await ctx.wifi.cameraMove(d, b.direction, b.seq, b.ms);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * Glisser sur l'image : `pan` et `tilt` en largeurs et hauteurs d'image (positif : la caméra tourne à droite,
   * monte). Répond avec les durées de rotation prévues, pour que l'écran accompagne le mouvement.
   */
  app.post<{ Params: { id: string } }>("/api/devices/:id/camera/nudge", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      const b = z.object({ pan: z.number().min(-2).max(2), tilt: z.number().min(-2).max(2), seq: z.number().int().nonnegative().optional() }).parse(req.body);
      return await ctx.wifi.cameraNudge(d, b.pan, b.tilt, dragScale(d.id) / 100, b.seq);
    } catch (err) {
      return fail(reply, err);
    }
  });
  /**
   * Glissement suivi : appelé tout au long du geste, avec la distance glissée depuis son début. La caméra tourne
   * pendant qu'on glisse. `gesture` : numéro du geste (un nouveau numéro repart de zéro) ; `hold` : geste abandonné.
   */
  app.post<{ Params: { id: string } }>("/api/devices/:id/camera/glide", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      const b = z.object({ gesture: z.number().int().nonnegative(), pan: z.number().min(-2).max(2), tilt: z.number().min(-2).max(2), seq: z.number().int().nonnegative().optional(), hold: z.boolean().optional() }).parse(req.body);
      return await ctx.wifi.cameraGlide(d, b.gesture, b.pan, b.tilt, dragScale(d.id) / 100, { seq: b.seq, hold: b.hold });
    } catch (err) {
      return fail(reply, err);
    }
  });
  /** Amplitude du glissement de cette caméra, en pour cent : plus si elle ne tourne pas assez, moins si elle dépasse. */
  app.post<{ Params: { id: string } }>("/api/devices/:id/camera/drag", async (req, reply) => {
    const d = device(req.params.id);
    if (!d || !ctx.wifi) return reply.code(404).send({ error: "Caméra inconnue" });
    try {
      const b = z.object({ scale: z.number().int().min(25).max(300) }).parse(req.body);
      store.setSetting(`camera.drag.${d.id}`, b.scale);
      return await camera(d);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Lumières : ce que certaines proposent en plus (scènes, minuterie) ---------- */
  const NO_EXTRAS = { scenes: [], scene: null, timer: null, options: [] };
  app.get<{ Params: { id: string } }>("/api/devices/:id/light", async (req, reply) => {
    const d = device(req.params.id);
    if (!d) return reply.code(404).send({ error: "Appareil inconnu" });
    return d.integration === "wifi" && ctx.wifi ? ctx.wifi.lightExtras(d) : NO_EXTRAS;
  });
  app.post<{ Params: { id: string } }>("/api/devices/:id/light", async (req, reply) => {
    const d = device(req.params.id);
    if (!d) return reply.code(404).send({ error: "Appareil inconnu" });
    if (d.integration !== "wifi" || !ctx.wifi) return reply.code(409).send({ error: `${d.name} n'a pas ce réglage` });
    try {
      const b = z
        .union([z.object({ scene: z.string().min(1).max(40) }).strict(), z.object({ timer: z.number().min(0).max(86_400) }).strict(), z.object({ option: z.string().min(1).max(40), value: z.boolean() }).strict()])
        .parse(req.body);
      if ("scene" in b) return await ctx.wifi.lightScene(d, b.scene);
      if ("timer" in b) return await ctx.wifi.lightTimer(d, b.timer);
      return await ctx.wifi.lightOption(d, b.option, b.value);
    } catch (err) {
      return fail(reply, err);
    }
  });

  const langue = (v: unknown) => (v === "en" || v === "de" || v === "es" ? v : "fr");
  /* ---------- Adresse e-mail confirmée (avant l'accès à distance et l'abonnement) ---------- */
  const ADRESSE_NON_CONFIRMEE = "Confirme d'abord ton adresse e-mail : un clic dans l'e-mail de confirmation (Réglages → Abonnement pour le renvoyer).";
  /**
   * Où en est l'adresse de la personne connectée. Sans service d'abonnement (installation hors ligne), rien
   * n'est exigé ; service injoignable : « inconnu », qui ne bloque pas (une panne chez nous ne doit pas gêner).
   */
  async function adresseDe(req: FastifyRequest): Promise<{ email: string | null; statut: AdresseStatut | "inconnu" }> {
    const email = (req.user as { email?: string | null } | null)?.email ?? null;
    if (!ctx.abonnement?.etat().disponible) return { email, statut: "confirme" };
    if (!email) return { email, statut: "aucun" };
    try {
      return { email, statut: await ctx.abonnement.adresse(email) };
    } catch {
      return { email, statut: "inconnu" };
    }
  }
  app.get("/api/abonnement/adresse", async (req) => adresseDe(req));
  app.post<{ Body: { langue?: string } }>("/api/abonnement/adresse", async (req, reply) => {
    const email = (req.user as { email?: string | null } | null)?.email ?? null;
    if (!ctx.abonnement) return reply.code(409).send({ error: "Aucun service d'abonnement n'est prévu sur cette installation" });
    if (!email) return reply.code(409).send({ error: "Ton compte n'a pas d'adresse e-mail" });
    try {
      const statut = await ctx.abonnement.adresse(email, langue(req.body?.langue), true);
      ctx.auth.audit("Confirmation d'adresse", statut === "confirme" ? `${email} était déjà confirmée` : `E-mail de confirmation envoyé à ${email}`, "info");
      return { email, statut };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Accès à distance (relais) ---------- */
  const NO_REMOTE = { available: false, enabled: false, connected: false, address: null, appAddress: null, error: null, blocked: null };
  app.get("/api/remote", async () => ctx.remote?.state() ?? NO_REMOTE);
  app.post("/api/remote/enable", async (req, reply) => {
    if (!ctx.remote) return reply.code(409).send({ error: "Aucun relais n'est prévu sur cette installation" });
    const adr = await adresseDe(req);
    if (adr.statut === "aucun" || adr.statut === "attente") return reply.code(409).send({ error: ADRESSE_NON_CONFIRMEE, adresse: adr });
    try {
      return await ctx.remote.enable();
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.post("/api/remote/disable", async () => ctx.remote?.disable() ?? NO_REMOTE);

  /* ---------- Mise à jour de NeoHome ---------- */
  const readIf = (f: string): string | null => {
    try {
      return readFileSync(f, "utf8");
    } catch {
      return null;
    }
  };
  // Lecture seule : version installée, dernière du rayon, état d'une éventuelle mise à jour en cours.
  app.get("/api/update", async () => {
    const check = await checkUpdate({ version: ctx.info.version, sourcesText: readIf(APT_SOURCES) ?? "" });
    return { ...check, status: currentStatus(readIf(STATUS_FILE), readIf(REQUEST_FILE)), canApply: existsSync(ENABLED_LINK), mode: ctx.autoUpdate?.mode() ?? "manual", autoHour: AUTO_UPDATE_HOUR };
  });
  // Ce que la mise à jour apporte (les nouveautés du site, entre la version installée et celle du rayon),
  // montré avant d'installer. Le site est relu au plus toutes les demi-heures, par langue.
  const notesCache = new Map<string, { at: number; notes: ReleaseNote[]; error?: string }>();
  app.get("/api/update/notes", async (req) => {
    const asked = String((req.query as { lang?: unknown } | null)?.lang ?? "fr");
    const lang = asked in NOTES_PAGES ? asked : "fr";
    let cached = notesCache.get(lang);
    if (!cached || Date.now() - cached.at > 30 * 60_000 || cached.error) {
      cached = { at: Date.now(), ...(await fetchNotes(lang)) };
      notesCache.set(lang, cached);
    }
    const check = await checkUpdate({ version: ctx.info.version, sourcesText: readIf(APT_SOURCES) ?? "" });
    return { from: check.current, to: check.latest, notes: notesBetween(cached.notes, check.current, check.latest), page: NOTES_PAGES[lang], ...(cached.error ? { error: cached.error } : {}) };
  });
  // Manuelles (le bouton) ou automatiques (la nuit) : un choix de l'administrateur, manuel par défaut.
  app.put("/api/update/mode", async (req, reply) => {
    if (req.user?.scope !== "admin") return reply.code(403).send({ error: "Réservé à l'administrateur" });
    const mode = (req.body as { mode?: unknown } | null)?.mode;
    if (mode !== "manual" && mode !== "auto") return reply.code(400).send({ error: "Mode attendu : manual ou auto" });
    if (!ctx.autoUpdate) return reply.code(404).send({ error: "Indisponible" });
    if (mode === "auto" && !existsSync(ENABLED_LINK)) return reply.code(409).send({ error: "La mise à jour depuis l'appli n'est pas encore activée sur cette machine.", setup: "À faire une fois sur la machine : sudo neohome-setup --maj" });
    ctx.autoUpdate.setMode(mode);
    ctx.auth.audit("Mises à jour", mode === "auto" ? `Automatiques, la nuit vers ${AUTO_UPDATE_HOUR} h` : "Manuelles (bouton)", "info");
    return { mode };
  });
  // Lance la mise à jour (retour arrière automatique côté service si le nouveau NeoHome ne démarre pas).
  app.post("/api/update", async (req, reply) => {
    if (req.user?.scope !== "admin") return reply.code(403).send({ error: "Réservé à l'administrateur" });
    if (!existsSync(ENABLED_LINK)) return reply.code(409).send({ error: "La mise à jour en un clic n'est pas encore activée sur cette machine.", setup: "À faire une fois sur la machine : sudo neohome-setup --maj" });
    const check = await checkUpdate({ version: ctx.info.version, sourcesText: readIf(APT_SOURCES) ?? "" });
    if (!check.updateAvailable) return reply.code(409).send({ error: check.error ? `Dépôt injoignable : ${check.error}` : "NeoHome est déjà à jour." });
    // La demande : un fichier que systemd surveille (neohome-update.path). Il lance alors le service de mise à jour,
    // en root et hors du service NeoHome, qui survit donc à son redémarrage. Pas de sudo (NoNewPrivileges l'interdit).
    // Le service ne lit pas ce fichier ; son contenu ne sert qu'à l'appli, pour dire « en cours » tout de suite.
    try {
      writeFileSync(REQUEST_FILE, JSON.stringify({ at: Date.now(), from: ctx.info.version, to: check.latest }));
    } catch (err) {
      return reply.code(500).send({ error: `La demande de mise à jour n'a pas pu être déposée : ${(err as Error).message}` });
    }
    ctx.auth.audit("Mise à jour lancée", `${ctx.info.version} → ${check.latest ?? "dernière version"}`, "ok");
    return { started: true, to: check.latest };
  });

  /* ---------- Abonnement NeoHome Confort ---------- */
  const NO_ABO = { disponible: false, beta: true, vente: false, statut: "aucun", formule: null, jusqua: null, finPrevue: false, email: null, droits: { distance: true, notifications: true, sauvegardes: true }, erreur: null, majLe: null };
  app.get("/api/abonnement", async () => {
    const a = ctx.abonnement;
    if (!a) return NO_ABO;
    // Première ouverture de la rubrique : la maison donne son nom et ses identifiants de relais (A5).
    const premiere = a.ouvrir();
    const e = a.etat();
    // Pas relu depuis 10 minutes : on relit (ouvrir la rubrique suffit à voir un abonnement tout juste payé).
    return e.disponible && (premiere || !e.majLe || Date.now() - e.majLe > 10 * 60e3) ? a.rafraichir() : e;
  });
  app.post("/api/abonnement/rafraichir", async () => ctx.abonnement?.rafraichir() ?? NO_ABO);
  app.post<{ Body: { langue?: string } }>("/api/abonnement/lien", async (req, reply) => {
    if (!ctx.abonnement) return reply.code(409).send({ error: "Aucun service d'abonnement n'est prévu sur cette installation" });
    const adr = await adresseDe(req);
    if (adr.statut === "aucun" || adr.statut === "attente") return reply.code(409).send({ error: ADRESSE_NON_CONFIRMEE, adresse: adr });
    try {
      return await ctx.abonnement.lien(langue(req.body?.langue));
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.get<{ Querystring: { langue?: string } }>("/api/abonnement/factures", async (req, reply) => {
    if (!ctx.abonnement) return { factures: [] };
    try {
      return await ctx.abonnement.factures(langue(req.query?.langue));
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.post<{ Body: { retour?: string; langue?: string } }>("/api/abonnement/portail", async (req, reply) => {
    if (!ctx.abonnement) return reply.code(409).send({ error: "Aucun service d'abonnement n'est prévu sur cette installation" });
    try {
      return await ctx.abonnement.portail(typeof req.body?.retour === "string" ? req.body.retour : undefined, langue(req.body?.langue));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Chaudière ---------- */
  app.get("/api/boiler", async (_req, reply) => {
    const r = ctx.boiler.report();
    if (!r) return reply.code(404).send({ error: "Pas de prise chaudière déclarée" });
    const plug = ctx.boiler.plug()!;
    const since = Date.now() - 864e5;
    return {
      ...r,
      plugId: plug.id,
      power: downsample(store.historyPoints(plug.id, "powerW", since), 1500),
      powerHour: store.historyPoints(plug.id, "powerW", Date.now() - 3600e3),
      powerHourStart: store.lastPointBefore(plug.id, "powerW", Date.now() - 3600e3),
      demand: ctx.boiler.demand(),
      alert: ctx.boiler.alert(),
      aquastat: ctx.boiler.aquastat(),
      law: ctx.boiler.law(),
    };
  });
  app.put("/api/boiler/aquastat", async (req, reply) => {
    try {
      const b = z.object({ value: z.number().min(0).max(10), since: z.number().int().positive().optional() }).parse(req.body);
      if (b.since !== undefined && b.since > Date.now() + 60_000) return reply.code(400).send({ error: "La date ne peut pas être dans le futur" });
      return ctx.boiler.setAquastat(b.value, b.since);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.put("/api/boiler/alert", async (req, reply) => {
    try {
      const b = z.object({ enabled: z.boolean(), hours: z.number().min(0.25).max(72), onlyWhenDemand: z.boolean(), noPower: z.boolean() }).parse(req.body);
      ctx.boiler.setAlert(b);
      return b;
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Linky (Conso API) ---------- */
  app.get("/api/linky", async (_req, reply) => (ctx.linky ? ctx.linky.summary() : reply.code(404).send({ error: "Linky indisponible" })));
  app.put("/api/linky/config", async (req, reply) => {
    if (!ctx.linky) return reply.code(404).send({ error: "Linky indisponible" });
    try {
      const b = z.object({ prm: z.string().max(40), token: z.string().max(4000) }).parse(req.body);
      const r = await ctx.linky.configure(b);
      void ctx.linky.pull().catch(() => {});
      return { ok: true, ...r };
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.delete("/api/linky/config", async (_req, reply) => {
    ctx.linky?.forget();
    return reply.code(204).send();
  });
  app.post("/api/linky/refresh", async (_req, reply) => {
    if (!ctx.linky) return reply.code(404).send({ error: "Linky indisponible" });
    try {
      await ctx.linky.pull();
      return ctx.linky.summary();
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Simulation des contrats d'électricité ---------- */
  app.get("/api/tariffs", async (_req, reply) => {
    if (!ctx.tariffs) return reply.code(404).send({ error: "Indisponible" });
    if (!Object.keys(ctx.tariffs.colors()).length) void ctx.tariffs.refreshColors().catch(() => 0);
    return ctx.tariffs.simulate();
  });
  app.get<{ Querystring: { kva?: string } }>("/api/tariffs/defaults", async (req) => defaultSettings(Number(req.query.kva) || 6));
  app.put("/api/tariffs/settings", async (req, reply) => {
    if (!ctx.tariffs) return reply.code(404).send({ error: "Indisponible" });
    try {
      const price = z.number().min(0).max(5);
      const hcPair = z.object({ hc: price, hp: price });
      const hhmm = z.string().regex(/^\d{2}:\d{2}$/);
      const b = z
        .object({
          kva: z.number().int().min(3).max(36),
          hc: z.array(z.tuple([hhmm, hhmm])).min(1).max(3),
          hcWinter: z.array(z.tuple([hhmm, hhmm])).min(1).max(3).nullable().optional(),
          option: z.enum(["base", "hc", "tempo"]).nullable().optional(),
          prices: z.object({ base: price, hp: price, hc: price, tempo: z.object({ 1: hcPair, 2: hcPair, 3: hcPair }), subBase: z.number().min(0).max(5000), subHc: z.number().min(0).max(5000), subTempo: z.number().min(0).max(5000) }),
          ev: z.object({ enabled: z.boolean(), kmPerYear: z.number().min(0).max(100000), kWhPer100: z.number().min(5).max(40) }),
          source: z.string().max(120),
        })
        .parse(req.body);
      ctx.tariffs.save(b);
      return ctx.tariffs.simulate();
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Assistant : règles, puis IA en ligne (si réglée), puis Gemma en secours ---------- */
  app.post("/api/assistant", async (req, reply) => {
    try {
      const b = z
        .object({
          text: z.string().max(500),
          previous: z.string().max(1500).optional(),
          history: z.array(z.object({ from: z.enum(["me", "bot"]), text: z.string().max(1500) })).max(12).optional(),
          /** Cartes que l'appli sait afficher en plus des classiques (« gate » : porte de garage). */
          cards: z.array(z.string().max(30)).max(10).optional(),
        })
        .parse(req.body);
      // Une appli qui ne connaît pas la carte « porte de garage » reçoit un lien vers la porte à la place.
      const fit = <T extends { cards?: Card[] }>(x: T): T =>
        b.cards?.includes("gate") || !x.cards?.some((c) => c.type === "gate")
          ? x
          : { ...x, cards: x.cards.map((c): Card => (c.type === "gate" ? { type: "link", label: `Ouvrir la page de ${c.name}`, href: `#/appareils/${c.deviceId}` } : c)) };
      // « Jarvis, mets la cuisine à 20 » : le nom de l'assistant en tête de phrase n'est pas un ordre.
      const name = ctx.llm?.name;
      if (name && name !== "Assistant") {
        const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const stripped = b.text.replace(new RegExp(`^\\s*(?:(?:hey|hé|ok|dis|salut|bonjour)\\s+)?${esc}\\s*[,!:.?]*\\s*`, "i"), "");
        if (stripped.trim()) b.text = stripped;
      }
      const actx = {
        devices: devices(),
        rooms: home.repo.rooms(),
        read: (id: string, key: string) => store.readingsFor(id).find((r) => r.key === key),
        boiler: ctx.boiler.report(),
        boilerAlert: ctx.boiler.alert(),
        scenes: ctx.scenes.list().map((s) => ({ id: s.id, name: s.name })),
        site: ctx.site().name,
      };
      // Une IA est branchée : c'est elle qui répond, avec le fil de la conversation (elle ne fait que
      // proposer : rien ne part sans validation). Les règles ne servent qu'à finir un échange qu'elles
      // ont commencé (« previous »), et de secours si l'IA ne répond pas.
      let ai: Awaited<ReturnType<NonNullable<typeof ctx.llm>["ask"]>> | undefined;
      if (ctx.llm?.active && !b.previous) {
        ai = await ctx.llm.ask(b.text, actx, b.history);
        if (!ai.failed) return fit({ ...ai, ai: true });
      }
      const r = respond(b.text, actx, b.previous);
      if (!/^Je n'ai pas compris/.test(r.text)) return r;
      if (ctx.llm?.active && b.previous && !ai) {
        ai = await ctx.llm.ask(b.text, actx, b.history);
        if (!ai.failed) return fit({ ...ai, ai: true });
      }
      // Pas d'IA, ou elle ne répond pas : Gemma, sur la machine, en secours.
      const local = await ctx.intents?.resolve(b.text, actx, b.previous);
      if (local) return { ...local, local: true };
      return ai ? { text: ai.text, ai: true } : r;
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.get("/api/assistant/llm", async () => ctx.llm?.publicSettings() ?? null);
  /** Pour toutes les applis : le nom de l'assistant (« Jarvis »…). */
  app.get("/api/assistant/info", async () => ({ name: ctx.llm?.name ?? "Assistant", ai: Boolean(ctx.llm?.active) }));
  app.put("/api/assistant/llm", async (req, reply) => {
    try {
      if (!ctx.llm) return reply.code(404).send({ error: "IA indisponible" });
      return ctx.llm.save(req.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
  // Connexion ChatGPT : adresse à ouvrir, puis adresse de retour recopiée par l'utilisateur.
  app.post("/api/assistant/llm/chatgpt/start", async (_req, reply) => {
    if (!ctx.llm) return reply.code(404).send({ error: "IA indisponible" });
    return ctx.llm.chatgptStart();
  });
  app.post("/api/assistant/llm/chatgpt/finish", async (req, reply) => {
    try {
      if (!ctx.llm) return reply.code(404).send({ error: "IA indisponible" });
      const b = z.object({ url: z.string().min(10).max(8000) }).parse(req.body);
      return await ctx.llm.chatgptFinish(b.url);
    } catch (err) {
      if (err instanceof z.ZodError) return fail(reply, err);
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.get("/api/assistant/llm/chatgpt/models", async (_req, reply) => {
    try {
      if (!ctx.llm) return reply.code(404).send({ error: "IA indisponible" });
      return await ctx.llm.chatgptModels();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.post("/api/assistant/llm/chatgpt/disconnect", async (_req, reply) => {
    if (!ctx.llm) return reply.code(404).send({ error: "IA indisponible" });
    return ctx.llm.chatgptDisconnect();
  });
  app.post("/api/assistant/run", async (req, reply) => {
    try {
      const b = z.object({ actions: z.array(z.unknown()) }).parse(req.body);
      return await ctx.engine.runNow(b.actions, "Assistant");
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Scènes ---------- */
  app.get("/api/scenes", async () => ctx.scenes.list());
  app.post("/api/scenes", async (req, reply) => {
    try {
      return reply.code(201).send(ctx.scenes.create(req.body));
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.put<{ Params: { id: string } }>("/api/scenes/:id", async (req, reply) => {
    try {
      return ctx.scenes.update(req.params.id, req.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.delete<{ Params: { id: string } }>("/api/scenes/:id", async (req, reply) => {
    ctx.scenes.remove(req.params.id);
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string } }>("/api/scenes/:id/apply", async (req, reply) => {
    const scene = ctx.scenes.get(req.params.id);
    if (!scene) return reply.code(404).send({ error: "Scène inconnue" });
    try {
      const res = await applyScene(scene, { devices: devices(), rooms: home.repo.rooms(), commands: ctx.commands, followsHouseMode: (room) => followsHouseMode(store, room) });
      store.setSetting("scene.last", { id: scene.id, at: Date.now() });
      return res;
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Scénarios ---------- */
  app.get("/api/automations", async () => ctx.engine.list());
  app.get("/api/automations/runs", async () => ctx.engine.runs(undefined, 50));
  app.post("/api/automations", async (req, reply) => {
    try {
      return reply.code(201).send(ctx.engine.create(req.body));
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.put<{ Params: { id: string } }>("/api/automations/:id", async (req, reply) => {
    try {
      return ctx.engine.update(req.params.id, req.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.post<{ Params: { id: string } }>("/api/automations/:id/enabled", async (req, reply) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const a = ctx.engine.setEnabled(req.params.id, enabled);
    return a ?? reply.code(404).send({ error: "Scénario inconnu" });
  });
  app.post<{ Params: { id: string } }>("/api/automations/:id/run", async (req, reply) => {
    const a = ctx.engine.get(req.params.id);
    if (!a) return reply.code(404).send({ error: "Scénario inconnu" });
    const status = await ctx.engine.fire(a, "lancé à la main", { value: read((a.trigger as { deviceId?: string }).deviceId ?? "", (a.trigger as { key?: string }).key ?? "")?.value }, { force: true });
    return { status, run: ctx.engine.runs(a.id, 1)[0] };
  });
  app.delete<{ Params: { id: string } }>("/api/automations/:id", async (req, reply) => {
    ctx.engine.remove(req.params.id);
    return reply.code(204).send();
  });
  app.post("/api/automations/validate", async (req) => {
    const r = AutomationInput.safeParse(req.body);
    return r.success ? { ok: true } : { ok: false, details: r.error.issues.map((i) => `${i.path.join(".")} : ${i.message}`) };
  });

  /** Tout ce qu'un scénario peut lire ou piloter, pour l'éditeur. */
  app.get("/api/automations/catalog", async () => {
    // Deux pièces au même nom (deux « Salle de bains ») : l'étage ou un numéro les distingue.
    const rooms = roomLabels(home.repo.rooms());
    const sources = devices().map((d) => {
      const ents = store.entities(d.id).filter((e) => e.enabled);
      const keys = ents.length ? ents.map((e) => ({ key: e.key, label: e.label, unit: e.unit ?? KNOWN[e.key]?.unit, type: e.type, states: e.states })) : store.readingsFor(d.id).filter((r) => knownReading(r.key)).map((r) => { const k = knownReading(r.key)!; return { key: r.key, label: k.label, unit: k.unit, type: k.type, ...(k.states ? { states: k.states } : {}) }; });
      keys.push({ key: "nodeStatus", label: "État réseau", unit: undefined, type: "string", states: { Alive: "En ligne", Dead: "Ne répond pas", Asleep: "Endormi" } } as never);
      const buttons = ctx.zigbee?.buttonActions(d) ?? [];
      return { deviceId: d.id, name: d.name, room: rooms.get(d.room) ?? d.room, roomId: d.room, kind: d.kind, keys, actions: ctx.commands.cachedActions(d.id) ?? {}, profile: profileFor(d)?.id ?? null, ...(buttons.length ? { buttons } : {}) };
    });
    sources.unshift(
      { deviceId: "outside", name: "Météo extérieure", room: "Dehors", roomId: "dehors", kind: "sensor", keys: [{ key: "temperature", label: "Température extérieure", unit: "°C", type: "number" }], actions: {}, profile: null },
      {
        deviceId: "boiler",
        name: "Chaudière (brûleur)",
        room: "Chaufferie",
        roomId: "chaufferie",
        kind: "other",
        keys: [
          { key: "burnerOn", label: "Brûleur en marche", type: "boolean", unit: undefined },
          { key: "health", label: "État", type: "string", unit: undefined, states: { ok: "Normal", "short-cycling": "Cycles courts", "no-heat": "Ne démarre plus", "ignition-failures": "Allumages ratés", off: "Hors tension" } },
        ] as never,
        actions: {},
        profile: null,
      },
    );
    return { sources, scenes: ctx.scenes.list().map((s) => ({ id: s.id, name: s.name, color: s.color, icon: s.icon })), rooms: home.repo.rooms() };
  });

  /* ---------- Alertes ---------- */
  app.get("/api/notifications", async () => ctx.notifier.list());
  app.post("/api/notifications/read", async () => {
    ctx.notifier.markAllRead();
    return { ok: true };
  });
  app.delete("/api/notifications", async () => ({ removed: ctx.notifier.clear() }));
  app.post("/api/notifications/test", async () => {
    const r = await ctx.notifier.send({ at: Date.now(), title: "Test", message: `Alerte de test depuis ${ctx.site().name} ✅`, source: "test", level: "info" });
    return r;
  });

  /* ---------- Alertes sur téléphone ---------- */
  if (ctx.push)
    registerPushRoutes(app, ctx.push, () => ctx.site().name, (n) => {
      ctx.notifier.remember(n);
      ctx.bus.emit("event", { type: "notification", data: n });
    });

  /* ---------- Photos du diaporama de la box ---------- */
  if (ctx.photos) registerPhotoRoutes(app, ctx.photos);

  /* ---------- Santé ---------- */
  app.get("/api/health/report", async (_req, reply) => (ctx.health ? ctx.health() : reply.code(404).send({ error: "Indisponible" })));

  /* ---------- Réglages ---------- */
  app.get("/api/settings", async () => ({
    site: ctx.site(),
    notify: ctx.notifier.settings(),
    auth: { mode: ctx.auth.mode },
    mail: ctx.mailer?.publicSettings() ?? null,
    publicUrl: { value: ctx.site().publicUrl ?? "", env: ctx.publicUrl ?? null },
    boilerThresholds: store.setting("boiler.thresholds", null),
  }));
  app.put("/api/settings/site", async (req, reply) => {
    try {
      const b = z
        .object({
          name: z.string().trim().min(1).max(60),
          latitude: z.number().min(-90).max(90).optional(),
          longitude: z.number().min(-180).max(180).optional(),
          elevation: z.number().optional(),
          address: z.string().max(200).optional(),
          /** Adresse publique pour les liens d'invitation ("" = celle de l'environnement ou de la page). */
          publicUrl: z.string().trim().max(200).regex(/^https?:\/\/[^\s/]+/, "Adresse publique invalide (ex. https://maison.exemple.fr)").or(z.literal("")).optional(),
          heating: Heating.optional(),
        })
        .parse(req.body);
      store.setSetting("site", { ...ctx.site(), ...b, publicUrl: b.publicUrl === undefined ? ctx.site().publicUrl : b.publicUrl || undefined });
      return ctx.site();
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.put("/api/settings/notify", async (req, reply) => {
    try {
      const b = z.object({ webhookUrl: z.string().url().max(500).or(z.literal("")).optional() }).parse(req.body);
      store.setSetting("notify", { webhookUrl: b.webhookUrl || undefined });
      return ctx.notifier.settings();
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.get("/api/system", async () => {
    const db = (() => {
      try {
        return statSync(store.db.name).size;
      } catch {
        return null;
      }
    })();
    const net = ctx.network;
    return {
      version: ctx.info.version,
      startedAt: ctx.info.startedAt,
      zwave: { mode: ctx.info.zwaveMode, connected: net?.connected ?? null, driver: net?.client.version?.driverVersion ?? null, server: net?.client.version?.serverVersion ?? null },
      control: ctx.commands.enabled,
      dbBytes: db,
      devices: devices().length,
      node: process.version,
    };
  });

  /* ---------- Z-Wave direct : aperçu et ajout d'un nouvel appareil ---------- */
  app.get<{ Params: { node: string } }>("/api/zwave/nodes/:node/preview", async (req, reply) => {
    if (!ctx.network) return reply.code(409).send({ error: "Disponible avec Z-Wave JS en direct" });
    try {
      return ctx.network.preview(Number(req.params.node));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { node: string } }>("/api/zwave/nodes/:node/adopt", async (req, reply) => {
    if (!ctx.network) return reply.code(409).send({ error: "Disponible avec Z-Wave JS en direct" });
    try {
      const node = Number(req.params.node);
      const b = z
        .object({
          name: z.string().trim().min(1).max(80),
          room: z.string().min(1),
          kind: DeviceKind.optional(),
          enabled: z.array(z.string()).max(200),
          /** Remplace un appareil existant (garde son historique et ses scénarios). */
          replaces: z.string().optional(),
        })
        .parse(req.body);
      const p = ctx.network.preview(node);
      const model = [p.node.manufacturer, p.node.product].filter(Boolean).join(" ");
      const modelName = /fibar/i.test(model) && p.kind === "trv" ? "Fibaro Heat Controller + capteur de température" : model;
      let d: Device;
      if (b.replaces) {
        const old = device(b.replaces);
        if (!old) return reply.code(404).send({ error: "Appareil à remplacer inconnu" });
        d = home.repo.update(old.id, { name: b.name, room: b.room, externalId: String(node), model: modelName });
      } else {
        d = home.repo.add({ name: b.name, kind: b.kind ?? (p.kind as Device["kind"]), room: b.room, integration: "zwave", externalId: String(node), model: modelName });
      }
      const chosen = new Set(b.enabled);
      store.saveEntities(d.id, p.entities.map((e) => ({ ...toRow(e), enabled: chosen.has(e.key) })), false);
      ctx.ingest.setDevices(devices());
      const n = ctx.network.client.nodes.get(node);
      if (n) for (const v of n.values) ctx.network.client.emit("value", { nodeId: node, value: v, time: Date.now() });
      void ctx.commands.actions(d, true).catch(() => {});
      return reply.code(201).send(deviceView(d, store, Date.now(), ctx.commands));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Zigbee (Zigbee2MQTT) ---------- */
  const Ieee = z.string().regex(/^0x[0-9a-fA-F]{16}$/, "Adresse IEEE invalide");
  const noZigbee = (reply: FastifyReply) => reply.code(409).send({ error: "Zigbee n'est pas encore branché : il faut le dongle et Zigbee2MQTT (ZIGBEE_MQTT_URL)." });

  app.get("/api/zigbee", async () => {
    if (!ctx.zigbee) return { configured: false, connected: false, bridgeOnline: false, version: null, coordinator: null, permitJoin: { active: false, endsAt: null }, events: [], devices: [] };
    return ctx.zigbee.state();
  });

  app.post("/api/zigbee/permit-join", async (req, reply) => {
    if (!ctx.zigbee) return noZigbee(reply);
    try {
      // `network` : n'ouvrir que ce réseau-là (« principal », « garage »…) ; sans lui, tous les réseaux en ligne.
      const { seconds, network } = z.object({ seconds: z.number().int().min(1).max(254).default(120), network: z.string().min(1).max(60).optional() }).parse(req.body ?? {});
      ctx.zigbee.permitJoin(seconds, network);
      return ctx.zigbee.state();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/zigbee/stop", async (_req, reply) => {
    if (!ctx.zigbee) return noZigbee(reply);
    try {
      ctx.zigbee.stopJoin();
      return ctx.zigbee.state();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { ieee: string } }>("/api/zigbee/devices/:ieee", async (req, reply) => {
    if (!ctx.zigbee) return noZigbee(reply);
    try {
      const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
      ctx.zigbee.rename(Ieee.parse(req.params.ieee), name);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { ieee: string }; Querystring: { force?: string } }>("/api/zigbee/devices/:ieee", async (req, reply) => {
    if (!ctx.zigbee) return noZigbee(reply);
    try {
      ctx.zigbee.remove(Ieee.parse(req.params.ieee), req.query.force === "1" || req.query.force === "true");
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Ajoute un appareil du réseau Zigbee à la maison (le rattache à une pièce). */
  app.post<{ Params: { ieee: string } }>("/api/zigbee/devices/:ieee/adopt", async (req, reply) => {
    if (!ctx.zigbee) return noZigbee(reply);
    try {
      const ieee = Ieee.parse(req.params.ieee).toLowerCase();
      const b = z.object({ name: z.string().trim().min(1).max(80), room: z.string().min(1), kind: DeviceKind.optional() }).parse(req.body);
      const zd = ctx.zigbee.device(ieee);
      if (!zd) return reply.code(404).send({ error: "Appareil Zigbee inconnu" });
      if (devices().some((d) => d.integration === "zigbee" && d.externalId?.toLowerCase() === ieee)) return reply.code(409).send({ error: "Cet appareil est déjà dans la maison" });
      const view = ctx.zigbee.state().devices.find((d) => d.ieee === ieee);
      const model = [zd.definition?.vendor, zd.definition?.model].filter(Boolean).join(" ") || zd.model_id || undefined;
      const d = home.repo.add({ name: b.name, room: b.room, kind: b.kind ?? view?.kind ?? "other", integration: "zigbee", externalId: ieee, model });
      ctx.zigbee.replay(ieee);
      void ctx.commands.actions(d, true).catch(() => {});
      return reply.code(201).send(deviceView(d, store, Date.now(), ctx.commands));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Matter (matter-server) ---------- */
  const NodeId = z.coerce.number().int().min(1).max(2 ** 48);
  const noMatter = (reply: FastifyReply) => reply.code(409).send({ error: "Matter n'est pas encore branché : il faut matter-server sur le Pi (MATTER_URL)." });

  app.get("/api/matter", async () => {
    if (!ctx.matter) return { configured: false, connected: false, sdk: null, bluetooth: false, thread: { reachable: false, state: null, networkName: null, credentialsSet: false }, commissioning: { active: false, startedAt: null }, events: [], nodes: [] };
    return ctx.matter.state();
  });

  app.post("/api/matter/thread/refresh", async (_req, reply) => {
    if (!ctx.matter) return noMatter(reply);
    await ctx.matter.refreshThread();
    return ctx.matter.state();
  });

  /** Lance l'appairage d'un appareil avec son code Matter ; la suite arrive dans l'état (événements). */
  app.post("/api/matter/commission", async (req, reply) => {
    if (!ctx.matter) return noMatter(reply);
    try {
      const b = z.object({ code: z.string().trim().min(10).max(200) }).parse(req.body);
      ctx.matter.commission(b.code);
      return reply.code(202).send(ctx.matter.state());
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/matter/commission/cancel", async (_req, reply) => {
    if (!ctx.matter) return noMatter(reply);
    ctx.matter.cancelCommission();
    return ctx.matter.state();
  });

  app.delete<{ Params: { id: string } }>("/api/matter/nodes/:id", async (req, reply) => {
    if (!ctx.matter) return noMatter(reply);
    try {
      await ctx.matter.remove(NodeId.parse(req.params.id));
      return ctx.matter.state();
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Ajoute un appareil Matter appairé à la maison (le rattache à une pièce). */
  app.post<{ Params: { id: string } }>("/api/matter/nodes/:id/adopt", async (req, reply) => {
    if (!ctx.matter) return noMatter(reply);
    try {
      const id = NodeId.parse(req.params.id);
      const b = z.object({ name: z.string().trim().min(1).max(80), room: z.string().min(1), kind: DeviceKind.optional() }).parse(req.body);
      const n = ctx.matter.node(id);
      if (!n) return reply.code(404).send({ error: "Appareil Matter inconnu" });
      if (devices().some((d) => d.integration === "matter" && d.externalId === String(id))) return reply.code(409).send({ error: "Cet appareil est déjà dans la maison" });
      const view = ctx.matter.view(n);
      const model = [view.vendor, view.product].filter(Boolean).join(" ") || undefined;
      const d = home.repo.add({ name: b.name, room: b.room, kind: b.kind ?? view.kind, integration: "matter", externalId: String(id), model });
      ctx.matter.replay(id);
      void ctx.commands.actions(d, true).catch(() => {});
      return reply.code(201).send(deviceView(d, store, Date.now(), ctx.commands));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Wi-Fi local (Shelly, ESPHome, WiZ) ---------- */
  const WifiId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,80}$/, "Identifiant invalide");
  const noWifi = (reply: FastifyReply) => reply.code(409).send({ error: "Le Wi-Fi local est désactivé sur le serveur (WIFI_ENABLED)." });

  app.get("/api/wifi", async () => {
    if (!ctx.wifi) return { enabled: false, mdns: false, scanning: false, lastScan: null, discovered: [], devices: [], events: [] };
    return ctx.wifi.state();
  });

  app.post("/api/wifi/scan", async (_req, reply) => {
    if (!ctx.wifi) return noWifi(reply);
    try {
      return await ctx.wifi.scan();
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Interroge une adresse (WiZ, Shelly ou ESPHome) et l'ajoute à la liste suivie. */
  app.post("/api/wifi/add", async (req, reply) => {
    if (!ctx.wifi) return noWifi(reply);
    try {
      const b = z.object({ host: z.string().trim().min(1).max(120), username: z.string().max(64).optional(), password: z.string().max(128).optional() }).parse(req.body);
      return reply.code(201).send(await ctx.wifi.add(b));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/wifi/devices/:id", async (req, reply) => {
    if (!ctx.wifi) return noWifi(reply);
    try {
      ctx.wifi.remove(WifiId.parse(req.params.id));
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Ajoute un appareil Wi-Fi suivi à la maison (le rattache à une pièce). */
  app.post<{ Params: { id: string } }>("/api/wifi/devices/:id/adopt", async (req, reply) => {
    if (!ctx.wifi) return noWifi(reply);
    try {
      const id = WifiId.parse(req.params.id);
      const b = z.object({ name: z.string().trim().min(1).max(80), room: z.string().min(1), kind: DeviceKind.optional() }).parse(req.body);
      const c = ctx.wifi.config(id);
      if (!c) return reply.code(404).send({ error: "Appareil Wi-Fi inconnu" });
      if (devices().some((d) => d.integration === "wifi" && d.externalId === id)) return reply.code(409).send({ error: "Cet appareil est déjà dans la maison" });
      const model = c.type === "shelly" ? `Shelly ${c.model ?? ""}`.trim() : c.type === "wiz" ? (c.wiz ? wizLabel(c.wiz.caps) : "WiZ") : (c.model ?? "ESPHome");
      const d = home.repo.add({ name: b.name, room: b.room, kind: b.kind ?? c.kind, integration: "wifi", externalId: id, model });
      ctx.wifi.replay(id);
      void ctx.commands.actions(d, true).catch(() => {});
      return reply.code(201).send(deviceView(d, store, Date.now(), ctx.commands));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Tuya (Smart Life, LSC Smart Connect…) ---------- */
  // Le compte Smart Life ne sert qu'à récupérer la clé locale des appareils : elle reste sur le
  // serveur, l'interface ne reçoit que des noms et des adresses.
  const tuyaState = () => {
    const st = ctx.tuya!.state();
    return { enabled: true, ...st, devices: st.devices.map((d) => ({ ...d, added: Boolean(ctx.wifi?.hasTuya(d.id)) })) };
  };
  const noTuya = (reply: FastifyReply) => reply.code(409).send({ error: "Tuya est désactivé sur le serveur." });

  app.get("/api/wifi/tuya", async () => {
    if (!ctx.tuya || !ctx.wifi) return { enabled: false, connected: false, username: null, error: null, devices: [], refreshedAt: null };
    return tuyaState();
  });

  /** Relie le projet Tuya de l'utilisateur (méthode officielle). Le secret reste sur le serveur. */
  app.post("/api/wifi/tuya/project", async (req, reply) => {
    if (!ctx.tuya || !ctx.wifi) return noTuya(reply);
    try {
      const b = z.object({ accessId: z.string().trim().min(1).max(64), accessSecret: z.string().trim().min(1).max(128) }).parse(req.body);
      await ctx.tuya.linkProject(b.accessId, b.accessSecret);
      return tuyaState();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/wifi/tuya/refresh", async (_req, reply) => {
    if (!ctx.tuya || !ctx.wifi) return noTuya(reply);
    try {
      await ctx.tuya.refresh();
      return tuyaState();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/wifi/tuya/logout", async (_req, reply) => {
    if (!ctx.tuya || !ctx.wifi) return noTuya(reply);
    ctx.tuya.logout();
    return tuyaState();
  });

  /** Ajoute un appareil du compte à la liste suivie : NeoHome lui parle ensuite en direct. */
  app.post("/api/wifi/tuya/add", async (req, reply) => {
    if (!ctx.tuya || !ctx.wifi) return noTuya(reply);
    try {
      const b = z.object({ id: z.string().regex(/^[A-Za-z0-9]{8,40}$/, "Identifiant invalide") }).parse(req.body);
      return reply.code(201).send(await ctx.wifi.addTuya(ctx.tuya.resolve(b.id)));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- HomeKit (passerelles de volets, ponts d'éclairage…) ---------- */
  // Le code à 8 chiffres ne sert qu'à l'appairage et n'est pas gardé ; les clés échangées restent
  // sur le serveur, l'interface ne reçoit que des noms et des adresses.
  const homekitState = () => {
    const st = ctx.homekit!.state();
    return { enabled: true, ...st, bridges: st.bridges.map((b) => ({ ...b, accessories: b.accessories.map((a) => ({ aid: a.aid, name: a.name, model: [a.manufacturer, a.model].filter(Boolean).join(" · ") || null, kind: a.profile?.kind ?? null, added: Boolean(ctx.wifi?.hasHomeKit(b.id, a.aid)) })) })) };
  };
  const noHomeKit = (reply: FastifyReply) => reply.code(409).send({ error: "HomeKit est désactivé sur le serveur." });
  const HomeKitId = z.string().regex(/^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/, "Identifiant invalide");

  app.get("/api/wifi/homekit", async () => {
    if (!ctx.homekit || !ctx.wifi) return { enabled: false, scanning: false, mdns: false, found: [], bridges: [] };
    return homekitState();
  });

  /** Diagnostic (administrateur) : tous les services et caractéristiques bruts d'un pont HomeKit.
   *  Sert à voir ce que la passerelle iDiamant expose vraiment (ex. la question du « stop » des volets). */
  app.get("/api/wifi/homekit/dump", async (req, reply) => {
    if (req.user?.scope !== "admin") return reply.code(403).send({ error: "Réservé à l'administrateur" });
    if (!ctx.homekit) return noHomeKit(reply);
    const only = typeof (req.query as { bridge?: string })?.bridge === "string" ? (req.query as { bridge?: string }).bridge : undefined;
    const ids = only ? [only] : ctx.homekit.bridgeIds();
    const bridges = [];
    for (const id of ids) {
      try {
        bridges.push({ bridge: id, accessories: await ctx.homekit.dump(id) });
      } catch (err) {
        bridges.push({ bridge: id, error: (err as Error)?.message ?? "pont injoignable" });
      }
    }
    return { bridges };
  });

  /** Écoute le réseau quelques secondes : accessoires HomeKit à appairer, ponts connus qui ont bougé. */
  app.post("/api/wifi/homekit/scan", async (_req, reply) => {
    if (!ctx.homekit || !ctx.wifi) return noHomeKit(reply);
    try {
      await ctx.homekit.scan();
      return homekitState();
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Appaire un accessoire avec le code de son étiquette. */
  app.post("/api/wifi/homekit/pair", async (req, reply) => {
    if (!ctx.homekit || !ctx.wifi) return noHomeKit(reply);
    try {
      const b = z.object({ id: HomeKitId, pin: z.string().trim().min(8).max(16) }).parse(req.body);
      await ctx.homekit.pair(b);
      return reply.code(201).send(homekitState());
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Relit ce que le pont expose (un volet ajouté depuis l'appli du fabricant). */
  app.post<{ Params: { id: string } }>("/api/wifi/homekit/bridges/:id/refresh", async (req, reply) => {
    if (!ctx.homekit || !ctx.wifi) return noHomeKit(reply);
    try {
      await ctx.homekit.refresh(HomeKitId.parse(req.params.id));
      return homekitState();
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Retire NeoHome du pont : il redevient appairable ailleurs, ses appareils quittent la liste suivie. */
  app.delete<{ Params: { id: string } }>("/api/wifi/homekit/bridges/:id", async (req, reply) => {
    if (!ctx.homekit || !ctx.wifi) return noHomeKit(reply);
    try {
      await ctx.homekit.unpair(HomeKitId.parse(req.params.id));
      return homekitState();
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Suit un appareil du pont : NeoHome le lit et le pilote ensuite en direct. */
  app.post("/api/wifi/homekit/add", async (req, reply) => {
    if (!ctx.homekit || !ctx.wifi) return noHomeKit(reply);
    try {
      const b = z.object({ bridge: HomeKitId, aid: z.number().int().min(1) }).parse(req.body);
      return reply.code(201).send(await ctx.wifi.addHomeKit(b));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Temps réel ---------- */
  app.get("/api/stream", (req, reply) => {
    reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    reply.raw.write(": connecté\n\n");
    const send = (type: string, data: unknown) => reply.raw.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    const onReading = (r: unknown) => send("reading", r);
    const onBus = (e: { type: string; data: unknown }) => send(e.type, e.data);
    const ping = setInterval(() => reply.raw.write(": ping\n\n"), 25_000);
    ctx.ingest.on("reading", onReading);
    ctx.bus.on("event", onBus);
    req.raw.on("close", () => {
      clearInterval(ping);
      ctx.ingest.off("reading", onReading);
      ctx.bus.off("event", onBus);
    });
  });

  /* ---------- Interface (application web) ---------- */
  const webDir = ctx.info.webDir;
  // La signature de l'interface servie : une page restée ouverte pendant une mise à jour s'y compare et se recharge.
  // Relue à chaque demande : le fichier change sous le serveur quand le paquet est remplacé.
  app.get("/api/ui", async () => ({ entry: uiEntry(webDir) }));
  if (webDir && existsSync(join(webDir, "index.html"))) {
    app.get("/*", async (req, reply) => {
      const url = decodeURIComponent(req.url.split("?")[0]!);
      if (url.startsWith("/api/")) return reply.code(404).send({ error: "Introuvable" });
      const file = normalize(join(webDir, url));
      if (file.startsWith(webDir) && url !== "/" && existsSync(file) && statSync(file).isFile()) {
        const immutable = url.startsWith("/assets/");
        return reply
          .type(MIME[extname(file)] ?? "application/octet-stream")
          .header("cache-control", immutable ? "public, max-age=31536000, immutable" : "no-cache")
          .send(readFileSync(file));
      }
      return reply.type("text/html; charset=utf-8").header("cache-control", "no-cache").send(readFileSync(join(webDir, "index.html")));
    });
  }
}

export { dailyStats };
