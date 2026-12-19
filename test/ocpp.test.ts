import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { OcppServer, parseMeterValues, txDefaultProfile, type OcppDeps } from "../src/ev/ocpp.js";
import { ChargePointSimulator } from "../src/ev/simulator.js";
import { registerEvApi } from "../src/http/evApi.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function until(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("délai dépassé");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function setup(opts: Partial<OcppDeps> = {}) {
  const store = new Store(":memory:");
  const ingest = new Ingest(store, "zwave", []);
  const newChargers: string[] = [];
  const ocpp = new OcppServer({ store, record: (d, k, v, t) => ingest.recordReading(d, k, v, t, "ocpp"), readConfigOnBoot: false, callTimeoutMs: 2000, onNewCharger: (c) => newChargers.push(`${c.id}→${c.deviceId}`), ...opts });
  const server: Server = createServer();
  ocpp.attach(server, { exclusive: true });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(() => new Promise((r) => server.close(r)), () => ocpp.close());
  const sim = (path = "/ocpp/borne", headers?: Record<string, string>) => {
    const s = new ChargePointSimulator({ url: `ws://127.0.0.1:${port}${path}`, headers });
    cleanups.push(() => s.close());
    return s;
  };
  const reading = (key: string, device = "borne") => store.readingsFor(device).find((r) => r.key === key)?.value;
  return { store, ingest, ocpp, port, sim, reading, newChargers };
}

