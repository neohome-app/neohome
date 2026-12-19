import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { MatterBridge, MatterError, type MatterBridgeOptions } from "../src/matter/bridge.js";
import { decodeSetupCode, setupFingerprint } from "../src/matter/payload.js";
import { parseJson, type MatterServerInfo, type MatterTransport } from "../src/matter/connection.js";
import { actionSet, coverOps, hexToXy, lightOps, nodeControls, nodeReadings, embeddedPairingCode, nodeTitle, normalizePairingCode, NodeView, suggestKind, xyToHex, type MatterNodeData } from "../src/matter/model.js";
import type { Device } from "../src/devices.js";

/** Ampoule à blancs réglables, comme une IKEA KAJPLATS (point 1 : marche, niveau, couleur). */
const BULB: MatterNodeData = {
  node_id: 4,
  available: true,
  attributes: {
    "0/40/1": "IKEA of Sweden",
    "0/40/3": "KAJPLATS E27 WS",
    "0/29/0": [{ "0": 22, "1": 1 }],
    "1/29/0": [{ "0": 268, "1": 4 }],
    "1/6/0": true,
    "1/8/0": 127,
    "1/768/7": 370,
    "1/768/8": 2,
    "1/768/16394": 16,
    "1/768/16395": 153,
    "1/768/16396": 454,
  },
};

/** Prise avec mesure de puissance. */
const PLUG: MatterNodeData = {
  node_id: 5,
  available: true,
  attributes: {
    "0/40/1": "Eve Systems",
    "0/40/3": "Eve Energy",
    "1/29/0": [{ deviceType: 266, revision: 3 }],
    "1/6/0": false,
    "2/144/8": 1234567,
    "2/145/1": { "0": 12_500_000 },
  },
};

/** Volet connaissant sa position (PositionAwareLift), à 30 % de fermeture et en train de monter. */
const COVER: MatterNodeData = {
  node_id: 6,
  available: true,
  attributes: {
    "0/40/1": "Somfy",
    "1/29/0": [{ "0": 514, "1": 2 }],
    "1/258/65532": 5,
    "1/258/14": 3000,
    "1/258/10": 1,
  },
};

/** Capteur sur pile : température, humidité, lumière, présence, pile. */
const SENSOR: MatterNodeData = {
  node_id: 7,
  available: false,
  attributes: {
    "0/40/1": "Aqara",
    "0/40/3": "Motion and Light Sensor P2",
    "0/47/12": 180,
    "1/29/0": [{ "0": 263, "1": 3 }],
    "1/1030/0": 1,
    "2/1026/0": 2153,
    "3/1029/0": 4567,
    "4/1024/0": 20001,
  },
};

