import { randomUUID, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { parisDay } from "../energy/linky.js";
import type { Store } from "../store/db.js";

/**
 * Système central OCPP 1.6J (JSON sur WebSocket) pour la borne de recharge.
 *
 * La borne (Hager Witty Pro…) ouvre elle-même la connexion vers NeoHome :
 *   ws://<IP du Pi>:<port>/ocpp/<identifiant de la borne>   (sous-protocole « ocpp1.6 »)
 *
 * Trames OCPP-J : [2, id, action, charge] (appel), [3, id, charge] (réponse), [4, id, code, texte, détails] (erreur).
 *
 * Ce que fait NeoHome :
 *  - accepte la borne (BootNotification, intervalle de 60 s), répond aux Heartbeat ;
 *  - suit l'état de la prise (StatusNotification), autorise les badges (Authorize) ;
 *  - range chaque recharge en base (StartTransaction / StopTransaction, compteur en Wh) ;
 *  - enregistre puissance, énergie et courant par phase (MeterValues) comme lectures de l'appareil « borne »,
 *    donc avec historique et graphiques comme n'importe quel appareil ;
 *  - envoie à la demande : démarrer / arrêter, limiter le courant (SetChargingProfile, TxDefaultProfile en A),
 *    rendre disponible / indisponible, redémarrer, lire la configuration.
 *
 * Sécurité (facultative) : OCPP_TOKEN. La borne doit alors présenter ce jeton, au choix :
 *  - dans le chemin : ws://…/ocpp/<jeton>/<identifiant>  (fonctionne avec toutes les bornes, qui ajoutent leur identifiant à l'adresse) ;
 *  - en paramètre : ws://…/ocpp/<identifiant>?token=<jeton> ;
 *  - en authentification basique (profil de sécurité 1 d'OCPP 1.6) : utilisateur = identifiant, mot de passe = jeton.
 */

export const OCPP_SUBPROTOCOL = "ocpp1.6";
/** Badge utilisé quand NeoHome démarre lui-même la recharge. */
export const REMOTE_ID_TAG = "NEOHOME";
const ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

/* ---------- Types OCPP 1.6 utiles ---------- */

export type ConnectorStatus = "Available" | "Preparing" | "Charging" | "SuspendedEVSE" | "SuspendedEV" | "Finishing" | "Reserved" | "Unavailable" | "Faulted";

export const STATUS_FR: Record<string, string> = {
  Available: "Libre, aucune voiture branchée",
  Preparing: "Voiture branchée, prête",
  Charging: "En charge",
  SuspendedEV: "En pause côté voiture (pleine ou programmée)",
  SuspendedEVSE: "En pause côté borne (limite ou attente)",
  Finishing: "Recharge terminée, voiture encore branchée",
  Reserved: "Réservée",
  Unavailable: "Indisponible",
  Faulted: "En défaut",
};
/** États où une voiture est branchée. */
const PLUGGED = new Set(["Preparing", "Charging", "SuspendedEV", "SuspendedEVSE", "Finishing"]);

export interface SampledValue {
  value: string;
  context?: string;
  format?: string;
  measurand?: string;
  phase?: string;
  location?: string;
  unit?: string;
}
export interface MeterValue {
  timestamp: string;
  sampledValue: SampledValue[];
}

const SampledValueSchema = z
  .object({ value: z.union([z.string(), z.number()]).transform(String), context: z.string().optional(), format: z.string().optional(), measurand: z.string().optional(), phase: z.string().optional(), location: z.string().optional(), unit: z.string().optional() })
  .passthrough();
const MeterValueSchema = z.object({ timestamp: z.string(), sampledValue: z.array(SampledValueSchema) }).passthrough();

const Schemas = {
  BootNotification: z.object({ chargePointVendor: z.string(), chargePointModel: z.string(), chargePointSerialNumber: z.string().optional(), chargeBoxSerialNumber: z.string().optional(), firmwareVersion: z.string().optional(), meterType: z.string().optional(), meterSerialNumber: z.string().optional() }).passthrough(),
  Heartbeat: z.object({}).passthrough(),
  StatusNotification: z.object({ connectorId: z.number().int().min(0), errorCode: z.string(), status: z.string(), timestamp: z.string().optional(), info: z.string().optional(), vendorErrorCode: z.string().optional() }).passthrough(),
  Authorize: z.object({ idTag: z.string() }).passthrough(),
  StartTransaction: z.object({ connectorId: z.number().int().min(0), idTag: z.string(), meterStart: z.number(), timestamp: z.string(), reservationId: z.number().optional() }).passthrough(),
  StopTransaction: z.object({ transactionId: z.number().int(), meterStop: z.number(), timestamp: z.string(), idTag: z.string().optional(), reason: z.string().optional(), transactionData: z.array(MeterValueSchema).optional() }).passthrough(),
  MeterValues: z.object({ connectorId: z.number().int().min(0), transactionId: z.number().int().optional(), meterValue: z.array(MeterValueSchema) }).passthrough(),
  DataTransfer: z.object({ vendorId: z.string(), messageId: z.string().optional(), data: z.unknown().optional() }).passthrough(),
  FirmwareStatusNotification: z.object({ status: z.string() }).passthrough(),
  DiagnosticsStatusNotification: z.object({ status: z.string() }).passthrough(),
} as const;
type Action = keyof typeof Schemas;

/* ---------- Lecture des MeterValues ---------- */

export interface MeterSample {
  time: number;
  powerW?: number;
  energyWh?: number;
  /** Courant par phase (A), L1 / L2 / L3. */
  currents: { L1?: number; L2?: number; L3?: number };
  current?: number;
  voltages: { L1?: number; L2?: number; L3?: number };
  soc?: number;
}

const toNum = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const phaseOf = (p?: string) => p?.match(/^L([123])(?:-N)?$/)?.[1] as "1" | "2" | "3" | undefined;

/**
 * Convertit les relevés OCPP en mesures NeoHome (W, Wh, A, V).
 * La grandeur par défaut d'OCPP est l'index d'énergie (Energy.Active.Import.Register, en Wh).
 * Une puissance donnée seulement par phase est additionnée.
 */
export function parseMeterValues(values: MeterValue[], now = Date.now()): MeterSample[] {
  const out: MeterSample[] = [];
  for (const mv of values) {
    const t = Date.parse(mv.timestamp);
    // Horloge de la borne absente ou farfelue : on prend l'heure de réception.
    const time = Number.isFinite(t) && Math.abs(t - now) < 7 * 864e5 ? t : now;
    const s: MeterSample = { time, currents: {}, voltages: {} };
    let phasePower = 0;
    let phasePowerSeen = false;
    for (const sv of mv.sampledValue) {
      if (sv.format === "SignedData") continue;
      const raw = toNum(sv.value);
      if (raw === undefined) continue;
      const measurand = sv.measurand ?? "Energy.Active.Import.Register";
      const unit = (sv.unit ?? "").toLowerCase();
      const ph = phaseOf(sv.phase);
      switch (measurand) {
        case "Energy.Active.Import.Register":
          if (!sv.phase) s.energyWh = unit === "kwh" ? raw * 1000 : raw;
          break;
        case "Power.Active.Import": {
          const w = unit === "kw" ? raw * 1000 : raw;
          if (ph) {
            phasePower += w;
            phasePowerSeen = true;
          } else if (!sv.phase) s.powerW = w;
          break;
        }
        case "Current.Import":
          if (ph) s.currents[`L${ph}`] = raw;
          else if (!sv.phase) s.current = raw;
          break;
        case "Voltage":
          if (ph) s.voltages[`L${ph}`] = raw;
          break;
        case "SoC":
          s.soc = raw;
          break;
      }
    }
    if (s.powerW === undefined && phasePowerSeen) s.powerW = phasePower;
    out.push(s);
  }
  return out;
}

/* ---------- Ordres envoyés à la borne (formes exactes) ---------- */

/**
 * Limite de courant par défaut (TxDefaultProfile), en ampères par phase.
 * S'applique à la recharge en cours (sans profil propre) et aux suivantes. 0 A = pause.
 * Début du programme une minute dans le passé : une horloge de borne un peu en retard ne le repousse pas.
 */
export function txDefaultProfile(amps: number, opts: { phases?: 1 | 3; connectorId?: number; now?: number } = {}) {
  return {
    connectorId: opts.connectorId ?? 1,
    csChargingProfiles: {
      chargingProfileId: 1,
      stackLevel: 0,
      chargingProfilePurpose: "TxDefaultProfile" as const,
      chargingProfileKind: "Absolute" as const,
      chargingSchedule: {
        startSchedule: new Date((opts.now ?? Date.now()) - 60_000).toISOString(),
        chargingRateUnit: "A" as const,
        chargingSchedulePeriod: [{ startPeriod: 0, limit: Math.round(amps * 10) / 10, numberPhases: opts.phases ?? 3 }],
      },
    },
  };
}

export class OcppError extends Error {
  constructor(
    message: string,
    readonly status = 502,
    readonly code?: string,
  ) {
    super(message);
  }
}

/* ---------- Séances de recharge (SQLite) ---------- */

export interface EvSession {
  id: number;
  chargePoint: string;
  connector: number;
  idTag: string | null;
  startAt: number;
  stopAt: number | null;
  meterStartWh: number;
  meterStopWh: number | null;
  lastMeterWh: number | null;
  stopReason: string | null;
  /** Énergie de la séance (kWh), en cours ou terminée. */
  kWh: number;
}

type SessionRow = { id: number; charge_point: string; connector: number; id_tag: string | null; start_at: number; stop_at: number | null; meter_start: number; meter_stop: number | null; last_meter: number | null; stop_reason: string | null };
const toSession = (r: SessionRow): EvSession => {
  const end = r.meter_stop ?? r.last_meter ?? r.meter_start;
  return { id: r.id, chargePoint: r.charge_point, connector: r.connector, idTag: r.id_tag, startAt: r.start_at, stopAt: r.stop_at, meterStartWh: r.meter_start, meterStopWh: r.meter_stop, lastMeterWh: r.last_meter, stopReason: r.stop_reason, kWh: Math.max(0, Math.round(end - r.meter_start)) / 1000 };
};

/* ---------- État d'une borne ---------- */

export interface ChargerInfo {
  vendor: string;
  model: string;
  serial?: string;
  firmware?: string;
}
interface Charger {
  id: string;
  deviceId: string;
  ws: WebSocket | null;
  connectedAt: number | null;
  lastSeen: number | null;
  boot: ChargerInfo | null;
  connectors: Record<number, { status: string; errorCode: string; info?: string; at: number }>;
  meter: { powerW: number | null; energyWh: number | null; currents: { L1?: number; L2?: number; L3?: number }; at: number | null };
  limitA: number | null;
  config: Array<{ key: string; value?: string; readonly: boolean }> | null;
}
type Persisted = { deviceId: string; boot: ChargerInfo | null; lastSeen: number | null; limitA: number | null };

export interface ChargerView {
  id: string;
  deviceId: string;
  connected: boolean;
  connectedAt: number | null;
  lastSeen: number | null;
  info: ChargerInfo | null;
  status: string | null;
  statusText: string | null;
  errorCode: string | null;
  plugged: boolean;
  powerW: number | null;
  energyKWh: number | null;
  currents: { L1?: number; L2?: number; L3?: number };
  limitA: number | null;
  config: Array<{ key: string; value?: string; readonly: boolean }> | null;
}

export interface OcppDeps {
  store: Store;
  /** Enregistre une lecture (passe par Ingest : historique, scénarios, temps réel). */
  record: (deviceId: string, key: string, value: unknown, time: number) => void;
  /** Badges acceptés ; vide = tous. */
  idTags?: string[];
  /** Jeton partagé exigé de la borne (voir plus haut). */
  token?: string;
  /** Appelé à la première connexion d'une borne : l'ajouter au registre des appareils. */
  onNewCharger?: (c: { id: string; deviceId: string; info: ChargerInfo | null }) => void;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
  now?: () => number;
  /** Délai de réponse de la borne à un ordre (ms). */
  callTimeoutMs?: number;
  /** Lire la configuration de la borne juste après son démarrage (défaut : oui). */
  readConfigOnBoot?: boolean;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; action: string; chargerId: string };

export class OcppServer extends EventEmitter<{ change: [ChargerView] }> {
  readonly wss: WebSocketServer;
  private chargers = new Map<string, Charger>();
  private pending = new Map<string, Pending>();
  private readonly now: () => number;
  private readonly log: NonNullable<OcppDeps["log"]>;

  constructor(private readonly deps: OcppDeps) {
    super();
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log ?? (() => {});
    deps.store.db.exec(`
      -- Recharges de la voiture (OCPP) : un compteur en Wh au début et à la fin.
      CREATE TABLE IF NOT EXISTS ev_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        charge_point TEXT NOT NULL,
        connector INTEGER NOT NULL,
        id_tag TEXT,
        start_at INTEGER NOT NULL,
        stop_at INTEGER,
        meter_start INTEGER NOT NULL,
        meter_stop INTEGER,
        last_meter INTEGER,
        stop_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS ev_sessions_start ON ev_sessions(start_at);
    `);
    for (const [id, p] of Object.entries(deps.store.setting<Record<string, Persisted>>("ev.chargers", {}))) {
      this.chargers.set(id, { id, deviceId: p.deviceId, ws: null, connectedAt: null, lastSeen: p.lastSeen, boot: p.boot, connectors: {}, meter: { powerW: null, energyWh: null, currents: {}, at: null }, limitA: p.limitA, config: null });
    }
    this.wss = new WebSocketServer({
      noServer: true,
      // Le sous-protocole « ocpp1.6 » est choisi s'il est proposé ; une borne qui n'en propose aucun est tolérée.
      handleProtocols: (protocols) => (protocols.has(OCPP_SUBPROTOCOL) ? OCPP_SUBPROTOCOL : false),
    });
  }

  /* ----- Connexion ----- */

  /**
   * Branche le serveur OCPP sur un serveur HTTP (celui de Fastify, ou un port dédié avec `exclusive`).
   * Une demande de WebSocket hors /ocpp/ est refusée, sauf si un autre gestionnaire écoute aussi :
   * laissée en suspens, elle bloquerait l'arrêt du serveur.
   */
  attach(server: Server, opts: { exclusive?: boolean } = {}): void {
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (!this.handleUpgrade(req, socket, head) && (opts.exclusive || server.listenerCount("upgrade") <= 1)) reject(socket, 404, "Not Found");
    });
  }

  /** Traite une demande de WebSocket sur /ocpp/… ; renvoie false si le chemin ne concerne pas OCPP. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(req.url ?? "/", "http://neohome");
    const m = url.pathname.match(/^\/ocpp\/(?:([^/]+)\/)?([^/]+)\/?$/);
    if (!m) return false;
    let id: string;
    try {
      id = decodeURIComponent(m[2]!);
    } catch {
      reject(socket, 400, "Bad Request");
      return true;
    }
    if (!ID_RE.test(id)) {
      reject(socket, 400, "Bad Request");
      return true;
    }
    // Arrivée par un relais (Caddy, adresse publique) sans jeton configuré : n'importe qui sur internet
    // pourrait se faire passer pour la borne. Le jeton est alors obligatoire.
    if (!this.deps.token && (req.headers["x-forwarded-for"] || req.headers.forwarded)) {
      this.log("warn", `OCPP : « ${id} » refusée : connexion par un relais sans OCPP_TOKEN (voir docs/borne-ocpp.md)`);
      reject(socket, 403, "Forbidden");
      return true;
    }
    if (!this.authorized(req, m[1] ? decodeURIComponent(m[1]) : undefined, url.searchParams.get("token") ?? undefined)) {
      this.log("warn", `OCPP : borne « ${id} » refusée (jeton absent ou faux)`);
      reject(socket, 401, "Unauthorized", { "WWW-Authenticate": 'Basic realm="NeoHome OCPP"' });
      return true;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, id));
    return true;
  }

  private authorized(req: IncomingMessage, pathToken?: string, queryToken?: string): boolean {
    const token = this.deps.token;
    if (!token) return true;
    const candidates = [pathToken, queryToken];
    const auth = req.headers.authorization;
    if (auth?.startsWith("Basic ")) {
      const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
      candidates.push(decoded.slice(decoded.indexOf(":") + 1));
    }
    return candidates.some((c) => c !== undefined && safeEqual(c, token));
  }

  private charger(id: string): Charger {
    let c = this.chargers.get(id);
    if (!c) {
      const used = new Set([...this.chargers.values()].map((x) => x.deviceId));
      let deviceId = "borne";
      for (let i = 2; used.has(deviceId); i++) deviceId = `borne-${i}`;
      c = { id, deviceId, ws: null, connectedAt: null, lastSeen: null, boot: null, connectors: {}, meter: { powerW: null, energyWh: null, currents: {}, at: null }, limitA: null, config: null };
      this.chargers.set(id, c);
      this.persist();
      try {
        this.deps.onNewCharger?.({ id, deviceId, info: null });
      } catch (err) {
        this.log("warn", `OCPP : ajout de la borne au registre impossible (${(err as Error).message})`);
      }
    }
    return c;
  }

  private persist() {
    const out: Record<string, Persisted> = {};
    for (const c of this.chargers.values()) out[c.id] = { deviceId: c.deviceId, boot: c.boot, lastSeen: c.lastSeen, limitA: c.limitA };
    this.deps.store.setSetting("ev.chargers", out);
  }

  private onConnection(ws: WebSocket, id: string) {
    const c = this.charger(id);
    // Une borne qui se reconnecte remplace l'ancienne liaison.
    if (c.ws && c.ws !== ws) c.ws.terminate();
    c.ws = ws;
    c.connectedAt = this.now();
    c.lastSeen = this.now();
    this.persist();
    this.log("info", `OCPP : borne « ${id} » connectée${ws.protocol ? ` (${ws.protocol})` : " (sans sous-protocole)"}`);
    this.deps.record(c.deviceId, "online", true, this.now());
    this.changed(c);
    ws.on("message", (data) => {
      c.lastSeen = this.now();
      void this.onMessage(c, ws, data.toString());
    });
    ws.on("close", () => {
      if (c.ws !== ws) return;
      c.ws = null;
      this.persist();
      this.deps.record(c.deviceId, "online", false, this.now());
      for (const [key, p] of this.pending) {
        if (p.chargerId !== c.id) continue;
        clearTimeout(p.timer);
        this.pending.delete(key);
        p.reject(new OcppError("La borne s'est déconnectée", 503));
      }
      this.log("info", `OCPP : borne « ${id} » déconnectée`);
      this.changed(c);
    });
    ws.on("error", (err) => this.log("warn", `OCPP : ${id} : ${err.message}`));
  }

  private send(ws: WebSocket, frame: unknown[]) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
  }

  private async onMessage(c: Charger, ws: WebSocket, text: string) {
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      this.log("warn", `OCPP : trame illisible de ${c.id}`);
      return;
    }
    if (!Array.isArray(msg) || typeof msg[1] !== "string") return;
    const [type, uid] = msg as [number, string];
    if (type === 2) {
      const action = String(msg[2]);
      try {
        const result = this.handleCall(c, action, msg[3] ?? {});
        this.send(ws, [3, uid, result]);
      } catch (err) {
        const e = err as OcppError;
        this.send(ws, [4, uid, e.code ?? "InternalError", e.message.slice(0, 255), {}]);
      }
      if (action === "BootNotification" && this.deps.readConfigOnBoot !== false) {
        setTimeout(() => void this.getConfiguration(c.id).catch(() => {}), 1500).unref?.();
      }
      return;
    }
    const p = this.pending.get(uid);
    if (!p) return;
    this.pending.delete(uid);
    clearTimeout(p.timer);
    if (type === 3) p.resolve(msg[2] ?? {});
    else if (type === 4) p.reject(new OcppError(`La borne refuse ${p.action} : ${String(msg[2])}${msg[3] ? ` (${String(msg[3])})` : ""}`, 502, String(msg[2])));
  }

  private isAccepted(idTag: string) {
    const tags = this.deps.idTags?.filter(Boolean) ?? [];
    return !tags.length || idTag === REMOTE_ID_TAG || tags.some((t) => t.toLowerCase() === idTag.toLowerCase());
  }

  /** Réponse à un appel de la borne. */
  private handleCall(c: Charger, action: string, payload: unknown): object {
    if (!(action in Schemas)) throw new OcppError(`Action non prise en charge : ${action}`, 400, "NotImplemented");
    const parsed = Schemas[action as Action].safeParse(payload);
    if (!parsed.success) throw new OcppError(`Charge invalide pour ${action}`, 400, "FormationViolation");
    const now = this.now();
    const currentTime = new Date(now).toISOString();
    switch (action as Action) {
      case "BootNotification": {
        const b = parsed.data as z.infer<typeof Schemas.BootNotification>;
        const isNew = !c.boot;
        c.boot = { vendor: b.chargePointVendor, model: b.chargePointModel, serial: b.chargePointSerialNumber ?? b.chargeBoxSerialNumber, firmware: b.firmwareVersion };
        this.persist();
        if (isNew) {
          try {
            this.deps.onNewCharger?.({ id: c.id, deviceId: c.deviceId, info: c.boot });
          } catch {
            /* déjà signalé */
          }
        }
        this.log("info", `OCPP : ${c.id} démarre (${c.boot.vendor} ${c.boot.model}${c.boot.firmware ? `, logiciel ${c.boot.firmware}` : ""})`);
        this.changed(c);
        return { status: "Accepted", currentTime, interval: 60 };
      }
      case "Heartbeat":
        return { currentTime };
      case "StatusNotification": {
        const s = parsed.data as z.infer<typeof Schemas.StatusNotification>;
        const at = s.timestamp && Number.isFinite(Date.parse(s.timestamp)) ? Math.min(Date.parse(s.timestamp), now) : now;
        c.connectors[s.connectorId] = { status: s.status, errorCode: s.errorCode, info: s.info, at };
        // Le connecteur 0 décrit la borne entière ; le 1 est la prise de la Witty.
        if (s.connectorId === mainConnector(c)) {
          this.deps.record(c.deviceId, "status", s.status, now);
          this.deps.record(c.deviceId, "plugged", PLUGGED.has(s.status), now);
          if (s.status !== "Charging" && s.status !== "SuspendedEV" && s.status !== "SuspendedEVSE" && c.meter.powerW) {
            c.meter.powerW = 0;
            this.deps.record(c.deviceId, "powerW", 0, now);
          }
        }
        if (s.errorCode !== "NoError") this.log("warn", `OCPP : ${c.id} connecteur ${s.connectorId} : ${s.errorCode}${s.info ? ` (${s.info})` : ""}`);
        this.changed(c);
        return {};
      }
      case "Authorize": {
        const a = parsed.data as z.infer<typeof Schemas.Authorize>;
        return { idTagInfo: { status: this.isAccepted(a.idTag) ? "Accepted" : "Invalid" } };
      }
      case "StartTransaction": {
        const s = parsed.data as z.infer<typeof Schemas.StartTransaction>;
        const accepted = this.isAccepted(s.idTag);
        const t = Number.isFinite(Date.parse(s.timestamp)) ? Math.min(Date.parse(s.timestamp), now) : now;
        const db = this.deps.store.db;
        // Une séance restée ouverte (borne redémarrée sans StopTransaction) est close avec le dernier index connu.
        db.prepare("UPDATE ev_sessions SET stop_at = ?, meter_stop = COALESCE(last_meter, meter_start), stop_reason = 'Lost' WHERE charge_point = ? AND connector = ? AND stop_at IS NULL").run(t, c.id, s.connectorId);
        const id = Number(db.prepare("INSERT INTO ev_sessions (charge_point, connector, id_tag, start_at, meter_start, last_meter) VALUES (?, ?, ?, ?, ?, ?)").run(c.id, s.connectorId, s.idTag, t, Math.round(s.meterStart), Math.round(s.meterStart)).lastInsertRowid);
        this.deps.record(c.deviceId, "energyKWh", s.meterStart / 1000, t);
        this.deps.record(c.deviceId, "sessionKWh", 0, t);
        this.log("info", `OCPP : ${c.id} début de recharge n° ${id} (badge ${s.idTag})`);
        this.changed(c);
        return { transactionId: id, idTagInfo: { status: accepted ? "Accepted" : "Invalid" } };
      }
      case "StopTransaction": {
        const s = parsed.data as z.infer<typeof Schemas.StopTransaction>;
        const t = Number.isFinite(Date.parse(s.timestamp)) ? Math.min(Date.parse(s.timestamp), now) : now;
        if (s.transactionData?.length) this.ingestMeter(c, s.transactionData as MeterValue[], s.transactionId);
        const db = this.deps.store.db;
        const changes = db.prepare("UPDATE ev_sessions SET stop_at = ?, meter_stop = ?, last_meter = ?, stop_reason = ? WHERE id = ?").run(t, Math.round(s.meterStop), Math.round(s.meterStop), s.reason ?? "Local", s.transactionId).changes;
        if (!changes) this.log("warn", `OCPP : ${c.id} fin d'une recharge inconnue (n° ${s.transactionId})`);
        const session = this.session(s.transactionId);
        this.deps.record(c.deviceId, "energyKWh", s.meterStop / 1000, t);
        if (session) this.deps.record(c.deviceId, "sessionKWh", session.kWh, t);
        c.meter.powerW = 0;
        this.deps.record(c.deviceId, "powerW", 0, t);
        this.log("info", `OCPP : ${c.id} fin de recharge n° ${s.transactionId}${session ? ` : ${session.kWh.toLocaleString("fr-FR")} kWh` : ""}`);
        this.changed(c);
        return s.idTag ? { idTagInfo: { status: this.isAccepted(s.idTag) ? "Accepted" : "Invalid" } } : {};
      }
      case "MeterValues": {
        const m = parsed.data as z.infer<typeof Schemas.MeterValues>;
        this.ingestMeter(c, m.meterValue as MeterValue[], m.transactionId);
        this.changed(c);
        return {};
      }
      case "DataTransfer":
        return { status: "UnknownVendorId" };
      case "FirmwareStatusNotification":
      case "DiagnosticsStatusNotification":
        return {};
    }
  }

  private ingestMeter(c: Charger, values: MeterValue[], transactionId?: number) {
    const samples = parseMeterValues(values, this.now()).sort((a, b) => a.time - b.time);
    const db = this.deps.store.db;
    const open = transactionId !== undefined ? this.session(transactionId) : this.currentSession(c.id);
    for (const s of samples) {
      const rec = (key: string, v: number | undefined) => v !== undefined && this.deps.record(c.deviceId, key, Math.round(v * 1000) / 1000, s.time);
      if (s.powerW !== undefined) {
        c.meter.powerW = s.powerW;
        rec("powerW", s.powerW);
      }
      if (s.energyWh !== undefined) {
        c.meter.energyWh = s.energyWh;
        rec("energyKWh", s.energyWh / 1000);
        if (open && !open.stopAt) {
          db.prepare("UPDATE ev_sessions SET last_meter = ? WHERE id = ?").run(Math.round(s.energyWh), open.id);
          rec("sessionKWh", Math.max(0, s.energyWh - open.meterStartWh) / 1000);
        }
      }
      for (const ph of ["L1", "L2", "L3"] as const) {
        if (s.currents[ph] !== undefined) {
          c.meter.currents[ph] = s.currents[ph];
          rec(`current${ph}`, s.currents[ph]);
        }
        rec(`voltage${ph}`, s.voltages[ph]);
      }
      if (s.current !== undefined && s.currents.L1 === undefined) rec("currentL1", s.current);
      rec("carSoc", s.soc);
      c.meter.at = s.time;
    }
  }

  /* ----- Ordres vers la borne ----- */

  /** Envoie un appel à la borne et attend sa réponse. */
  call<T = Record<string, unknown>>(chargerId: string, action: string, payload: object): Promise<T> {
    const c = this.chargers.get(chargerId);
    if (!c?.ws || c.ws.readyState !== c.ws.OPEN) return Promise.reject(new OcppError("La borne n'est pas connectée à NeoHome", 409));
    const uid = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(uid);
        reject(new OcppError(`La borne ne répond pas (${action})`, 504));
      }, this.deps.callTimeoutMs ?? 30_000);
      this.pending.set(uid, { resolve: resolve as (v: unknown) => void, reject, timer, action, chargerId });
      this.send(c.ws!, [2, uid, action, payload]);
    });
  }

  private expectAccepted(r: { status?: unknown }, what: string) {
    if (r.status !== "Accepted") throw new OcppError(`La borne a refusé ${what} (${String(r.status ?? "sans réponse")})`, 409);
  }

  /** Démarre une recharge (la voiture doit être branchée). */
  async remoteStart(chargerId = this.defaultId(), opts: { idTag?: string; connectorId?: number } = {}) {
    const c = this.require(chargerId);
    const r = await this.call<{ status?: string }>(c.id, "RemoteStartTransaction", { connectorId: opts.connectorId ?? 1, idTag: opts.idTag ?? REMOTE_ID_TAG });
    this.expectAccepted(r, "de démarrer");
    return r;
  }

  /** Arrête la recharge en cours. */
  async remoteStop(chargerId = this.defaultId(), transactionId?: number) {
    const c = this.require(chargerId);
    const tx = transactionId ?? this.currentSession(c.id)?.id;
    if (tx === undefined) throw new OcppError("Aucune recharge en cours", 409);
    const r = await this.call<{ status?: string }>(c.id, "RemoteStopTransaction", { transactionId: tx });
    this.expectAccepted(r, "d'arrêter");
    return r;
  }

  /** Limite le courant de recharge (A par phase ; 0 = pause). */
  async setCurrentLimit(chargerId = this.defaultId(), amps: number, phases: 1 | 3 = 3) {
    const c = this.require(chargerId);
    if (!(amps === 0 || (amps >= 6 && amps <= 32))) throw new OcppError("Le courant doit être 0 (pause) ou entre 6 et 32 A", 400);
    let r = await this.call<{ status?: string }>(c.id, "SetChargingProfile", txDefaultProfile(amps, { phases, connectorId: 1, now: this.now() }));
    // Certaines bornes n'acceptent le profil par défaut que sur le connecteur 0 (toute la borne).
    if (r.status !== "Accepted") r = await this.call<{ status?: string }>(c.id, "SetChargingProfile", txDefaultProfile(amps, { phases, connectorId: 0, now: this.now() }));
    this.expectAccepted(r, "la limite de courant");
    c.limitA = amps;
    this.persist();
    this.deps.record(c.deviceId, "limitA", amps, this.now());
    this.changed(c);
    return r;
  }

  async changeAvailability(chargerId = this.defaultId(), available: boolean) {
    const r = await this.call<{ status?: string }>(this.require(chargerId).id, "ChangeAvailability", { connectorId: 0, type: available ? "Operative" : "Inoperative" });
    if (r.status !== "Accepted" && r.status !== "Scheduled") throw new OcppError(`La borne a refusé (${String(r.status)})`, 409);
    return r;
  }

  async reset(chargerId = this.defaultId(), type: "Soft" | "Hard" = "Soft") {
    const r = await this.call<{ status?: string }>(this.require(chargerId).id, "Reset", { type });
    this.expectAccepted(r, "de redémarrer");
    return r;
  }

  async getConfiguration(chargerId = this.defaultId(), keys?: string[]) {
    const c = this.require(chargerId);
    const r = await this.call<{ configurationKey?: Array<{ key: string; value?: string; readonly: boolean }>; unknownKey?: string[] }>(c.id, "GetConfiguration", keys?.length ? { key: keys } : {});
    if (!keys?.length) {
      c.config = r.configurationKey ?? [];
      this.changed(c);
    }
    return r;
  }

  async changeConfiguration(chargerId = this.defaultId(), key: string, value: string) {
    const r = await this.call<{ status?: string }>(this.require(chargerId).id, "ChangeConfiguration", { key, value });
    if (r.status !== "Accepted" && r.status !== "RebootRequired") throw new OcppError(`La borne a refusé le réglage ${key} (${String(r.status)})`, 409);
    return r;
  }

  /* ----- Lecture ----- */

  private require(id: string | undefined): Charger {
    const c = id ? this.chargers.get(id) : undefined;
    if (!c) throw new OcppError("Aucune borne n'a encore contacté NeoHome", 409);
    return c;
  }

  /** La borne par défaut : la connectée la plus récente, sinon la dernière vue. */
  defaultId(): string | undefined {
    const list = [...this.chargers.values()];
    return (list.filter((c) => c.ws).sort((a, b) => (b.connectedAt ?? 0) - (a.connectedAt ?? 0))[0] ?? list.sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0))[0])?.id;
  }

  view(id = this.defaultId()): ChargerView | null {
    const c = id ? this.chargers.get(id) : undefined;
    if (!c) return null;
    const conn = c.connectors[mainConnector(c)] ?? c.connectors[0];
    return {
      id: c.id,
      deviceId: c.deviceId,
      connected: Boolean(c.ws),
      connectedAt: c.connectedAt,
      lastSeen: c.lastSeen,
      info: c.boot,
      status: conn?.status ?? null,
      statusText: conn ? (STATUS_FR[conn.status] ?? conn.status) : null,
      errorCode: conn && conn.errorCode !== "NoError" ? conn.errorCode : null,
      plugged: conn ? PLUGGED.has(conn.status) : false,
      powerW: c.meter.powerW,
      energyKWh: c.meter.energyWh !== null ? c.meter.energyWh / 1000 : null,
      currents: { ...c.meter.currents },
      limitA: c.limitA,
      config: c.config,
    };
  }

  list(): ChargerView[] {
    return [...this.chargers.keys()].map((id) => this.view(id)!);
  }

  session(id: number): EvSession | null {
    const r = this.deps.store.db.prepare("SELECT * FROM ev_sessions WHERE id = ?").get(id) as SessionRow | undefined;
    return r ? toSession(r) : null;
  }

  currentSession(chargerId = this.defaultId()): EvSession | null {
    if (!chargerId) return null;
    const r = this.deps.store.db.prepare("SELECT * FROM ev_sessions WHERE charge_point = ? AND stop_at IS NULL ORDER BY id DESC LIMIT 1").get(chargerId) as SessionRow | undefined;
    return r ? toSession(r) : null;
  }

  sessions(limit = 10): EvSession[] {
    return (this.deps.store.db.prepare("SELECT * FROM ev_sessions ORDER BY id DESC LIMIT ?").all(limit) as SessionRow[]).map(toSession);
  }

  /** Énergie des recharges commencées ce mois-ci (heure de Paris), en kWh. */
  monthKWh(now = this.now()): number {
    const month = parisDay(now).slice(0, 7);
    const rows = this.deps.store.db.prepare("SELECT * FROM ev_sessions WHERE start_at >= ?").all(now - 32 * 864e5) as SessionRow[];
    return Math.round(rows.map(toSession).filter((s) => parisDay(s.startAt).startsWith(month)).reduce((a, s) => a + s.kWh, 0) * 1000) / 1000;
  }

  private changed(c: Charger) {
    const v = this.view(c.id);
    if (v) this.emit("change", v);
  }

  close(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new OcppError("NeoHome s'arrête", 503));
    }
    this.pending.clear();
    for (const c of this.chargers.values()) c.ws?.terminate();
    this.wss.close();
  }
}

/** Connecteur suivi : le 1 (la prise) dès qu'il est connu, sinon 0 (la borne). */
function mainConnector(c: Charger): number {
  return c.connectors[1] ? 1 : Object.keys(c.connectors).map(Number).filter((n) => n > 0).sort((a, b) => a - b)[0] ?? 0;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function reject(socket: Duplex, code: number, text: string, headers: Record<string, string> = {}) {
  const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  socket.write(`HTTP/1.1 ${code} ${text}\r\n${extra}Connection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}
