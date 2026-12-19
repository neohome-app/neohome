import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRegistry, readingsFor } from "../src/devices.js";
import { buildServer, dailyStats, downsample } from "../src/http/server.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";

function setup() {
  const store = new Store(":memory:");
  const registry = parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8"));
  const ingest = new Ingest(store, "zwave", registry.devices);
  return { store, ingest, registry };
}

describe("registre", () => {
  it("charge le registre de La Grange sans doublon", () => {
    const { registry } = setup();
    expect(registry.devices.filter((d) => d.kind === "trv")).toHaveLength(7);
    expect(registry.devices.find((d) => d.kind === "boiler-plug")?.critical).toBe(true);
    expect(registry.site).toMatchObject({ latitude: 45.777, longitude: 3.087, elevation: 410 });
  });

  it("refuse un nodeId en double", () => {
    const yaml = `site: {name: x}\ndevices:\n  - {id: a, name: A, kind: trv, room: r, nodeId: 2}\n  - {id: b, name: B, kind: trv, room: r, nodeId: 2}\n`;
    expect(() => parseRegistry(yaml)).toThrow(/nodeId en double/);
  });
});

describe("ingest → lectures", () => {
  it("construit les lectures d'une vanne et de la prise chaudière", () => {
    const { store, ingest } = setup();
    ingest.handle("zwave/nodeID_2/49/0/Air_temperature", '{"time":10,"value":19.5}', false);
    ingest.handle("zwave/nodeID_2/67/0/setpoint/1", '{"time":10,"value":20}', false);
    ingest.handle("zwave/nodeID_2/38/0/currentValue", '{"time":10,"value":42}', false);
    ingest.handle("zwave/nodeID_2/128/0/level", '{"time":10,"value":87}', false);
    ingest.handle("zwave/nodeID_11/37/0/currentValue", '{"time":10,"value":true}', false);
    ingest.handle("zwave/nodeID_11/50/0/value/66049", '{"time":10,"value":3.2}', false);

    expect(readingsFor("trv", store.valuesForNode(2))).toEqual({
      temperature: 19.5,
      setpoint: 20,
      valvePosition: 42,
      battery: 87,
    });
    expect(readingsFor("boiler-plug", store.valuesForNode(11))).toEqual({ on: true, powerW: 3.2 });
    expect(ingest.stats).toMatchObject({ received: 6, parsed: 6, unparsed: 0 });
    // Les lectures métier sont aussi alimentées, avec leur date.
    expect(store.readingsFor("trv-cuisine").find((r) => r.key === "temperature")).toMatchObject({ value: 19.5, time: 10, source: "zwave" });
  });

  it("Fibaro : température du capteur séparé (endpoint 2) et batterie du capteur", () => {
    const { store, ingest } = setup();
    ingest.handle("zwave/15/49/1/Air_temperature", '{"time":10,"value":24.5}', false); // tête, près du radiateur
    ingest.handle("zwave/15/49/2/Air_temperature", '{"time":10,"value":17.2}', false); // capteur dans la pièce
    ingest.handle("zwave/15/128/0/level", '{"time":10,"value":60}', false);
    ingest.handle("zwave/15/128/2/level", '{"time":10,"value":95}', false);
    const r = Object.fromEntries(store.readingsFor("trv-chambre-lucas").map((x) => [x.key, x.value]));
    expect(r).toMatchObject({ temperature: 17.2, battery: 60, sensorBattery: 95 });
  });

  it("n'écrase pas une valeur récente par une plus ancienne (messages retenus)", () => {
    const { store, ingest } = setup();
    ingest.handle("zwave/2/49/0/Air_temperature", '{"time":200,"value":21}', false);
    ingest.handle("zwave/2/49/0/Air_temperature", '{"time":100,"value":15}', true);
    expect(readingsFor("trv", store.valuesForNode(2)).temperature).toBe(21);
  });

  it("garde la lecture la plus récente entre deux sources", () => {
    const { store, ingest } = setup();
    ingest.recordReading("trv-salon", "temperature", 7.4, 1_000, "import");
    ingest.handle("zwave/3/49/0/Air_temperature", '{"time":2000,"value":8.1}', false);
    ingest.recordReading("trv-salon", "temperature", 7.0, 1_500, "import"); // plus ancien : ignoré
    const t = store.readingsFor("trv-salon").find((r) => r.key === "temperature");
    expect(t).toMatchObject({ value: 8.1, time: 2000, source: "zwave" });
    expect(store.historyPoints("trv-salon", "temperature", 0)).toEqual([
      [1000, 7.4],
      [1500, 7.0],
      [2000, 8.1],
    ]);
  });
});

