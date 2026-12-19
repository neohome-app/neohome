import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CommandService } from "../src/commands/service.js";
import { TRV_SETPOINT, type Action, type ActionSet, type CommandBackend } from "../src/commands/types.js";
import { parseRegistry, type Device } from "../src/devices.js";
import { openHome } from "../src/home.js";
import { buildServer } from "../src/http/server.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";

/**
 * Moteur d'ordres factice : ce que chaque appareil de La Grange sait faire en Z-Wave.
 * Têtes Spirit : consigne 8-28 °C et quatre modes ; têtes Fibaro : 10-30 °C, confort ou hors-gel ;
 * prises : marche / arrêt ; répéteur : rien.
 */
class FakeZwave implements CommandBackend {
  readonly id = "zwave";
  readonly sent: Array<[string, Action]> = [];
  async actionsFor(d: Device): Promise<ActionSet> {
    if (d.kind === "trv") return /fibaro/i.test(d.model ?? "") ? { setpoint: { min: 10, max: 30, step: 0.5 }, modes: ["heat", "off"] } : { setpoint: { ...TRV_SETPOINT }, modes: ["heat", "eco", "boost", "off"] };
    if (d.kind === "plug" || d.kind === "boiler-plug") return { power: true };
    return {};
  }
  async send(d: Device, a: Action): Promise<void> {
    this.sent.push([d.id, a]);
  }
}

function setup(opts: { enabled?: boolean; dead?: string[] } = {}) {
  const store = new Store(":memory:");
  const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
  const ingest = new Ingest(store, "zwave", home.devices);
  for (const id of opts.dead ?? []) ingest.recordReading(id, "nodeStatus", "Dead", 1, "zwave");
  const zwave = new FakeZwave();
  const resynced: string[] = [];
  const commands = new CommandService(store, [zwave], {
    enabled: opts.enabled ?? true,
    getDevice: (id) => home.repo.get(id),
    listDevices: () => home.devices,
    getStatus: (id) => (store.readingsFor(id).find((r) => r.key === "nodeStatus")?.value as string) ?? null,
    afterSend: (d) => resynced.push(d.id),
    minIntervalMs: 0,
    sceneDelayMs: 0,
  });
  const app = buildServer({ registry: home, store, ingest, mqttConnected: () => true, writeEnabled: false, logLevel: "silent", repo: home.repo, commands });
  const executed = () => zwave.sent.map(([id, a]) => [id, a.action, a.value]);
  return { store, home, commands, app, executed, resynced };
}

const post = (url: string, body: unknown) => ({ method: "POST" as const, url, payload: JSON.stringify(body), headers: { "content-type": "application/json" } });

