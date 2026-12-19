import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import WebSocket from "ws";

/**
 * Borne de recharge simulée (point de charge OCPP 1.6J), pour les tests et pour essayer NeoHome sans matériel.
 * Se comporte comme une Witty Pro triphasée : un connecteur, compteur en Wh, 230 V par phase.
 *
 * Elle répond aux ordres du système central (RemoteStart/Stop, SetChargingProfile, ChangeAvailability,
 * Reset, GetConfiguration, ChangeConfiguration) et garde la trace de tout ce qu'elle a reçu (`received`).
 */
export interface SimulatorOptions {
  /** Adresse complète, identifiant compris : ws://127.0.0.1:3000/ocpp/borne */
  url: string;
  headers?: Record<string, string>;
  /** Courant maximal de la voiture (A par phase) : Tesla Model Y en AC = 16 A triphasé. */
  carMaxA?: number;
  phases?: 1 | 3;
  /** Pas de temps en temps réel (mode `run`) ; 0 = piloté à la main (tests). */
  tickMs?: number;
  vendor?: string;
  model?: string;
}

export class ChargePointSimulator extends EventEmitter<{ call: [string, Record<string, unknown>] }> {
  ws: WebSocket | null = null;
  /** Appels reçus du système central : [action, charge]. */
  readonly received: Array<[string, Record<string, unknown>]> = [];
  meterWh = 1_234_000;
  status = "Available";
  transactionId: number | null = null;
  limitA: number | null = null;
  available = true;
  plugged = false;
  readonly config: Record<string, string> = { HeartbeatInterval: "60", MeterValueSampleInterval: "30", MeterValuesSampledData: "Energy.Active.Import.Register,Power.Active.Import,Current.Import", NumberOfConnectors: "1", ChargeProfileMaxStackLevel: "8" };
  private pending = new Map<string, (v: [number, ...unknown[]]) => void>();
  private timer: NodeJS.Timeout | null = null;
  private lastTick = Date.now();

  constructor(private readonly opts: SimulatorOptions) {
    super();
  }

  get phases() {
    return this.opts.phases ?? 3;
  }