describe("agrégats", () => {
  it("calcule min / max / moyenne par jour (heure de Paris)", () => {
    // Heure d'hiver depuis le 25/10/2026 : Paris = UTC+1.
    const d1 = Date.UTC(2026, 9, 25, 23, 30); // 26/10 00:30 à Paris
    const d2 = Date.UTC(2026, 9, 26, 12, 0);
    const d3 = Date.UTC(2026, 9, 26, 23, 30); // 27/10 00:30 à Paris
    expect(dailyStats([[d1, 4], [d2, 8], [d3, 6]])).toEqual([
      { day: "2026-10-26", min: 4, max: 8, avg: 6 },
      { day: "2026-10-27", min: 6, max: 6, avg: 6 },
    ]);
  });

  it("réduit une série trop longue", () => {
    const pts = Array.from({ length: 1000 }, (_, i) => [i * 1000, i % 10] as [number, number]);
    const out = downsample(pts, 100);
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out[0]![0]).toBeGreaterThanOrEqual(0);
  });
});

describe("API HTTP", () => {
  it("expose santé, appareils datés, historique et maintenance", async () => {
    const { store, ingest, registry } = setup();
    const now = Date.now();
    ingest.handle("zwave/nodeID_2/49/0/Air_temperature", JSON.stringify({ time: now - 1000, value: 19.5 }), false);
    ingest.handle("zwave/nodeID_14/49/0/Air_temperature", JSON.stringify({ time: now, value: 17 }), false);
    ingest.recordReading("trv-cuisine", "nodeStatus", "Alive", now - 500, "zwave");
    store.setExtra("outside", { temperature: 8.6 }, now);
    const app = buildServer({ registry, store, ingest, mqttConnected: () => true, writeEnabled: false, logLevel: "silent" });

    const health = await app.inject("/health");
    expect(health.json()).toMatchObject({ ok: true, mode: "listen-only", mqtt: { connected: true } });

    const cuisine = (await app.inject("/api/devices/trv-cuisine")).json();
    expect(cuisine).toMatchObject({ assigned: true, status: "Alive", readings: { temperature: 19.5 } });
    expect(cuisine.readingsAt.temperature).toBe(now - 1000);
    expect(cuisine.spark).toEqual([[now - 1000, 19.5]]);

    const hist = (await app.inject("/api/devices/trv-cuisine/history?range=7d")).json();
    expect(hist.points).toEqual([[now - 1000, 19.5]]);
    expect(hist.daily).toHaveLength(1);

    expect((await app.inject("/api/extras")).json()).toMatchObject({ outside: { value: { temperature: 8.6 } } });

    const maint = (await app.inject("/api/maintenance")).json();
    expect(maint.unassignedNodes).toEqual([14]);
    expect(maint.devices.find((d: { id: string }) => d.id === "trv-cuisine")).toMatchObject({ status: "Alive" });

    expect((await app.inject("/api/devices/nope")).statusCode).toBe(404);
    await app.close();
  });
});

describe("journal brut : photos de la passerelle Z-Wave", () => {
  const count = (store: Store, topic: string) => (store.db.prepare("SELECT COUNT(*) AS n FROM raw_events WHERE topic = ?").get(topic) as { n: number }).n;

  it("ne garde que la dernière réponse d'API et la dernière statistique, mais tout l'historique des valeurs", () => {
    const { store, ingest } = setup();
    const api = "zwave/_CLIENTS/ZWAVE_GATEWAY-maison/api/getNodes";
    const stats = "zwave/_EVENTS/ZWAVE_GATEWAY-maison/node/statistics_updated";
    const valueEvt = "zwave/_EVENTS/ZWAVE_GATEWAY-maison/node/node_value_updated";
    for (let i = 0; i < 3; i++) {
      ingest.handle(api, JSON.stringify({ success: true, result: [{ id: i }] }), false, 1000 + i);
      ingest.handle(stats, JSON.stringify({ data: [i] }), false, 1000 + i);
      ingest.handle(valueEvt, JSON.stringify({ data: [i] }), false, 1000 + i);
    }
    expect(count(store, api)).toBe(1);
    expect(count(store, stats)).toBe(1);
    expect(count(store, valueEvt)).toBe(3);
    const last = store.db.prepare("SELECT payload FROM raw_events WHERE topic = ?").get(api) as { payload: string };
    expect(JSON.parse(last.payload).result[0].id).toBe(2);
  });

  it("n'applique la règle qu'au préfixe Z-Wave", () => {
    const { store, ingest } = setup();
    ingest.handle("autre/_CLIENTS/x/api/getNodes", "{}", false, 1);
    ingest.handle("autre/_CLIENTS/x/api/getNodes", "{}", false, 2);
    expect(count(store, "autre/_CLIENTS/x/api/getNodes")).toBe(2);
  });
});
