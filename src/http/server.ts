import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { houseTz } from "../tz.js";
import { z } from "zod";
import { DeviceKind, IntegrationId, type Device, type Registry } from "../devices.js";
import { integrationCatalog, type CatalogContext } from "../integrations/catalog.js";
import { entityViews } from "../entities/view.js";
import { profileFor } from "../profiles.js";
import { RegistryError, type DeviceRepo } from "../registry/repo.js";
import { CommandError, type CommandService } from "../commands/service.js";
import type { Ingest } from "../ingest.js";
import type { Store } from "../store/db.js";
import { AdminError, type NetworkAdmin } from "../zwave/admin.js";
import { houseOutlook, type Forecast } from "../weather/openmeteo.js";
import { coverMovesReport } from "../covers/moves.js";
import { coverMotion, coverSizes, coverTravel, type CoverSize, type CoverTravel } from "../covers/travel.js";

export interface ServerDeps {
  registry: Registry;
  store: Store;
  ingest: Ingest;
  mqttConnected: () => boolean;
  writeEnabled: boolean;
  logLevel?: string;
  /** Contenu de public/index.html, servi sur `/`. */
  dashboardHtml?: string;
  /** Registre modifiable (absent = lecture seule, comme dans les anciens tests). */
  repo?: DeviceRepo;
  commands?: CommandService;
  /** Administration du réseau Z-Wave (inclusion, exclusion, ping…). */
  zwaveAdmin?: NetworkAdmin;
  integrations?: Omit<CatalogContext, "devices">;
  /** Routes supplémentaires (API v2, interface) enregistrées avant le démarrage. */
  extend?: (app: FastifyInstance) => void;
  /** Ne pas servir l'ancienne page sur « / » (la nouvelle interface s'en charge). */
  newUi?: boolean;
}

/** Réglage d'une lumière : seuls les champs donnés changent (bornes vérifiées par le service de commandes). */
export const LightBody = z
  .object({ on: z.boolean().optional(), brightness: z.number().min(1).max(100).optional(), kelvin: z.number().min(1000).max(10000).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() })
  .strict();

const CommandBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("setpoint"), value: z.number() }),
  z.object({ action: z.literal("mode"), value: z.enum(["off", "heat", "eco", "boost"]) }),
  z.object({ action: z.literal("power"), value: z.boolean(), confirm: z.boolean().optional() }),
  z.object({ action: z.literal("light"), value: LightBody }),
  z.object({ action: z.literal("cover"), value: z.union([z.object({ position: z.number().min(0).max(100) }).strict(), z.object({ stop: z.literal(true) }).strict()]) }),
  z.object({ action: z.literal("pulse"), value: z.literal(true).default(true), confirm: z.boolean().optional() }),
]);

const NewDeviceBody = z.object({
  name: z.string().trim().min(1).max(80),
  kind: DeviceKind,
  room: z.string().min(1),
  integration: IntegrationId,
  externalId: z.string().trim().min(1).max(200).nullable(),
  model: z.string().trim().max(120).optional(),
  critical: z.boolean().optional(),
});
const PatchDeviceBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  room: z.string().min(1).optional(),
  kind: DeviceKind.optional(),
  critical: z.boolean().optional(),
  model: z.string().trim().max(120).nullable().optional(),
  externalId: z.string().trim().min(1).max(200).nullable().optional(),
  opening: z.enum(["door", "window", "small"]).nullable().optional(),
  coverLike: z.string().trim().min(1).max(120).nullable().optional(),
});
const RoomBody = z.object({ name: z.string().trim().min(1).max(60), floor: z.string().trim().max(40).nullable().optional() });
const FloorBody = z.object({ name: z.string().trim().min(1).max(40) });
const LayoutBody = z.object({ floors: z.array(z.string().max(40)).max(200).optional(), rooms: z.array(z.string().max(80)).max(500).optional(), devices: z.array(z.string().max(120)).max(500).optional() });
const PatchRoomBody = z.object({ name: z.string().trim().min(1).max(60).optional(), floor: z.string().trim().max(40).nullable().optional(), sort: z.number().int().optional(), icon: z.string().max(30).nullable().optional(), color: z.string().max(20).nullable().optional() });

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof CommandError) return reply.code(err.status).send({ error: err.message });
  if (err instanceof AdminError) return reply.code(err.status).send({ error: err.message });
  if (err instanceof RegistryError) return reply.code(err.status).send({ error: err.message });
  if (err instanceof z.ZodError) return reply.code(400).send({ error: "Données invalides", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) });
  throw err;
}

