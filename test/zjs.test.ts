import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { parseRegistry } from "../src/devices.js";
import { discoverEntities } from "../src/entities/discover.js";
import { openHome } from "../src/home.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";
import { ZjsClient } from "../src/zwave/zjs/client.js";
import { ZwaveNetwork } from "../src/zwave/zjs/network.js";
import { startSimulator, type Simulator } from "../src/zwave/zjs/simulator.js";

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("délai dépassé");
    await new Promise((r) => setTimeout(r, 10));
  }
};

let sim: Simulator | null = null;
let client: ZjsClient | null = null;
afterEach(async () => {
  client?.close();
  await sim?.close();
  sim = null;
  client = null;
});

async function setup() {
  sim = await startSimulator({ tickMs: 0, inclusionDelayMs: 30 });
  const store = new Store(":memory:");
  const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
  const ingest = new Ingest(store, "zwave", home.devices);
  client = new ZjsClient({ url: sim.url, reconnectMs: 50 });
  const net = new ZwaveNetwork(client, { store, ingest, devices: () => home.devices, refreshMinMs: 0 });
  client.start();
  await until(() => client!.connected);
  return { store, home, net, sim: sim!, client: client! };
}

const reading = (store: Store, id: string, key: string) => store.readingsFor(id).find((r) => r.key === key)?.value;