class FakeServer extends EventEmitter<{ open: [MatterServerInfo]; close: []; event: [string, unknown] }> implements MatterTransport {
  connected = true;
  info: MatterServerInfo | null = { sdk_version: "matter.js 0.18", bluetooth_enabled: true, thread_credentials_set: false };
  calls: Array<{ command: string; args: Record<string, unknown> }> = [];
  nodes: MatterNodeData[] = [];
  commission: (args: Record<string, unknown>) => Promise<MatterNodeData> = async () => BULB;
  async command<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ command, args });
    if (command === "start_listening") return structuredClone(this.nodes) as T;
    if (command === "commission_with_code") return (await this.commission(args)) as T;
    return null as T;
  }
  close() {}
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(devices: Device[] = [], extra: Partial<MatterBridgeOptions> = {}) {
  const server = new FakeServer();
  const readings: Array<[string, string, unknown]> = [];
  const ingest = { recordReading: (id: string, key: string, value: unknown) => void readings.push([id, key, value]) } as never;
  const fetched: string[] = [];
  const otbr = (async (url: string) => {
    fetched.push(url);
    if (url.endsWith("/node/dataset/active")) return new Response("0e080000000000010000000300000f35060004001fffe0", { status: 200 });
    if (url.endsWith("/node")) return new Response(JSON.stringify({ State: "leader", NetworkName: "NeoHome-21" }), { status: 200 });
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const bridge = new MatterBridge(server, { devices: () => devices, ingest, otbrUrl: "http://127.0.0.1:8081", fetch: otbr, now: () => 1_000, ...extra });
  return { server, bridge, readings, fetched };
}

const device = (id: string, nodeId: number): Device => ({ id, name: id, room: "chambre", kind: "light", integration: "matter", externalId: String(nodeId), nodeId: null }) as unknown as Device;

describe("Matter : nœuds → lectures et commandes", () => {
  it("reconnaît une ampoule à blancs réglables et la lit", () => {
    const v = new NodeView(BULB);
    expect(suggestKind(v)).toBe("light");
    expect(nodeTitle(v)).toBe("IKEA of Sweden KAJPLATS E27 WS");
    expect(nodeReadings(v)).toEqual({ on: true, brightness: 50, colorTemp: 2703, lightMode: "white" });
    expect(actionSet(nodeControls(v))).toEqual({ power: true, light: { brightness: true, color: false, kelvin: { min: 2203, max: 6536 } } });
  });

  it("prise, volet et capteur", () => {
    expect(suggestKind(new NodeView(PLUG))).toBe("plug");
    expect(nodeReadings(new NodeView(PLUG))).toEqual({ on: false, powerW: 1234.6, energyKWh: 12.5 });
    const cover = new NodeView(COVER);
    expect(suggestKind(cover)).toBe("cover");
    expect(nodeReadings(cover)).toEqual({ position: 70, moving: "opening" });
    expect(actionSet(nodeControls(cover))).toEqual({ cover: { stop: true } });
    const s = new NodeView(SENSOR);
    expect(suggestKind(s)).toBe("motion");
    expect(nodeReadings(s)).toEqual({ temperature: 21.53, humidity: 45.7, illuminance: 100, occupancy: true, battery: 90 });
  });

  it("traduit les ordres NeoHome en commandes Matter", () => {
    const c = nodeControls(new NodeView(BULB));
    expect(lightOps(c, { on: false })).toEqual([{ type: "command", ep: 1, cluster: 6, command: "Off" }]);
    const ops = lightOps(c, { brightness: 100, kelvin: 2700 });
    expect(ops[0]).toMatchObject({ cluster: 8, command: "MoveToLevelWithOnOff", payload: { level: 254 } });
    expect(ops[1]).toMatchObject({ cluster: 768, command: "MoveToColorTemperature", payload: { colorTemperatureMireds: 370 } });
    // Sans luminosité demandée : on allume d'abord, puis le blanc (borné à ce que l'ampoule sait faire).
    const warm = lightOps(c, { kelvin: 1800 });
    expect(warm[0]).toMatchObject({ cluster: 6, command: "On" });
    expect(warm[1]).toMatchObject({ payload: { colorTemperatureMireds: 454 } });
    const cv = nodeControls(new NodeView(COVER));
    expect(coverOps(cv, { position: 100 })).toEqual([{ type: "command", ep: 1, cluster: 258, command: "GoToLiftPercentage", payload: { liftPercent100thsValue: 0 } }]);
    expect(coverOps(cv, { stop: true })[0]).toMatchObject({ command: "StopMotion" });
    expect(coverOps({ cover: { ep: 1, positionAware: false } }, { position: 0 })[0]).toMatchObject({ command: "DownOrClose" });
    expect(() => coverOps({ cover: { ep: 1, positionAware: false } }, { position: 40 })).toThrow();
  });

  it("couleurs : aller-retour hexadécimal ↔ x/y", () => {
    const { x, y } = hexToXy("#ff0000");
    expect(xyToHex(x, y)).toBe("#ff0000");
    expect(xyToHex(0.3127, 0.329)).toMatch(/^#f[0-9a-f]f[0-9a-f]f[0-9a-f]$/);
  });

  it("accepte le code sous le QR code ou le texte du QR code", () => {
    expect(normalizePairingCode("3497-011-2332")).toBe("34970112332");
    expect(normalizePairingCode(" mt:y.k9042c00kq0g8a0 ")).toBe("MT:Y.K9042C00KQ0G8A0");
    expect(() => normalizePairingCode("12345")).toThrow(/invalide/);
  });

  it("garde les grands entiers du serveur en texte", () => {
    expect(parseJson('{"fabric_id": 18446744073709551615, "n": 3}')).toEqual({ fabric_id: "18446744073709551615", n: 3 });
  });
});

describe("Matter : pont vers le serveur", () => {
  it("lit les nœuds au démarrage et enregistre l'état des appareils de la maison", async () => {
    const { server, bridge, readings } = setup([device("lampe-chambre", 4)]);
    server.nodes = [BULB, SENSOR];
    server.emit("open", server.info!);
    await tick();
    await tick();
    expect(server.calls[0]?.command).toBe("start_listening");
    expect(readings).toContainEqual(["lampe-chambre", "on", true]);
    expect(readings).toContainEqual(["lampe-chambre", "nodeStatus", "Alive"]);
    const st = bridge.state();
    expect(st.nodes.map((n) => [n.nodeId, n.owner?.id ?? null, n.kind])).toEqual([
      [4, "lampe-chambre", "light"],
      [7, null, "motion"],
    ]);
    expect(st.thread).toMatchObject({ reachable: true, state: "leader", networkName: "NeoHome-21" });

    // Un attribut change : la lecture suit.
    server.emit("event", "attribute_updated", [4, "1/6/0", false]);
    expect(readings).toContainEqual(["lampe-chambre", "on", false]);
  });

  it("appaire : transmet le réseau Thread puis le code, et annonce le nouvel appareil", async () => {
    const { server, bridge, fetched } = setup();
    bridge.commission("3497 011 2332");
    expect(bridge.state().commissioning.active).toBe(true);
    expect(() => bridge.commission("34970112332")).toThrow(MatterError);
    for (let i = 0; i < 5; i++) await tick();
    expect(fetched).toContain("http://127.0.0.1:8081/node/dataset/active");
    expect(server.calls.map((c) => c.command)).toEqual(["set_thread_dataset", "commission_with_code"]);
    expect(server.calls[0]!.args).toEqual({ dataset: "0e080000000000010000000300000f35060004001fffe0" });
    expect(server.calls[1]!.args).toEqual({ code: "34970112332", network_only: false });
    const st = bridge.state();
    expect(st.commissioning.active).toBe(false);
    expect(st.nodes[0]).toMatchObject({ nodeId: 4, isNew: true, owner: null });
    expect(st.events.at(-1)?.level).toBe("ok");
  });

  it("explique un appairage raté", async () => {
    const { server, bridge } = setup();
    server.commission = async () => {
      throw new Error("Commissioning timed out");
    };
    bridge.commission("34970112332");
    for (let i = 0; i < 5; i++) await tick();
    const last = bridge.state().events.at(-1)!;
    expect(last.level).toBe("error");
    expect(last.msg).toMatch(/pas répondu à temps/);
  });

  it("refuse un code invalide ou un serveur absent", () => {
    const { server, bridge } = setup();
    expect(() => bridge.commission("123")).toThrow(/invalide/);
    server.connected = false;
    expect(() => bridge.commission("34970112332")).toThrow(/ne répond pas/);
  });

  it("pilote une ampoule et une prise", async () => {
    const lamp = device("lampe", 4);
    const plug = device("prise", 5);
    const { server, bridge } = setup([lamp, plug]);
    server.nodes = [BULB, PLUG];
    server.emit("open", server.info!);
    await tick();
    await tick();
    server.calls = [];
    expect(await bridge.actionsFor(plug)).toEqual({ power: true });
    await bridge.send(plug, { action: "power", value: true });
    await bridge.send(lamp, { action: "light", value: { brightness: 30 } });
    expect(server.calls).toEqual([
      { command: "device_command", args: { node_id: 5, endpoint_id: 1, cluster_id: 6, command_name: "On", payload: {} } },
      { command: "device_command", args: { node_id: 4, endpoint_id: 1, cluster_id: 8, command_name: "MoveToLevelWithOnOff", payload: { level: 76, transitionTime: 5, optionsMask: 0, optionsOverride: 0 } } },
    ]);
    await expect(bridge.send(plug, { action: "setpoint", value: 20 })).rejects.toThrow(/ne sait pas/);
  });
});

describe("Matter : protocole WebSocket", () => {
  it("lit l'info serveur, répond aux commandes, relaie les événements", async () => {
    const { MatterConnection } = await import("../src/matter/connection.js");
    const sent: string[] = [];
    let sock!: { readyState: number; onopen: null | ((e: unknown) => void); onclose: null | ((e: unknown) => void); onerror: null | ((e: unknown) => void); onmessage: null | ((e: { data: unknown }) => void); send(d: string): void; close(): void };
    const conn = new MatterConnection("ws://127.0.0.1:5580/ws", {
      factory: () => (sock = { readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null, send: (d) => void sent.push(d), close: () => {} }),
    });
    const opened: unknown[] = [];
    const events: unknown[] = [];
    conn.on("open", (i) => opened.push(i));
    conn.on("event", (n, d) => events.push([n, d]));
    expect(conn.connected).toBe(false);
    sock.onmessage!({ data: JSON.stringify({ sdk_version: "0.18.1", schema_version: 14, bluetooth_enabled: true }) });
    expect(conn.connected).toBe(true);
    expect(opened).toHaveLength(1);
    const p = conn.command<number[]>("get_nodes");
    const req = JSON.parse(sent[0]!) as { message_id: string; command: string; args: object };
    expect(req).toMatchObject({ command: "get_nodes", args: {} });
    sock.onmessage!({ data: JSON.stringify({ message_id: req.message_id, result: [1, 2] }) });
    await expect(p).resolves.toEqual([1, 2]);
    const q = conn.command("remove_node", { node_id: 9 });
    const req2 = JSON.parse(sent[1]!) as { message_id: string };
    sock.onmessage!({ data: JSON.stringify({ message_id: req2.message_id, error_code: 5, details: "Node 9 not found" }) });
    await expect(q).rejects.toThrow("Node 9 not found");
    sock.onmessage!({ data: JSON.stringify({ event: "attribute_updated", data: [4, "1/6/0", true] }) });
    expect(events).toEqual([["attribute_updated", [4, "1/6/0", true]]]);
    const r = conn.command("ping_node", { node_id: 4 });
    sock.readyState = 3;
    sock.onclose!({});
    await expect(r).rejects.toThrow(/perdue/);
    conn.close();
  });
});

describe("Matter : annulation d'un appairage", () => {
  it("libère tout de suite et tait l'échec qui suit", async () => {
    const { server, bridge } = setup();
    let fail!: (e: Error) => void;
    server.commission = () => new Promise((_, rej) => (fail = rej));
    bridge.commission("34970112332");
    for (let i = 0; i < 5; i++) await tick();
    bridge.cancelCommission();
    expect(bridge.state().commissioning.active).toBe(false);
    expect(bridge.state().events.at(-1)?.msg).toBe("Appairage annulé.");
    fail(new Error("No commissionable device was discovered"));
    for (let i = 0; i < 3; i++) await tick();
    expect(bridge.state().events.some((e) => e.level === "error")).toBe(false);
    // On peut relancer aussitôt.
    server.commission = async () => BULB;
    bridge.commission("34970112332");
    for (let i = 0; i < 5; i++) await tick();
    expect(bridge.state().nodes.map((n) => n.nodeId)).toEqual([4]);
  });
});

describe("Matter : ampoules à blancs et curseurs", () => {
  it("pas de couleur pour une ampoule « blancs seulement », même si elle annonce x/y", () => {
    const ws = structuredClone(BULB);
    ws.attributes["1/768/16394"] = 0x19; // teinte + x/y + blancs annoncés
    expect(nodeControls(new NodeView(ws)).light?.color).toBe(false);
    const rgb = structuredClone(ws);
    rgb.attributes["1/29/0"] = [{ "0": 269, "1": 4 }]; // lampe couleur
    expect(nodeControls(new NodeView(rgb)).light?.color).toBe(true);
  });

  it("n'envoie pas « allume » à une ampoule déjà allumée", () => {
    const c = nodeControls(new NodeView(BULB));
    expect(lightOps(c, { kelvin: 4000 }, true).map((o) => (o.type === "command" ? o.command : "write"))).toEqual(["MoveToColorTemperature"]);
    expect(lightOps(c, { kelvin: 4000 }, false)[0]).toMatchObject({ command: "On" });
  });

  it("un curseur qu'on fait glisser : seule la dernière position part", async () => {
    const lamp = device("lampe", 4);
    const { server, bridge } = setup([lamp]);
    server.nodes = [BULB];
    server.emit("open", server.info!);
    await tick();
    await tick();
    server.calls = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const orig = server.command.bind(server);
    server.command = (async (command: string, args?: Record<string, unknown>) => {
      if (command === "device_command" && server.calls.length === 0) {
        server.calls.push({ command, args: args ?? {} });
        await gate;
        return null;
      }
      return orig(command, args);
    }) as typeof server.command;
    const p1 = bridge.send(lamp, { action: "light", value: { brightness: 10 } });
    const p2 = bridge.send(lamp, { action: "light", value: { brightness: 20 } });
    const p3 = bridge.send(lamp, { action: "light", value: { brightness: 30 } });
    await p2; // remplacé : rendu tout de suite
    release();
    await Promise.all([p1, p3]);
    const levels = server.calls.map((c) => (c.args.payload as { level?: number } | undefined)?.level);
    expect(levels).toEqual([25, 76]); // 10 % puis 30 % ; 20 % n'est jamais parti
  });
});

/* Exemple public du SDK Matter : le même appareil d'essai, par son QR code et par son code à 11 chiffres. */
const QR = "MT:Y.K9042C00KA0648G00";
const DIGITS = "34970112332";

describe("Matter : ce que dit un code d'appairage", () => {
  it("lit le QR code : fabricant, modèle, discriminant, code secret", () => {
    expect(decodeSetupCode(QR)).toEqual({ vendorId: 0xfff1, productId: 0x8000, shortDiscriminator: 15, passcode: 20202021 });
  });

  it("lit le code à 11 chiffres : pas de fabricant ni de modèle, mais le même appareil que son QR code", () => {
    const digits = decodeSetupCode(DIGITS)!;
    expect(digits).toEqual({ shortDiscriminator: 15, passcode: 20202021 });
    expect(setupFingerprint(digits)).toBe(setupFingerprint(decodeSetupCode(QR)!));
    // L'empreinte ne contient pas le code secret.
    expect(setupFingerprint(digits)).not.toContain("20202021");
  });

  it("refuse un chiffre de contrôle faux, un code abîmé, un texte quelconque", () => {
    expect(decodeSetupCode("34970112333")).toBeNull();
    expect(decodeSetupCode("MT:!!!!!!!!!!!!!!!!!!!")).toBeNull();
    expect(decodeSetupCode("MT:COURT")).toBeNull();
    expect(decodeSetupCode("bonjour")).toBeNull();
    expect(decodeSetupCode("00000000000")).toBeNull();
  });

  it("code à 21 chiffres : le fabricant et le modèle suivent le code secret", () => {
    // 4 (fabricant et modèle présents) + les mêmes 9 chiffres + fabricant 65521, modèle 32768 ; un seul chiffre de contrôle passe.
    const body = `7${DIGITS.slice(1, 10)}6552132768`;
    const read = [..."0123456789"].map((d) => decodeSetupCode(body + d)).filter(Boolean);
    expect(read).toEqual([{ shortDiscriminator: 15, passcode: 20202021, vendorId: 65521, productId: 32768 }]);
  });

  it("trouve le code dans l'adresse web du QR code d'une boîte (IKEA)", () => {
    expect(embeddedPairingCode("https://matter.ikea.com/v1/add/?r=LED2407G8%2CMT%3AY.K9042C00KA0648G00")).toBe(QR);
    expect(normalizePairingCode("https://matter.ikea.com/v1/add/?r=LED2407G8%2CMT%3AY.K9042C00KA0648G00")).toBe(QR);
    expect(embeddedPairingCode("https://exemple.fr/?heure=GMT:1234567890ABC")).toBeNull();
    expect(embeddedPairingCode("https://www.ikea.com/fr")).toBeNull();
    expect(() => normalizePairingCode("https://www.ikea.com/fr")).toThrow(/invalide/);
  });
});

describe("Matter : appareil déjà relié", () => {
  /** La même ampoule d'essai que le QR code : fabricant 0xFFF1, modèle 0x8000. */
  const SAME: MatterNodeData = { node_id: 9, available: true, attributes: { "0/40/1": "Essai", "0/40/2": 0xfff1, "0/40/3": "Ampoule", "0/40/4": 0x8000, "1/29/0": [{ deviceType: 268, revision: 1 }], "1/6/0": false } };
  const memory = () => {
    let codes: Record<string, number> = {};
    return { get: () => codes, set: (c: Record<string, number>) => void (codes = c), read: () => codes };
  };
  const commands = (server: { calls: Array<{ command: string }> }) => server.calls.filter((c) => c.command === "commission_with_code").length;

  it("même code scanné une deuxième fois : NeoHome le dit tout de suite, sans chercher", async () => {
    const codes = memory();
    const { server, bridge } = setup([], { codes });
    expect(bridge.commission(DIGITS)).toBeNull();
    for (let i = 0; i < 5; i++) await tick();
    // L'empreinte est gardée, pas le code.
    expect(Object.values(codes.read())).toEqual([4]);
    expect(JSON.stringify(codes.read())).not.toContain("20202021");

    // Le QR code du même appareil : reconnu, alors qu'il avait été appairé avec ses chiffres.
    expect(() => bridge.commission(QR)).toThrow(/déjà relié à NeoHome.*attend dans la liste/);
    expect(bridge.state().commissioning.active).toBe(false);
    expect(commands(server)).toBe(1);
  });

  it("déjà rangé dans une pièce : le message donne son nom", async () => {
    const codes = memory();
    const { bridge } = setup([{ ...device("lampe-chambre", 4), name: "Lampe de la chambre" } as Device], { codes });
    bridge.commission(DIGITS);
    for (let i = 0; i < 5; i++) await tick();
    expect(() => bridge.commission(DIGITS)).toThrow(/déjà relié à NeoHome : c'est « Lampe de la chambre »\. Il n'y a rien à appairer/);
  });

  it("connu mais muet (remis à zéro ?) : NeoHome retente, en prévenant", async () => {
    const codes = memory();
    const { server, bridge } = setup([], { codes });
    server.commission = async () => ({ ...BULB, available: false });
    bridge.commission(DIGITS);
    for (let i = 0; i < 5; i++) await tick();
    const notice = bridge.commission(DIGITS);
    expect(notice).toMatch(/connaît déjà cet appareil.*ne répond plus.*tente de l'appairer à nouveau/);
    expect(bridge.state().commissioning.active).toBe(true);
    expect(bridge.state().events.at(-1)).toMatchObject({ level: "warn", msg: notice });
  });

  it("même modèle déjà relié et pas encore rangé : prévenu tout de suite, la recherche continue", async () => {
    const { server, bridge } = setup([], { codes: memory() });
    server.nodes = [SAME];
    server.emit("open", server.info!);
    await tick();
    await tick();
    expect(bridge.recognize(QR)).toMatchObject({ exact: null, sameModel: [{ nodeId: 9 }] });
    const notice = bridge.commission(QR);
    expect(notice).toMatch(/Un appareil de ce modèle est déjà relié à NeoHome et attend dans la liste \(Essai Ampoule\).*NeoHome cherche quand même/);
    expect(bridge.state().commissioning.active).toBe(true);
    for (let i = 0; i < 5; i++) await tick();
    expect(commands(server)).toBe(1);
  });

  it("même modèle déjà installé : le message cite l'appareil de la maison", async () => {
    const { server, bridge } = setup([{ ...device("lampe-salon", 9), name: "Lampe du salon" } as Device], { codes: memory() });
    server.nodes = [SAME];
    server.emit("open", server.info!);
    await tick();
    await tick();
    expect(bridge.commission(QR)).toMatch(/de ce modèle est déjà installé \(« Lampe du salon »\)/);
  });

  it("le code à 11 chiffres ne dit pas le modèle : rien à signaler", async () => {
    const { server, bridge } = setup([], { codes: memory() });
    server.nodes = [SAME];
    server.emit("open", server.info!);
    await tick();
    await tick();
    expect(bridge.commission(DIGITS)).toBeNull();
  });

  it("appareil retiré : son empreinte part avec lui, on peut l'appairer à nouveau", async () => {
    const codes = memory();
    const { server, bridge } = setup([], { codes });
    bridge.commission(DIGITS);
    for (let i = 0; i < 5; i++) await tick();
    await bridge.remove(4);
    expect(codes.read()).toEqual({});
    expect(bridge.commission(DIGITS)).toBeNull();
    for (let i = 0; i < 5; i++) await tick();
    expect(commands(server)).toBe(2);
  });

  it("sans mémoire des codes (anciens réglages) : tout marche comme avant", async () => {
    const { bridge } = setup();
    expect(bridge.commission(DIGITS)).toBeNull();
    for (let i = 0; i < 5; i++) await tick();
    expect(bridge.state().nodes.map((n) => n.nodeId)).toEqual([4]);
  });
});