  /** Courant réellement tiré : celui de la voiture, borné par la limite de la borne. */
  get currentA(): number {
    if (this.status !== "Charging") return 0;
    const car = this.opts.carMaxA ?? 16;
    return this.limitA === null ? car : Math.min(car, this.limitA);
  }
  get powerW(): number {
    return Math.round(this.currentA * 230 * this.phases);
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.opts.url, ["ocpp1.6"], { headers: this.opts.headers });
      this.ws = ws;
      ws.once("open", () => resolve());
      ws.once("error", reject);
      ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.on("message", (data) => this.onMessage(data.toString()));
    });
  }

  private onMessage(text: string) {
    const msg = JSON.parse(text) as [number, string, ...unknown[]];
    if (msg[0] === 3 || msg[0] === 4) {
      const done = this.pending.get(msg[1]);
      this.pending.delete(msg[1]);
      done?.(msg as [number, ...unknown[]]);
      return;
    }
    if (msg[0] !== 2) return;
    const [, uid, action, payload] = msg as [number, string, string, Record<string, unknown>];
    this.received.push([action, payload]);
    const reply = (p: object) => this.ws?.send(JSON.stringify([3, uid, p]));
    switch (action) {
      case "RemoteStartTransaction":
        if (!this.available || !this.plugged || this.transactionId !== null) return reply({ status: "Rejected" });
        reply({ status: "Accepted" });
        void this.startTransaction(String(payload.idTag ?? "NEOHOME"));
        break;
      case "RemoteStopTransaction":
        if (payload.transactionId !== this.transactionId) return reply({ status: "Rejected" });
        reply({ status: "Accepted" });
        void this.stopTransaction("Remote");
        break;
      case "SetChargingProfile": {
        const prof = payload.csChargingProfiles as { chargingProfilePurpose?: string; chargingSchedule?: { chargingRateUnit?: string; chargingSchedulePeriod?: Array<{ limit: number }> } } | undefined;
        const period = prof?.chargingSchedule?.chargingSchedulePeriod?.[0];
        if (prof?.chargingProfilePurpose !== "TxDefaultProfile" || prof.chargingSchedule?.chargingRateUnit !== "A" || !period) return reply({ status: "Rejected" });
        this.limitA = period.limit;
        reply({ status: "Accepted" });
        break;
      }
      case "ChangeAvailability":
        this.available = payload.type === "Operative";
        reply({ status: "Accepted" });
        void this.statusNotification(this.available ? (this.plugged ? "Preparing" : "Available") : "Unavailable");
        break;
      case "Reset":
        reply({ status: "Accepted" });
        break;
      case "GetConfiguration": {
        const keys = (payload.key as string[] | undefined) ?? Object.keys(this.config);
        reply({ configurationKey: keys.filter((k) => k in this.config).map((k) => ({ key: k, readonly: false, value: this.config[k] })), unknownKey: keys.filter((k) => !(k in this.config)) });
        break;
      }
      case "ChangeConfiguration":
        this.config[String(payload.key)] = String(payload.value);
        reply({ status: "Accepted" });
        break;
      default:
        this.ws?.send(JSON.stringify([4, uid, "NotImplemented", `${action} non simulé`, {}]));
    }
    this.emit("call", action, payload);
  }

  /** Appel vers le système central ; renvoie sa réponse (ou lève son erreur). */
  call<T = Record<string, unknown>>(action: string, payload: object): Promise<T> {
    const uid = randomUUID();
    return new Promise<T>((resolve, reject) => {
      // m = [3, id, réponse] ou [4, id, code, texte, détails]
      this.pending.set(uid, (m) => (m[0] === 3 ? resolve(m[2] as T) : reject(new Error(`${String(m[2])}: ${String(m[3])}`))));
      this.ws!.send(JSON.stringify([2, uid, action, payload]));
    });
  }

  boot() {
    return this.call<{ status: string; interval: number; currentTime: string }>("BootNotification", { chargePointVendor: this.opts.vendor ?? "Hager", chargePointModel: this.opts.model ?? "XVL122SLM", chargePointSerialNumber: "SIM-0001", firmwareVersion: "sim-1.0" });
  }
  heartbeat() {
    return this.call<{ currentTime: string }>("Heartbeat", {});
  }
  statusNotification(status: string, connectorId = 1, errorCode = "NoError") {
    this.status = status;
    return this.call("StatusNotification", { connectorId, errorCode, status, timestamp: new Date().toISOString() });
  }
  authorize(idTag: string) {
    return this.call<{ idTagInfo: { status: string } }>("Authorize", { idTag });
  }

  /** Voiture branchée : la borne passe en « Preparing ». */
  async plugIn() {
    this.plugged = true;
    await this.statusNotification("Preparing");
  }
  async unplug() {
    if (this.transactionId !== null) await this.stopTransaction("EVDisconnected");
    this.plugged = false;
    await this.statusNotification("Available");
  }

  async startTransaction(idTag = "NEOHOME") {
    const r = await this.call<{ transactionId: number; idTagInfo: { status: string } }>("StartTransaction", { connectorId: 1, idTag, meterStart: this.meterWh, timestamp: new Date().toISOString() });
    if (r.idTagInfo.status !== "Accepted") return r;
    this.transactionId = r.transactionId;
    this.lastTick = Date.now();
    await this.statusNotification("Charging");
    return r;
  }

  async stopTransaction(reason = "Local") {
    if (this.transactionId === null) return null;
    const tx = this.transactionId;
    this.transactionId = null;
    const r = await this.call("StopTransaction", { transactionId: tx, meterStop: this.meterWh, timestamp: new Date().toISOString(), reason });
    await this.statusNotification(this.plugged ? "Finishing" : "Available");
    return r;
  }

  /** Fait avancer le compteur de `ms` à la puissance actuelle. */
  advance(ms: number) {
    this.meterWh += Math.round((this.powerW * ms) / 3600e3);
  }

  /** Relevé : énergie, puissance, courant par phase (format Witty / OCPP 1.6). */
  meterValues() {
    const a = this.currentA;
    const sampledValue = [
      { value: String(this.meterWh), context: "Sample.Periodic", measurand: "Energy.Active.Import.Register", location: "Outlet", unit: "Wh" },
      { value: String(this.powerW), context: "Sample.Periodic", measurand: "Power.Active.Import", location: "Outlet", unit: "W" },
      ...(["L1", "L2", "L3"] as const).slice(0, this.phases).map((phase) => ({ value: a.toFixed(1), context: "Sample.Periodic", measurand: "Current.Import", phase, location: "Outlet", unit: "A" })),
    ];
    return this.call("MeterValues", { connectorId: 1, ...(this.transactionId !== null ? { transactionId: this.transactionId } : {}), meterValue: [{ timestamp: new Date().toISOString(), sampledValue }] });
  }

  /** Démo : démarre, branche une voiture et envoie un relevé à chaque pas. */
  async run() {
    await this.connect();
    await this.boot();
    await this.statusNotification("Available");
    const tick = this.opts.tickMs ?? 30_000;
    this.timer = setInterval(() => {
      const now = Date.now();
      this.advance(now - this.lastTick);
      this.lastTick = now;
      void this.meterValues().catch(() => {});
    }, tick);
    this.timer.unref?.();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.ws?.close();
  }
}