describe("Z-Wave JS en direct (simulateur)", () => {
  it("découvre les entités et choisit les bonnes par défaut", async () => {
    const { store } = await setup();
    const cuisine = store.entities("trv-cuisine");
    const on = cuisine.filter((e) => e.enabled).map((e) => e.key);
    expect(on).toEqual(expect.arrayContaining(["temperature", "setpoint", "mode", "valvePosition", "battery"]));
    expect(cuisine.find((e) => e.key.startsWith("zw:112"))?.enabled).toBe(false); // paramètres masqués
    const plug = store.entities("plug-chaudiere").filter((e) => e.enabled).map((e) => e.key);
    expect(plug).toEqual(expect.arrayContaining(["on", "powerW", "energyKWh"]));
    expect(plug).not.toContain("voltage");
  });

  it("reçoit les valeurs en temps réel", async () => {
    const { store, sim } = await setup();
    sim.nodes.get(2)!.values.find((v) => v.commandClass === 67)!.value = 22; // demande de chauffe
    for (let i = 0; i < 4; i++) sim.step();
    await until(() => typeof reading(store, "plug-chaudiere", "powerW") === "number");
    await until(() => typeof reading(store, "trv-cuisine", "temperature") === "number");
    expect(reading(store, "trv-cuisine", "nodeStatus")).toBe("Alive");
  });

  it("pilote directement : consigne, mode, prise", async () => {
    const { store, home, net } = await setup();
    const cuisine = home.repo.get("trv-cuisine")!;
    expect(await net.actionsFor(cuisine)).toEqual({ setpoint: { min: 8, max: 28, step: 0.5 }, modes: ["heat", "eco", "boost", "off"] });
    await net.send(cuisine, { action: "setpoint", value: 20.5 });
    await until(() => reading(store, "trv-cuisine", "setpoint") === 20.5);
    await net.send(cuisine, { action: "mode", value: "eco" });
    await until(() => reading(store, "trv-cuisine", "mode") === 11);
    const plug = home.repo.get("plug-chaudiere")!;
    await net.send(plug, { action: "power", value: false });
    await until(() => reading(store, "plug-chaudiere", "on") === false);
  });

  it("prise Fibaro : la puissance envoyée par le capteur « Power » remplit la puissance de la prise", async () => {
    const { store, sim, client } = await setup();
    // Prise adoptée sur le compteur (Meter) ; l'appareil, lui, envoie ses watts par le capteur multiniveau.
    const node = sim.nodes.get(11)!;
    node.values.push({ commandClass: 49, endpoint: 0, property: "Power", propertyName: "Power", value: 0, metadata: { type: "number", label: "Power", unit: "W", readable: true, writeable: false } } as never);
    expect(store.entities("plug-chaudiere").find((e) => e.key === "powerW")?.ref).toMatchObject({ valueId: { commandClass: 50 } });
    client.emit("value", { nodeId: 11, value: { commandClass: 49, endpoint: 0, property: "Power", value: 10.5, metadata: { type: "number", unit: "W" } }, time: Date.now() });
    await until(() => reading(store, "plug-chaudiere", "powerW") === 10.5);
    // Une autre valeur du capteur (température) ne touche pas à la puissance.
    client.emit("value", { nodeId: 11, value: { commandClass: 49, endpoint: 0, property: "Air temperature", value: 30, metadata: { type: "number", unit: "°C" } }, time: Date.now() });
    await new Promise((r) => setTimeout(r, 30));
    expect(reading(store, "plug-chaudiere", "powerW")).toBe(10.5);
  });

  it("un nœud qui n'est plus sur la clé est oublié : au démarrage, et quand il est retiré", async () => {
    // Deux restes d'essais d'inclusion, gardés en mémoire d'une session précédente, dont un « hors service ».
    sim = await startSimulator({ tickMs: 0, inclusionDelayMs: 30 });
    const store = new Store(":memory:");
    const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
    store.upsertNodeStatus(210, "Dead", 1);
    store.upsertNodeStatus(211, "Dead", 1);
    store.upsertValue({ kind: "value", nodeId: 211, nodeRef: "211", commandClass: 49, commandClassRaw: "49", endpoint: 0, property: "Air temperature", propertyKey: "", value: 20, time: 1 } as Parameters<Store["upsertValue"]>[0]);
    // Un appareil de la maison dont le nœud a disparu de la clé, lui, doit rester signalé.
    const orphan = home.devices.find((d) => d.id === "trv-cuisine")!;
    sim.nodes.delete(orphan.nodeId!);
    store.upsertNodeStatus(orphan.nodeId!, "Dead", 1);
    const ingest = new Ingest(store, "zwave", home.devices);
    client = new ZjsClient({ url: sim.url, reconnectMs: 50 });
    // Un nœud de la clé qui ne porte aucun appareil de la maison (appareil inclus, pas encore adopté).
    const loose = home.devices.find((d) => d.nodeId !== null && !["trv-cuisine", "plug-chaudiere"].includes(d.id))!;
    new ZwaveNetwork(client, { store, ingest, devices: () => home.devices.filter((d) => d !== loose), refreshMinMs: 0 });
    client.start();
    const plug = home.devices.find((d) => d.id === "plug-chaudiere")!.nodeId!;
    await until(() => client!.connected && store.nodeStatus(plug)?.status === "Alive");
    expect(store.knownNodeIds()).not.toContain(210);
    expect(store.knownNodeIds()).not.toContain(211);
    expect(store.nodeStatus(orphan.nodeId!)).toEqual({ status: "Dead", time: 1 });
    expect(store.knownNodeIds()).toContain(plug);
    // Retrait d'un nœud en panne pendant que NeoHome tourne : oublié aussitôt.
    const victim = loose.nodeId!;
    await until(() => store.knownNodeIds().includes(victim));
    sim.nodes.get(victim)!.status = 3;
    await client.command("controller.remove_failed_node", { nodeId: victim }, 5000);
    await until(() => !store.knownNodeIds().includes(victim));
  });

  it("lit à la demande", async () => {
    const { home, net } = await setup();
    const r = await net.refresh(home.repo.get("trv-salon")!);
    expect(r.refreshed).toEqual(expect.arrayContaining(["temperature", "setpoint"]));
  });

  it("lecture ciblée : seule la température est redemandée, sans bloquer la lecture complète suivante", async () => {
    sim = await startSimulator({ tickMs: 0, inclusionDelayMs: 30 });
    const store = new Store(":memory:");
    const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
    client = new ZjsClient({ url: sim.url, reconnectMs: 50 });
    // Limite d'une lecture par minute en service, comme en production.
    const net = new ZwaveNetwork(client, { store, ingest: new Ingest(store, "zwave", home.devices), devices: () => home.devices });
    client.start();
    await until(() => client!.connected);
    const salon = home.repo.get("trv-salon")!;
    await until(() => store.entities(salon.id).some((e) => e.key === "temperature"));
    expect((await net.refresh(salon, true, ["temperature"])).refreshed).toEqual(["temperature"]);
    expect((await net.refresh(salon, true, ["temperature"])).refreshed).toEqual(["temperature"]);
    const full = await net.refresh(salon);
    expect(full.skipped).toBeUndefined();
    expect(full.refreshed).toEqual(expect.arrayContaining(["temperature", "setpoint"]));
  });

  it("inclusion S2 avec le code, puis aperçu « garder / masquer »", async () => {
    const { net } = await setup();
    await net.startInclusion("36410");
    await until(() => net.session.added.length === 1);
    expect(net.session).toMatchObject({ granted: true, dskValidated: true, phase: "idle" });
    const p = net.preview(net.session.added[0]!);
    expect(p.kind).toBe("trv");
    const keys = Object.fromEntries(p.entities.map((e) => [e.key, e.enabled]));
    // Fibaro : température du capteur séparé, tête et conso masquées.
    expect(keys).toMatchObject({ temperature: true, headTemperature: false, setpoint: true, mode: true, battery: true, sensorBattery: true, powerW: false });
    expect(p.entities.find((e) => e.key === "temperature")?.ref.valueId.endpoint).toBe(2);
  });

  it("inclusion : le code peut être saisi en cours de route", async () => {
    const { net } = await setup();
    await net.startInclusion(null);
    await until(() => (net.state() as { session: { waitingPin: boolean } }).session.waitingPin);
    net.setPin("36410");
    await until(() => net.session.added.length === 1);
  });

  it("prise sans compteur de watts : la puissance vient du capteur « Power »", () => {
    const val = (cc: number, property: string, value: unknown, metadata: object, propertyKey?: number) => ({ commandClass: cc, endpoint: 0, property, propertyKey, value, metadata: { type: "number", readable: true, ...metadata } });
    const node = { nodeId: 30, values: [val(37, "currentValue", true, { type: "boolean" }), val(49, "Power", 12, { label: "Power", unit: "W" }), val(50, "value", 2.6, { label: "Electric Consumption [kWh]", unit: "kWh" }, 65537)] };
    const e = discoverEntities(node as never);
    expect(e.find((x) => x.key === "powerW")).toMatchObject({ enabled: true, ref: { valueId: { commandClass: 49, property: "Power" } } });
    expect(e.find((x) => x.key === "energyKWh")?.enabled).toBe(true);
  });

  it("multicapteur : humidité, luminosité, mouvement", () => {
    const node = { nodeId: 20, status: 4, label: "ZW100", values: [
      { commandClass: 49, endpoint: 0, property: "Humidity", value: 50, metadata: { type: "number", unit: "%" } },
      { commandClass: 113, endpoint: 0, property: "Home Security", propertyKey: "Motion sensor status", value: 0, metadata: { type: "number", states: { "0": "idle", "8": "Motion" } } },
      { commandClass: 49, endpoint: 0, property: "Air temperature", value: 18, metadata: { type: "number", unit: "°C" } },
    ] };
    const e = discoverEntities(node as never);
    expect(e.map((x) => x.key)).toEqual(expect.arrayContaining(["humidity", "motion", "temperature"]));
  });
});