const HOUR = 3600e3;
const DAY = 24 * HOUR;
export const RANGES: Record<string, number> = { "6h": 6 * HOUR, "24h": DAY, "3d": 3 * DAY, "7d": 7 * DAY, "30d": 30 * DAY, "1y": 365 * DAY };

export const dayKey = (t: number) => new Date(t).toLocaleDateString("sv-SE", { timeZone: houseTz() });

/** Moyenne par tranches pour garder au plus `max` points. */
export function downsample(points: Array<[number, number]>, max: number): Array<[number, number]> {
  if (points.length <= max) return points;
  const first = points[0]![0];
  const span = points.at(-1)![0] - first || 1;
  const buckets = new Map<number, { t: number; sum: number; n: number }>();
  for (const [t, v] of points) {
    const i = Math.min(max - 1, Math.floor(((t - first) / span) * max));
    const b = buckets.get(i) ?? { t: 0, sum: 0, n: 0 };
    b.t += t;
    b.sum += v;
    b.n++;
    buckets.set(i, b);
  }
  return [...buckets.values()].map((b) => [Math.round(b.t / b.n), Math.round((b.sum / b.n) * 100) / 100]);
}

export function dailyStats(points: Array<[number, number]>) {
  const days = new Map<string, { min: number; max: number; sum: number; n: number }>();
  for (const [t, v] of points) {
    const k = dayKey(t);
    const d = days.get(k) ?? { min: Infinity, max: -Infinity, sum: 0, n: 0 };
    d.min = Math.min(d.min, v);
    d.max = Math.max(d.max, v);
    d.sum += v;
    d.n++;
    days.set(k, d);
  }
  return [...days.entries()].map(([day, d]) => ({ day, min: d.min, max: d.max, avg: Math.round((d.sum / d.n) * 10) / 10 }));
}

/** Course de chaque volet, relue au plus toutes les 10 minutes (l'historique ne bouge pas si vite). */
const travels = new Map<string, { at: number; value: CoverTravel }>();
function travelOf(store: Store, id: string, now: number): CoverTravel {
  const hit = travels.get(id);
  if (hit && now - hit.at < 10 * 60_000) return hit.value;
  const since = now - 14 * DAY;
  const before = store.lastPointBefore(id, "position", since);
  const value = coverTravel([...(before ? [before] : []), ...store.historyPoints(id, "position", since)], store.historyPoints(id, "positionTarget", since));
  travels.set(id, { at: now, value });
  return value;
}

/** Les volets de la maison, pour dessiner chacun à sa hauteur par rapport aux autres. */
let houseCovers: () => Device[] = () => [];
function sizeOf(store: Store, device: Device, now: number): CoverSize {
  const all = houseCovers().filter((d) => d.kind === "cover");
  const list = all.some((d) => d.id === device.id) ? all : [...all, device];
  const sizes = coverSizes(list.map((d) => ({ id: d.id, name: d.name, room: d.room, opening: d.opening, coverLike: d.coverLike, travelS: travelOf(store, d.id, now).travelS })));
  return sizes.get(device.id)!;
}