describe("OCPP 1.6J : système central", () => {
  it("accepte la borne (BootNotification, 60 s), répond aux Heartbeat et l'ajoute aux appareils", async () => {
    const { ocpp, sim, newChargers, reading } = await setup();
    const cp = sim();
    await cp.connect();
    expect(cp.ws!.protocol).toBe("ocpp1.6");
    const boot = await cp.boot();
    expect(boot.status).toBe("Accepted");
    expect(boot.interval).toBe(60);
    expect(Number.isFinite(Date.parse(boot.currentTime))).toBe(true);
    expect(Date.parse((await cp.heartbeat()).currentTime)).toBeGreaterThan(0);
    expect(newChargers).toContain("borne→borne");
    expect(ocpp.view()).toMatchObject({ id: "borne", deviceId: "borne", connected: true, info: { vendor: "Hager", model: "XVL122SLM", firmware: "sim-1.0" } });
    expect(reading("online")).toBe(true);
    await cp.statusNotification("Available");
    expect(ocpp.view()).toMatchObject({ status: "Available", plugged: false, statusText: expect.stringMatching(/Libre/) });
    cp.close();
    await until(() => !ocpp.view()!.connected);
    expect(reading("online")).toBe(false);
  });

  it("lit la configuration de la borne juste après son démarrage", async () => {
    const { ocpp, sim } = await setup({ readConfigOnBoot: true });
    const cp = sim();
    await cp.connect();
    await cp.boot();
    await until(() => ocpp.view()?.config !== null, 4000);
    expect(cp.received.find(([a]) => a === "GetConfiguration")?.[1]).toEqual({});
    expect(ocpp.view()!.config!.find((k) => k.key === "MeterValueSampleInterval")?.value).toBe("30");
  });

  it("suit une recharge complète : début, relevés, fin, énergie en kWh", async () => {
    const { ocpp, sim, reading, store } = await setup();
    const cp = sim();
    await cp.connect();
    await cp.boot();
    await cp.plugIn();
    expect(reading("plugged")).toBe(true);
    expect(reading("status")).toBe("Preparing");
    const start = await cp.startTransaction("BADGE-1");
    expect(start.idTagInfo.status).toBe("Accepted");
    expect(start.transactionId).toBeGreaterThan(0);
    expect(ocpp.currentSession()).toMatchObject({ id: start.transactionId, idTag: "BADGE-1", meterStartWh: 1_234_000, stopAt: null, kWh: 0 });
    expect(ocpp.view()!.status).toBe("Charging");

    // Une heure à 16 A × 3 phases × 230 V = 11,04 kWh
    cp.advance(3600e3);
    await cp.meterValues();
    expect(reading("powerW")).toBe(11040);
    expect(reading("currentL1")).toBe(16);
    expect(reading("currentL3")).toBe(16);
    expect(reading("energyKWh")).toBe(1245.04);
    expect(reading("sessionKWh")).toBe(11.04);
    expect(ocpp.currentSession()!.kWh).toBe(11.04);
    expect(store.historyPoints("borne", "powerW", 0).at(-1)?.[1]).toBe(11040); // historique → graphiques

    await cp.stopTransaction();
    const s = ocpp.session(start.transactionId)!;
    expect(s).toMatchObject({ meterStopWh: 1_245_040, stopReason: "Local", kWh: 11.04 });
    expect(s.stopAt).not.toBeNull();
    expect(ocpp.currentSession()).toBeNull();
    expect(reading("powerW")).toBe(0);
    expect(ocpp.view()!.status).toBe("Finishing");
    expect(ocpp.monthKWh()).toBe(11.04);
    expect(ocpp.sessions()).toHaveLength(1);
  });

  it("lit les MeterValues : unités, grandeur par défaut, puissance par phase", () => {
    const now = Date.parse("2026-10-28T12:00:00Z");
    const [a, b] = parseMeterValues(
      [
        { timestamp: "2026-10-28T11:59:30Z", sampledValue: [{ value: "1250.5", unit: "kWh", measurand: "Energy.Active.Import.Register" }, { value: "7.2", unit: "kW", measurand: "Power.Active.Import" }, { value: "10.4", measurand: "Current.Import", phase: "L2", unit: "A" }] },
        { timestamp: "pas une date", sampledValue: [{ value: "1250600" }, { value: "2300", measurand: "Power.Active.Import", phase: "L1-N" }, { value: "2310", measurand: "Power.Active.Import", phase: "L2-N" }, { value: "232", measurand: "Voltage", phase: "L3-N" }] },
      ],
      now,
    );
    expect(a).toMatchObject({ time: Date.parse("2026-10-28T11:59:30Z"), energyWh: 1_250_500, powerW: 7200, currents: { L2: 10.4 } });
    expect(b).toMatchObject({ time: now, energyWh: 1_250_600, powerW: 4610, voltages: { L3: 232 } });
  });

  it("autorise les badges configurés seulement (et celui de NeoHome)", async () => {
    const { sim } = await setup({ idTags: ["04A2B3C4"] });
    const cp = sim();
    await cp.connect();
    expect((await cp.authorize("04a2b3c4")).idTagInfo.status).toBe("Accepted");
    expect((await cp.authorize("INCONNU")).idTagInfo.status).toBe("Invalid");
    expect((await cp.authorize("NEOHOME")).idTagInfo.status).toBe("Accepted");
  });

  it("accepte tous les badges quand aucun n'est configuré", async () => {
    const { sim } = await setup();
    const cp = sim();
    await cp.connect();
    expect((await cp.authorize("N'IMPORTE-LEQUEL")).idTagInfo.status).toBe("Accepted");
  });

  it("démarre et arrête la recharge à distance", async () => {
    const { ocpp, sim } = await setup();
    const cp = sim();
    await cp.connect();
    await cp.boot();
    await expect(ocpp.remoteStart()).rejects.toMatchObject({ status: 409 }); // pas de voiture
    await cp.plugIn();
    await ocpp.remoteStart();
    expect(cp.received.at(-1)).toEqual(["RemoteStartTransaction", { connectorId: 1, idTag: "NEOHOME" }]);
    await until(() => ocpp.currentSession() !== null && ocpp.view()!.status === "Charging");
    const tx = ocpp.currentSession()!.id;
    cp.advance(30 * 60e3);
    await cp.meterValues();
    await ocpp.remoteStop();
    expect(cp.received.at(-1)).toEqual(["RemoteStopTransaction", { transactionId: tx }]);
    await until(() => ocpp.session(tx)!.stopAt !== null);
    expect(ocpp.session(tx)).toMatchObject({ stopReason: "Remote", kWh: 5.52 });
    await expect(ocpp.remoteStop()).rejects.toMatchObject({ status: 409 });
  });

  it("limite le courant avec un TxDefaultProfile en ampères", async () => {
    const now = Date.parse("2026-10-28T12:00:00Z");
    expect(txDefaultProfile(10, { now })).toEqual({
      connectorId: 1,
      csChargingProfiles: {
        chargingProfileId: 1,
        stackLevel: 0,
        chargingProfilePurpose: "TxDefaultProfile",
        chargingProfileKind: "Absolute",
        chargingSchedule: { startSchedule: "2026-10-28T11:59:00.000Z", chargingRateUnit: "A", chargingSchedulePeriod: [{ startPeriod: 0, limit: 10, numberPhases: 3 }] },
      },
    });
    expect(txDefaultProfile(0, { phases: 1, connectorId: 0, now }).csChargingProfiles.chargingSchedule.chargingSchedulePeriod).toEqual([{ startPeriod: 0, limit: 0, numberPhases: 1 }]);

    const { ocpp, sim, reading } = await setup();
    const cp = sim();
    await cp.connect();
    await cp.boot();
    await ocpp.setCurrentLimit(undefined, 10);
    const [action, payload] = cp.received.at(-1)!;
    expect(action).toBe("SetChargingProfile");
    expect(payload).toMatchObject({ connectorId: 1, csChargingProfiles: { chargingProfilePurpose: "TxDefaultProfile", chargingSchedule: { chargingRateUnit: "A", chargingSchedulePeriod: [{ startPeriod: 0, limit: 10, numberPhases: 3 }] } } });
    expect(cp.limitA).toBe(10);
    expect(ocpp.view()!.limitA).toBe(10);
    expect(reading("limitA")).toBe(10);
    await cp.plugIn();
    await cp.startTransaction();
    expect(cp.powerW).toBe(6900); // 10 A × 3 × 230 V
    await expect(ocpp.setCurrentLimit(undefined, 4)).rejects.toMatchObject({ status: 400 });
  });

  it("envoie ChangeAvailability, Reset et GetConfiguration", async () => {
    const { ocpp, sim } = await setup();
    const cp = sim();
    await cp.connect();
    await cp.boot();
    await ocpp.changeAvailability(undefined, false);
    expect(cp.received.at(-1)).toEqual(["ChangeAvailability", { connectorId: 0, type: "Inoperative" }]);
    await until(() => ocpp.view()!.status === "Unavailable");
    await ocpp.reset(undefined, "Soft");
    expect(cp.received.at(-1)).toEqual(["Reset", { type: "Soft" }]);
    const conf = await ocpp.getConfiguration(undefined, ["HeartbeatInterval", "Inconnue"]);
    expect(cp.received.at(-1)).toEqual(["GetConfiguration", { key: ["HeartbeatInterval", "Inconnue"] }]);
    expect(conf).toEqual({ configurationKey: [{ key: "HeartbeatInterval", readonly: false, value: "60" }], unknownKey: ["Inconnue"] });
  });

  it("répond NotImplemented à une action inconnue et refuse une borne déconnectée", async () => {
    const { ocpp, sim } = await setup();
    await expect(ocpp.remoteStart()).rejects.toMatchObject({ status: 409 });
    const cp = sim();
    await cp.connect();
    await expect(cp.call("ActionInventée", {})).rejects.toThrow(/NotImplemented/);
    await expect(cp.call("StartTransaction", { connectorId: 1 })).rejects.toThrow(/FormationViolation/);
  });

  it("exige le jeton OCPP_TOKEN : dans le chemin, en paramètre ou en authentification basique", async () => {
    const { sim, ocpp } = await setup({ token: "s3cret" });
    await expect(sim("/ocpp/borne").connect()).rejects.toThrow(/401/);
    await expect(sim("/ocpp/faux/borne").connect()).rejects.toThrow(/401/);
    await sim("/ocpp/s3cret/borne").connect();
    await sim("/ocpp/borne-q?token=s3cret").connect();
    await sim("/ocpp/borne-b", { Authorization: `Basic ${Buffer.from("borne-b:s3cret").toString("base64")}` }).connect();
    await until(() => ocpp.list().filter((c) => c.connected).length === 3);
    expect(ocpp.list().map((c) => c.deviceId).sort()).toEqual(["borne", "borne-2", "borne-3"]);
  });

  it("refuse une borne arrivée par un relais (adresse publique) quand aucun jeton n'est configuré", async () => {
    const { sim } = await setup();
    await expect(sim("/ocpp/borne", { "X-Forwarded-For": "203.0.113.7" }).connect()).rejects.toThrow(/403/);
    await sim("/ocpp/borne").connect();
  });

  it("se monte sur le serveur Fastify (/ocpp/:id) et sert l'API /api/ev", async () => {
    const store = new Store(":memory:");
    const ingest = new Ingest(store, "zwave", []);
    const ocpp = new OcppServer({ store, record: (d, k, v, t) => ingest.recordReading(d, k, v, t, "ocpp"), readConfigOnBoot: false });
    const app = Fastify();
    registerEvApi(app, { store, ocpp, ocppPort: 3081, tokenRequired: false });
    ocpp.attach(app.server);
    await app.listen({ port: 0, host: "127.0.0.1" });
    cleanups.push(() => app.close(), () => ocpp.close());
    const port = (app.server.address() as AddressInfo).port;

    let r = await app.inject({ method: "GET", url: "/api/ev" });
    expect(r.json()).toMatchObject({ charger: null, setup: { url: "ws://<IP du Pi>:3081/ocpp/borne" }, monthKWh: 0 });
    expect((await app.inject({ method: "POST", url: "/api/ev/start" })).statusCode).toBe(409);

    // Hors de /ocpp/ : refusé tout de suite (sinon la connexion resterait pendante).
    const other = new WebSocket(`ws://127.0.0.1:${port}/autre`);
    const refused = await new Promise<number>((resolve) => {
      other.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      other.on("error", () => resolve(-1));
    });
    expect(refused).toBe(404);

    const cp = new ChargePointSimulator({ url: `ws://127.0.0.1:${port}/ocpp/borne` });
    cleanups.push(() => cp.close());
    await cp.connect();
    await cp.boot();
    await cp.plugIn();
    expect((await app.inject({ method: "POST", url: "/api/ev/limit", payload: { amps: 4 } })).statusCode).toBe(400);
    r = await app.inject({ method: "POST", url: "/api/ev/limit", payload: { amps: 8 } });
    expect(r.statusCode).toBe(200);
    expect(cp.limitA).toBe(8);
    r = await app.inject({ method: "POST", url: "/api/ev/start" });
    expect(r.statusCode).toBe(200);
    await until(() => ocpp.currentSession() !== null && ocpp.view()!.status === "Charging");
    r = await app.inject({ method: "GET", url: "/api/ev" });
    const body = r.json();
    expect(body.charger).toMatchObject({ connected: true, status: "Charging", limitA: 8 });
    expect(body.session).toMatchObject({ idTag: "NEOHOME" });
    expect(body.advice.automatic).toBe(false);
    r = await app.inject({ method: "GET", url: "/api/ev/advice" });
    expect(r.json().advice).toMatchObject({ action: "pause" }); // pas de mesure du surplus aujourd'hui
    expect((await app.inject({ method: "PUT", url: "/api/ev/settings", payload: { mode: "night", minA: 6, maxA: 16, phases: 3, batteryFirstUntilSoc: 90, subscriptionKva: 9 } })).json().settings.mode).toBe("night");
    expect((await app.inject({ method: "GET", url: "/api/zendure" })).json()).toEqual({ enabled: false, batteries: [], totals: null });
    r = await app.inject({ method: "POST", url: "/api/ev/stop" });
    expect(r.statusCode).toBe(200);
  });
});