describe("service de commandes", () => {
  it("annonce les actions de chaque appareil", async () => {
    const { commands, home } = setup();
    expect(await commands.actions(home.repo.get("trv-cuisine")!)).toEqual({ setpoint: { min: 8, max: 28, step: 0.5 }, modes: ["heat", "eco", "boost", "off"] });
    // Fibaro : 10-30 °C, Confort / Hors-gel (« Mode-Auto » = mode 1).
    expect(await commands.actions(home.repo.get("trv-chambre-lucas")!)).toEqual({ setpoint: { min: 10, max: 30, step: 0.5 }, modes: ["heat", "off"] });
    expect(await commands.actions(home.repo.get("plug-chaudiere")!)).toEqual({ power: true });
    expect(await commands.actions(home.repo.get("repeater-couloir-rdc")!)).toEqual({});
  });

  it("envoie une consigne arrondie au demi-degré, journalise et relit", async () => {
    const { commands, executed, store, resynced } = setup();
    const r = await commands.send("trv-salon", { action: "setpoint", value: 19.3 });
    expect(r.action).toEqual({ action: "setpoint", value: 19.5 });
    expect(executed()).toEqual([["trv-salon", "setpoint", 19.5]]);
    expect(resynced).toEqual(["trv-salon"]);
    expect(store.recentCommands()[0]).toMatchObject({ deviceId: "trv-salon", action: "setpoint", status: "ok", backend: "zwave" });
  });

  it("refuse hors bornes, mode absent, vanne morte, pilotage coupé", async () => {
    const { commands, executed, store } = setup({ dead: ["trv-chambre-lea"] });
    await expect(commands.send("trv-salon", { action: "setpoint", value: 35 })).rejects.toThrow(/hors limites/);
    await expect(commands.send("trv-chambre-lucas", { action: "mode", value: "eco" })).rejects.toThrow(/non disponible/);
    await expect(commands.send("trv-chambre-lucas", { action: "setpoint", value: 8 })).rejects.toThrow(/10 à 30/);
    await expect(commands.send("trv-chambre-lea", { action: "setpoint", value: 18 })).rejects.toThrow(/ne répond pas/);
    await expect(commands.send("repeater-couloir-rdc", { action: "power", value: true })).rejects.toThrow();
    expect(executed()).toEqual([]);
    expect(store.recentCommands().every((c) => c.status === "refused")).toBe(true);

    const off = setup({ enabled: false });
    await expect(off.commands.send("trv-salon", { action: "setpoint", value: 19 })).rejects.toThrow(/désactivé/);
    expect(off.executed()).toEqual([]);
  });

  it("applique une scène aux vannes joignables et saute les autres", async () => {
    const { commands, executed } = setup({ dead: ["trv-chambre-lucas", "trv-chambre-lea", "trv-sous-sol-couloir"] });
    const r = await commands.applyScene("confort");
    expect(r.applied.map((a) => a.device)).toEqual(["trv-cuisine", "trv-salon", "trv-entree", "trv-chambre-rdc"]);
    expect(r.skipped.map((a) => a.device)).toEqual(["trv-sous-sol-couloir", "trv-chambre-lucas", "trv-chambre-lea"]);
    expect(r.failed).toEqual([]);
    // Pour chaque vanne : mode chauffe puis consigne 19.
    expect(executed()).toEqual(["trv-cuisine", "trv-salon", "trv-entree", "trv-chambre-rdc"].flatMap((id) => [[id, "mode", "heat"], [id, "setpoint", 19]]));
  });
});

describe("scènes et modèles", () => {
  it("hors-gel : consigne 8 °C sur les Spirit, mode arrêt (hors-gel) sur les Fibaro", async () => {
    const { commands, executed } = setup({ dead: ["trv-cuisine", "trv-salon", "trv-entree", "trv-chambre-rdc", "trv-sous-sol-couloir", "trv-chambre-lea"] });
    const r = await commands.applyScene("horsgel");
    expect(r.applied.map((a) => a.device)).toEqual(["trv-chambre-lucas"]);
    // Lucas (Fibaro) : mode arrêt (hors-gel) seulement, pas de consigne à 8.
    expect(executed()).toEqual([["trv-chambre-lucas", "mode", "off"]]);
  });
});

describe("API de pilotage", () => {
  it("expose les contrôles et exige une confirmation pour couper la chaudière", async () => {
    const { app, commands, executed } = setup();
    await commands.prefetch();
    const devices = (await app.inject("/api/devices")).json() as Array<{ id: string; controls: Record<string, unknown> }>;
    expect(devices.find((d) => d.id === "trv-salon")?.controls).toHaveProperty("setpoint");
    expect(devices.find((d) => d.id === "plug-chaudiere")?.controls).toEqual({ power: true });

    const noConfirm = await app.inject(post("/api/devices/plug-chaudiere/command", { action: "power", value: false }));
    expect(noConfirm.statusCode).toBe(428);
    expect(executed()).toEqual([]);
    const confirmed = await app.inject(post("/api/devices/plug-chaudiere/command", { action: "power", value: false, confirm: true }));
    expect(confirmed.statusCode).toBe(200);
    expect(executed()).toEqual([["plug-chaudiere", "power", false]]);

    const bad = await app.inject(post("/api/devices/trv-salon/command", { action: "valve", value: 99 }));
    expect(bad.statusCode).toBe(400);
    expect((await app.inject("/api/commands")).json().length).toBeGreaterThan(0);
    expect((await app.inject("/api/control")).json()).toMatchObject({ enabled: true });
    await app.close();
  });
});