describe("Z-Wave JS : connexion au service de la clé", () => {
  const freePort = async () => {
    const { createServer } = await import("node:net");
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const port = (s.address() as { port: number }).port;
    await new Promise<void>((r) => s.close(() => r()));
    return port;
  };

  it("le service démarre après NeoHome (installation, coupure de courant) : NeoHome réessaie jusqu'à ce qu'il réponde", async () => {
    const port = await freePort();
    // Personne n'écoute encore : la première tentative est refusée.
    client = new ZjsClient({ url: `ws://127.0.0.1:${port}`, reconnectMs: 40 });
    client.start();
    await until(() => client!.lastError !== null);
    await new Promise((r) => setTimeout(r, 150));
    expect(client.connected).toBe(false);
    // Le service de la clé finit de démarrer : la tentative suivante passe.
    sim = await startSimulator({ port, tickMs: 0 });
    await until(() => client!.connected);
    expect(client.nodes.size).toBeGreaterThan(0);
    expect(client.lastError).toBeNull();
  });

  it("un port qui accepte la connexion sans jamais répondre ne bloque pas NeoHome", async () => {
    const { createServer } = await import("node:net");
    const port = await freePort();
    const held = new Set<import("node:net").Socket>();
    const mute = createServer((sock) => held.add(sock));
    await new Promise<void>((r) => mute.listen(port, "127.0.0.1", () => r()));
    client = new ZjsClient({ url: `ws://127.0.0.1:${port}`, reconnectMs: 40, handshakeMs: 150 });
    client.start();
    await until(() => client!.lastError === "Z-Wave JS ne répond pas");
    // Le vrai service prend la place : NeoHome s'y connecte tout seul.
    for (const sock of held) sock.destroy();
    await new Promise<void>((r) => mute.close(() => r()));
    sim = await startSimulator({ port, tickMs: 0 });
    await until(() => client!.connected, 5000);
  });

  it("le service redémarre en cours de route : déconnexion signalée, puis retour", async () => {
    const port = await freePort();
    sim = await startSimulator({ port, tickMs: 0 });
    client = new ZjsClient({ url: sim.url, reconnectMs: 40 });
    let dropped = 0;
    client.on("disconnected", () => dropped++);
    client.start();
    await until(() => client!.connected);
    await sim.close();
    await until(() => !client!.connected);
    expect(dropped).toBe(1);
    sim = await startSimulator({ port, tickMs: 0 });
    await until(() => client!.connected);
    expect(dropped).toBe(1);
  });
});

describe("Rythme de réveil d'un appareil sur pile", () => {
  it("devient un réglage modifiable, même déclaré non relisible par Z-Wave JS", () => {
    const node = {
      nodeId: 12,
      status: "Asleep",
      values: [
        { commandClass: 132, endpoint: 0, property: "wakeUpInterval", value: 3600, metadata: { type: "number", readable: false, writeable: true, min: 240, max: 86400, label: "Wake Up interval" } },
        { commandClass: 132, endpoint: 0, property: "controllerNodeId", value: 1, metadata: { type: "any", readable: true, writeable: false, label: "Node ID of the controller" } },
      ],
    } as never;
    const e = discoverEntities(node, "motion").find((x) => x.key === "wakeUpInterval");
    expect(e).toMatchObject({ category: "config", writable: true, value: 3600, min: 240 });
    expect(e?.ref.valueId).toMatchObject({ commandClass: 132, property: "wakeUpInterval" });
  });
});
