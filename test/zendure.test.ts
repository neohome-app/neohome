import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeHost, parseReport, readingsOf, writeBody, ZENDURE_DEVICE, ZendureClient, ZendureService } from "../src/energy/zendure.js";
import { startZendureSimulator, type ZendureSim } from "../src/energy/zendureSimulator.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";

// Relevé type d'un SolarFlow 800 Pro à deux modules (forme : https://github.com/Zendure/zenSDK/blob/main/docs/en_properties.md).
const fixture = JSON.parse(readFileSync(new URL("./fixtures/zendure-report.json", import.meta.url), "utf8")) as unknown;
const NOW = 1761645600_000 + 5_000;

let sim: ZendureSim | null = null;
afterEach(async () => {
  await sim?.close();
  sim = null;
});

describe("Zendure zenSDK (API locale)", () => {
  it("lit /properties/report : charge, solaire, maison, batterie, modules", () => {
    const s = parseReport(fixture, NOW);
    expect(s).toMatchObject({
      sn: "WOB1NHMAMXXXXX3",
      product: "solarFlow800Pro",
      time: 1761645600_000,
      soc: 64,
      solarW: 812,
      homeOutputW: 380,
      gridInputW: 0,
      batteryChargeW: 412,
      batteryDischargeW: 0,
      batteryW: 412,
      packCount: 2,
      inputLimitW: 800,
      outputLimitW: 380,
      acMode: 1,
      smartMode: 1,
      // 1000 et 100 : dixièmes de %
      socSetPct: 100,
      minSocPct: 10,
    });
    // maxTemp en 0,1 K : (2961 − 2731) / 10 = 23 °C ; batcur en complément à deux ÷ 10 : 65531 → −0,5 A
    expect(s.packs).toEqual([
      { sn: "CO4FHMEXXXXXX01", soc: 63, state: 1, powerW: 205, tempC: 23, currentA: 4.1 },
      { sn: "CO4FHMEXXXXXX02", soc: 65, state: 2, powerW: -12, tempC: 24.4, currentA: -0.5 },
    ]);
    expect(s.packTempMaxC).toBe(24.4);
    expect(readingsOf(s)).toEqual({ soc: 64, solarW: 812, homeOutputW: 380, gridInputW: 0, batteryW: 412, packCount: 2, packTempMaxC: 24.4, inputLimitW: 800, outputLimitW: 380, acMode: 1 });
  });

  it("garde l'heure de réception si l'horloge de l'appareil est fausse ; tolère un relevé incomplet", () => {
    const s = parseReport({ timestamp: 12, sn: "X", properties: { electricLevel: "71", packInputPower: 300 } }, NOW);
    expect(s).toMatchObject({ time: NOW, soc: 71, batteryW: -300, solarW: null, packCount: null, packs: [] });
  });

  it("écrit au format zenSDK : { sn, properties }", async () => {
    expect(writeBody("SN1", { outputLimit: 600 })).toEqual({ sn: "SN1", properties: { outputLimit: 600 } });
    expect(normalizeHost("192.168.1.60/")).toBe("http://192.168.1.60");
    const calls: Array<{ url: string; init?: { method?: string; body?: string } }> = [];
    const client = new ZendureClient("192.168.1.60", async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => (url.endsWith("/report") ? fixture : {}) };
    });
    expect(parseReport(await client.report(), NOW).soc).toBe(64);
    await client.write("SN1", { acMode: 2 });
    expect(calls.map((c) => c.url)).toEqual(["http://192.168.1.60/properties/report", "http://192.168.1.60/properties/write"]);
    expect(calls[1]!.init).toMatchObject({ method: "POST", body: '{"sn":"SN1","properties":{"acMode":2}}' });
    // L'appareil n'accepte pas plus de 512 octets
    await expect(client.write("SN1", Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`propriete${i}`, i])))).rejects.toMatchObject({ status: 400 });
    const down = new ZendureClient("10.0.0.9", async () => {
      throw new Error("ECONNREFUSED");
    });
    await expect(down.report()).rejects.toThrow(/HEMS/);
  });

  it("relève le simulateur, range les lectures de « batterie-maison » et règle les limites", async () => {
    sim = await startZendureSimulator();
    const store = new Store(":memory:");
    const ingest = new Ingest(store, "zwave", []);
    const added: string[] = [];
    const svc = new ZendureService({ hosts: [sim.host], record: (d, k, v, t) => ingest.recordReading(d, k, v, t, "zendure"), onNewBattery: (b) => added.push(`${b.deviceId} ${b.product}`) });
    expect(svc.enabled).toBe(true);
    await svc.poll();
    await svc.poll();
    expect(added).toEqual(["batterie-maison solarFlow800Pro"]);
    const r = Object.fromEntries(store.readingsFor(ZENDURE_DEVICE).map((x) => [x.key, x.value]));
    expect(r).toMatchObject({ soc: 55, solarW: 700, homeOutputW: 400, batteryW: 300, packCount: 2, acMode: 2 });
    expect(store.historyPoints(ZENDURE_DEVICE, "soc", 0).length).toBeGreaterThan(0);

    await svc.setOutputLimit(600.4);
    await svc.setInputLimit(-5);
    await svc.setAcMode("charge");
    await svc.setSmartMode(true);
    expect(sim.writes).toEqual([
      { sn: "WOB1NHMAMSIM001", properties: { outputLimit: 600 } },
      { sn: "WOB1NHMAMSIM001", properties: { inputLimit: 0 } },
      { sn: "WOB1NHMAMSIM001", properties: { acMode: 1 } },
      { sn: "WOB1NHMAMSIM001", properties: { smartMode: 1 } },
    ]);
    await svc.poll();
    expect(svc.summary()).toMatchObject({ enabled: true, batteries: [{ deviceId: "batterie-maison", ok: true, outputLimitW: 600, acMode: 1 }], totals: { soc: 55, solarW: 700 } });
  });

  it("plusieurs batteries : charge moyenne pondérée par le nombre de modules, erreurs gardées", async () => {
    sim = await startZendureSimulator();
    sim.properties.packNum = 3;
    sim.properties.electricLevel = 80;
    const svc = new ZendureService({ hosts: [sim.host, "127.0.0.1:1"], record: () => {} });
    await svc.poll();
    const s = svc.summary();
    expect(s.batteries.map((b) => [b.deviceId, b.ok])).toEqual([
      ["batterie-maison", true],
      ["batterie-maison-2", false],
    ]);
    expect(s.batteries[1]!.lastError).toMatch(/injoignable/);
    expect(s.totals.soc).toBe(80);
    await expect(svc.setOutputLimit(100, "batterie-maison-2")).rejects.toMatchObject({ status: 409 });
  });

  it("désactivé sans ZENDURE_HOSTS", async () => {
    const svc = new ZendureService({ hosts: [""], record: () => {} });
    expect(svc.enabled).toBe(false);
    expect(svc.summary()).toMatchObject({ enabled: false, batteries: [] });
    await expect(svc.setOutputLimit(100)).rejects.toMatchObject({ status: 404 });
  });
});