export function deviceView(device: Device, store: Store, now = Date.now(), commands?: CommandService) {
  const rows = store.readingsFor(device.id);
  const readings: Record<string, unknown> = {};
  const readingsAt: Record<string, number> = {};
  const sources: Record<string, string> = {};
  for (const r of rows) {
    readings[r.key] = r.value;
    readingsAt[r.key] = r.time;
    sources[r.key] = r.source;
  }
  const status = typeof readings.nodeStatus === "string" ? readings.nodeStatus : null;
  delete readings.nodeStatus;
  // Le statut du nœud est réécrit régulièrement : il ne prouve pas que l'appareil a parlé.
  const measured = rows.filter((r) => r.key !== "nodeStatus");
  const lastSeen = measured.length ? Math.max(...measured.map((r) => r.time)) : null;

  let spark: Array<[number, number]> = [];
  if (device.kind === "trv") {
    const since = now - DAY;
    const before = store.lastPointBefore(device.id, "temperature", since);
    spark = downsample([...(before ? [[since, before[1]] as [number, number]] : []), ...store.historyPoints(device.id, "temperature", since)], 96);
  }

  // Tendance de la batterie sur la dernière heure, d'après les vrais relevés (rien d'estimé).
  let batteryTrend: { delta: number; from: number } | null = null;
  if (typeof readings.battery === "number") {
    const since = now - HOUR;
    const ref = store.lastPointBefore(device.id, "battery", since) ?? store.historyPoints(device.id, "battery", since)[0] ?? null;
    if (ref && readingsAt.battery! > ref[0]) batteryTrend = { delta: (readings.battery as number) - ref[1], from: ref[0] };
  }

  const controls = commands?.enabled ? (commands.cachedActions(device.id) ?? {}) : {};
  const p = profileFor(device);
  const profile = p ? { id: p.id, label: p.label, modeLabels: p.modeLabels, notes: p.notes, externalSensor: p.externalSensor } : null;
  // Volet : sa forme, et ce qu'on sait de sa course (position donnée en direct ou non, temps mesuré).
  const cover =
    device.kind === "cover"
      ? { ...sizeOf(store, device, now), shapeSet: device.opening !== undefined, ...travelOf(store, device.id, now), motion: coverMotion(readings, readingsAt, now) }
      : undefined;
  return { ...device, assigned: device.nodeId !== null, status, lastSeen, readings, readingsAt, sources, spark, batteryTrend, controls, profile, entities: entityViews(device, store), ...(cover ? { cover } : {}) };
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { registry, store, ingest } = deps;
  houseCovers = () => registry.devices;
  // forceCloseConnections : à l'arrêt, on coupe aussi les connexions en cours. Sans ça, le flux temps réel
  // (/api/stream) d'un seul écran resté ouvert retient l'arrêt indéfiniment : le serveur ne rend la main
  // qu'au bout du délai du service (90 s), maison à l'arrêt pendant ce temps, à chaque mise à jour.
  const app = Fastify({ logger: { level: deps.logLevel ?? "info" }, forceCloseConnections: true });

  if (deps.dashboardHtml && !deps.newUi) {
    const page =
      '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
      deps.dashboardHtml;
    app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(page));
  }

  // Les requêtes qui modifient quelque chose doivent venir de la page elle-même.
  app.addHook("onRequest", async (req, reply) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return reply.code(403).send({ error: "Origine refusée" });
  });

  app.get("/health", async () => ({
    ok: true,
    mode: deps.writeEnabled ? "read-write" : "listen-only",
    mqtt: { connected: deps.mqttConnected() },
    ingest: ingest.stats,
  }));

  app.get("/api/site", async () => ({
    name: registry.site.name,
    rooms: deps.repo ? deps.repo.rooms() : [...new Set(registry.devices.map((d) => d.room))].map((id) => ({ id, name: id, floor: null, sort: 0 })),
  }));

  /* ----- Registre : pièces, appareils, intégrations ----- */
  app.get("/api/rooms", async () => (deps.repo ? deps.repo.rooms() : []));
  app.get("/api/floors", async () => (deps.repo ? deps.repo.floors() : []));

  app.get("/api/integrations", async () =>
    integrationCatalog({ devices: registry.devices, zwaveMode: "zwave-js", weatherEnabled: false, ...deps.integrations }),
  );

  if (deps.repo) {
    const repo = deps.repo;
    app.post("/api/rooms", async (req, reply) => {
      try {
        const b = RoomBody.parse(req.body);
        return reply.code(201).send(repo.addRoom(b.name, b.floor ?? null));
      } catch (err) { return fail(reply, err); }
    });
    app.patch<{ Params: { id: string } }>("/api/rooms/:id", async (req, reply) => {
      try { repo.updateRoom(req.params.id, PatchRoomBody.parse(req.body)); return repo.rooms().find((r) => r.id === req.params.id); }
      catch (err) { return fail(reply, err); }
    });
    app.delete<{ Params: { id: string } }>("/api/rooms/:id", async (req, reply) => {
      try { repo.removeRoom(req.params.id); return reply.code(204).send(); }
      catch (err) { return fail(reply, err); }
    });

    /* Niveaux de la maison : créer, renommer, supprimer (vide), et l'ordre des niveaux et des pièces. */
    app.post("/api/floors", async (req, reply) => {
      try { return reply.code(201).send(repo.addFloor(FloorBody.parse(req.body).name)); }
      catch (err) { return fail(reply, err); }
    });
    app.patch<{ Params: { name: string } }>("/api/floors/:name", async (req, reply) => {
      try { repo.renameFloor(req.params.name, FloorBody.parse(req.body).name); return repo.floors(); }
      catch (err) { return fail(reply, err); }
    });
    app.delete<{ Params: { name: string } }>("/api/floors/:name", async (req, reply) => {
      try { repo.removeFloor(req.params.name); return reply.code(204).send(); }
      catch (err) { return fail(reply, err); }
    });
    app.put("/api/layout", async (req, reply) => {
      try {
        const order = LayoutBody.parse(req.body);
        repo.reorder(order);
        // Dès qu'on a rangé soi-même niveaux ou pièces, l'accueil suit cet ordre (avant : les pièces chauffées d'abord).
        if (order.floors || order.rooms) deps.store.setSetting("layout.custom", true);
        return { floors: repo.floors(), rooms: repo.rooms() };
      }
      catch (err) { return fail(reply, err); }
    });

    app.post("/api/devices", async (req, reply) => {
      try {
        const b = NewDeviceBody.parse(req.body);
        const integ = integrationCatalog({ devices: registry.devices, zwaveMode: "zwave-js", weatherEnabled: false, ...deps.integrations }).find((i) => i.id === b.integration);
        if (b.integration === "wifi") return reply.code(409).send({ error: "Les appareils Wi-Fi s'ajoutent depuis la page Réseau, section Wi-Fi local : NeoHome interroge l'appareil avant de l'ajouter." });
        const manual = integ?.addMethods.find((m) => m.id === "manual");
        if (!manual?.available) return reply.code(409).send({ error: `L'ajout manuel n'est pas encore possible pour ${integ?.name ?? b.integration}.` });
        if (b.integration === "zwave" && (b.externalId === null || !/^\d{1,3}$/.test(b.externalId) || Number(b.externalId) < 2 || Number(b.externalId) > 232)) {
          return reply.code(400).send({ error: "Numéro de nœud Z-Wave invalide (2 à 232)" });
        }
        return reply.code(201).send(repo.add(b));
      } catch (err) { return fail(reply, err); }
    });
    app.patch<{ Params: { id: string } }>("/api/devices/:id", async (req, reply) => {
      try { return repo.update(req.params.id, PatchDeviceBody.parse(req.body)); }
      catch (err) { return fail(reply, err); }
    });
    app.delete<{ Params: { id: string } }>("/api/devices/:id", async (req, reply) => {
      try { repo.remove(req.params.id); return reply.code(204).send(); }
      catch (err) { return fail(reply, err); }
    });

    app.get("/api/registry/export", async (_req, reply) =>
      reply.type("text/yaml; charset=utf-8").header("content-disposition", 'attachment; filename="neohome-appareils.yaml"').send(repo.toYaml(registry.site)),
    );
  }

  app.get("/api/devices", async () => registry.devices.map((d) => deviceView(d, store, Date.now(), deps.commands)));

  app.get<{ Params: { id: string } }>("/api/devices/:id", async (req, reply) => {
    const device = registry.devices.find((d) => d.id === req.params.id);
    if (!device) return reply.code(404).send({ error: "Appareil inconnu" });
    return {
      ...deviceView(device, store, Date.now(), deps.commands),
      rawValues: device.nodeId === null ? [] : store.valuesForNode(device.nodeId),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { key?: string; range?: string } }>(
    "/api/devices/:id/history",
    async (req, reply) => {
      const device = registry.devices.find((d) => d.id === req.params.id);
      if (!device) return reply.code(404).send({ error: "Appareil inconnu" });
      const key = req.query.key ?? "temperature";
      const range = req.query.range && RANGES[req.query.range] ? req.query.range : "24h";
      const since = Date.now() - RANGES[range]!;
      const points = store.historyPoints(device.id, key, since);
      return {
        device: device.id,
        key,
        range,
        points: downsample(points, 400),
        daily: range === "24h" ? [] : dailyStats(points),
      };
    },
  );

  /** Volets : combien de fois il est monté et descendu, jour par jour, et ses dernières manœuvres. */
  app.get<{ Params: { id: string }; Querystring: { range?: string } }>("/api/devices/:id/moves", async (req, reply) => {
    const device = registry.devices.find((d) => d.id === req.params.id);
    if (!device) return reply.code(404).send({ error: "Appareil inconnu" });
    const range = req.query.range === "30d" ? "30d" : "7d";
    const now = Date.now();
    const since = now - RANGES[range]!;
    const before = store.lastPointBefore(device.id, "position", since);
    const points = [...(before ? [before] : []), ...store.historyPoints(device.id, "position", since)];
    return { device: device.id, range, ...coverMovesReport(points, { since, now, dayKey }) };
  });

  /* ----- Pilotage ----- */
  app.get("/api/control", async () => ({ enabled: deps.commands?.enabled ?? false }));

  app.get<{ Params: { id: string } }>("/api/devices/:id/actions", async (req, reply) => {
    const device = registry.devices.find((d) => d.id === req.params.id);
    if (!device) return reply.code(404).send({ error: "Appareil inconnu" });
    if (!deps.commands) return {};
    try { return await deps.commands.actions(device, true); } catch (err) { return reply.code(502).send({ error: (err as Error).message }); }
  });

  app.post<{ Params: { id: string } }>("/api/devices/:id/command", async (req, reply) => {
    if (!deps.commands) return reply.code(403).send({ error: "Pilotage indisponible" });
    try {
      const b = CommandBody.parse(req.body);
      const device = registry.devices.find((d) => d.id === req.params.id);
      // Couper l'alimentation d'un appareil critique (la chaudière) demande une confirmation explicite.
      if (b.action === "power" && b.value === false && device?.critical && !b.confirm) {
        return reply.code(428).send({ error: `Couper ${device.name} arrête tout le chauffage. Confirme pour continuer.` });
      }
      // Une porte qui se ferme peut blesser : chaque impulsion demande qu'on confirme que la voie est libre.
      if (b.action === "pulse" && !b.confirm) {
        return reply.code(428).send({ error: `Vérifie que personne ni rien n'est sous ${device?.name ?? "la porte"}, puis confirme.` });
      }
      const { confirm: _c, ...action } = b as typeof b & { confirm?: boolean };
      return await deps.commands.send(req.params.id, action);
    } catch (err) { return fail(reply, err); }
  });

  app.get<{ Querystring: { limit?: string } }>("/api/commands", async (req) => store.recentCommands(Math.min(Number(req.query.limit ?? 50) || 50, 500)));

  app.get("/api/extras", async () => {
    const { forecast: _f, ...rest } = store.extras();
    return rest;
  });

  /** Prévisions + ce qu'elles impliquent pour la maison. */
  app.get("/api/weather", async (_req, reply) => {
    const f = store.extras().forecast?.value as Forecast | undefined;
    if (!f) return reply.code(404).send({ error: "Pas encore de prévisions" });
    return { ...f, outlook: houseOutlook(f) };
  });

  app.get<{ Querystring: { range?: string } }>("/api/weather/history", async (req) => {
    const range = req.query.range && RANGES[req.query.range] ? req.query.range : "7d";
    const points = store.historyPoints("outside", "temperature", Date.now() - RANGES[range]!);
    return { range, points: downsample(points, 400), daily: range === "24h" ? [] : dailyStats(points) };
  });

  /** Ce qui sert à entretenir l'installation : état des nœuds, piles, fraîcheur, sources. */
  app.get("/api/maintenance", async () => {
    const assigned = new Set(registry.devices.map((d) => d.nodeId).filter((n): n is number => n !== null));
    return {
      mqtt: { connected: deps.mqttConnected(), ...ingest.stats },
      devices: registry.devices.map((d) => {
        const v = deviceView(d, store);
        return {
          id: d.id,
          name: d.name,
          kind: d.kind,
          nodeId: d.nodeId,
          status: v.status,
          lastSeen: v.lastSeen,
          battery: typeof v.readings.battery === "number" ? v.readings.battery : null,
          batteryAt: v.readingsAt.battery ?? null,
          sources: [...new Set(Object.values(v.sources))],
        };
      }),
      unassignedNodes: store.knownNodeIds().filter((id) => !assigned.has(id)),
    };
  });

  /* ----- Réseau Z-Wave : appairage et outils de nœud ----- */
  const zw = deps.zwaveAdmin;
  const nodeOwners = () => Object.fromEntries(registry.devices.filter((d) => d.nodeId !== null).map((d) => [d.nodeId, { id: d.id, name: d.name, room: d.room }]));
  const NodeParam = z.coerce.number().int().min(2).max(4000);

  app.get("/api/zwave/admin", async () => {
    // Pas de clé Z-Wave reliée à NeoHome : la page Réseau le dit, au lieu de parler d'un réglage coupé.
    if (!zw) return { mode: "none", enabled: false, connected: false, session: null, nodes: null, owners: {} };
    return { ...(zw.state() as Record<string, unknown>), owners: nodeOwners() };
  });
  app.post("/api/zwave/nodes/refresh", async (_req, reply) => {
    if (!zw) return reply.code(404).send({ error: "Administration Z-Wave absente" });
    try { return { at: Date.now(), nodes: await zw.nodes(), owners: nodeOwners() }; }
    catch (err) { return fail(reply, err); }
  });
  app.post("/api/zwave/inclusion/start", async (req, reply) => {
    if (!zw) return reply.code(404).send({ error: "Administration Z-Wave absente" });
    try {
      const b = z.object({ pin: z.string().trim().max(10).nullable().optional() }).parse(req.body ?? {});
      await zw.startInclusion(b.pin || null);
      return zw.state();
    } catch (err) { return fail(reply, err); }
  });
  app.post("/api/zwave/inclusion/pin", async (req, reply) => {
    if (!zw) return reply.code(404).send({ error: "Administration Z-Wave absente" });
    try { zw.setPin(z.object({ pin: z.string() }).parse(req.body).pin); return zw.state(); }
    catch (err) { return fail(reply, err); }
  });
  app.post("/api/zwave/exclusion/start", async (_req, reply) => {
    if (!zw) return reply.code(404).send({ error: "Administration Z-Wave absente" });
    try { await zw.startExclusion(); return zw.state(); }
    catch (err) { return fail(reply, err); }
  });
  app.post("/api/zwave/stop", async (_req, reply) => {
    if (!zw) return reply.code(404).send({ error: "Administration Z-Wave absente" });
    try { await zw.stop("Arrêtée"); return zw.state(); }
    catch (err) { return fail(reply, err); }
  });
  app.post<{ Params: { node: string } }>("/api/zwave/nodes/:node/ping", async (req, reply) => {
    if (!zw) return reply.code(404).send({ error: "Administration Z-Wave absente" });
    try {
      const node = NodeParam.parse(req.params.node);
      const started = Date.now();
      const alive = await zw.ping(node);
      // Une vanne qui répond est réveillée : on en profite pour lui demander sa température.
      const heater = registry.devices.find((d) => d.nodeId === node && (d.kind === "trv" || d.kind === "thermostat"));
      if (alive && heater && zw.refreshCC) void zw.refreshCC(node, 49).catch(() => {});
      return { node, alive, ms: Date.now() - started };
    } catch (err) { return fail(reply, err); }
  });
  /** Redemande à un nœud les valeurs d'une classe (ex. 49 = température, 128 = batterie). */
  app.post<{ Params: { node: string } }>("/api/zwave/nodes/:node/refresh", async (req, reply) => {
    if (!zw?.refreshCC) return reply.code(404).send({ error: "Relecture indisponible" });
    try {
      const node = NodeParam.parse(req.params.node);
      const { cc } = z.object({ cc: z.number().int().min(1).max(255) }).parse(req.body ?? {});
      const started = Date.now();
      await zw.refreshCC(node, cc);
      return { node, cc, ok: true, ms: Date.now() - started };
    } catch (err) { return fail(reply, err); }
  });
  app.post<{ Params: { node: string } }>("/api/zwave/nodes/:node/reinterview", async (req, reply) => {
    if (!zw) return reply.code(404).send({ error: "Administration Z-Wave absente" });
    try { const node = NodeParam.parse(req.params.node); await zw.reinterview(node); return { node, ok: true }; }
    catch (err) { return fail(reply, err); }
  });
  app.post<{ Params: { node: string } }>("/api/zwave/nodes/:node/remove-failed", async (req, reply) => {
    if (!zw) return reply.code(404).send({ error: "Administration Z-Wave absente" });
    try {
      const node = NodeParam.parse(req.params.node);
      const b = z.object({ confirm: z.boolean().optional() }).parse(req.body ?? {});
      if (!b.confirm) return reply.code(428).send({ error: `Confirme le retrait définitif du nœud ${node}` });
      await zw.removeFailed(node);
      return { node, removed: true };
    } catch (err) { return fail(reply, err); }
  });

  /** Nœuds vus sur MQTT mais absents du registre : sert à compléter devices.yaml. */
  app.get("/api/nodes/unassigned", async () => {
    const assigned = new Set(registry.devices.map((d) => d.nodeId).filter((n): n is number => n !== null));
    return store
      .knownNodeIds()
      .filter((id) => !assigned.has(id))
      .map((nodeId) => ({ nodeId, status: store.nodeStatus(nodeId)?.status ?? null, values: store.valuesForNode(nodeId).length }));
  });

  app.get<{ Querystring: { limit?: string } }>("/api/debug/topics", async (req) =>
    store.topicSummary(Math.min(Number(req.query.limit ?? 500) || 500, 5000)),
  );

  app.get<{ Querystring: { limit?: string } }>("/api/debug/raw", async (req) =>
    store.recentRaw(Math.min(Number(req.query.limit ?? 100) || 100, 1000)),
  );

  /** Flux temps réel (Server-Sent Events) : lectures d'appareils et valeurs Z-Wave. */
  app.get("/api/events", (req, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    reply.raw.write(": connecté\n\n");

    const onReading = (r: unknown) => reply.raw.write(`event: reading\ndata: ${JSON.stringify(r)}\n\n`);
    const onZwave = (msg: unknown) => reply.raw.write(`event: zwave\ndata: ${JSON.stringify(msg)}\n\n`);
    const ping = setInterval(() => reply.raw.write(": ping\n\n"), 25_000);
    ingest.on("reading", onReading);
    ingest.on("zwave", onZwave);

    req.raw.on("close", () => {
      clearInterval(ping);
      ingest.off("reading", onReading);
      ingest.off("zwave", onZwave);
    });
  });

  deps.extend?.(app);
  return app;
}
