import { createSocket, type Socket } from "node:dgram";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { colorName, lightText } from "../src/commands/light.js";
import { Auth } from "../src/auth.js";
import { cleanLight, CommandService } from "../src/commands/service.js";
import { parseRegistry } from "../src/devices.js";
import { openHome } from "../src/home.js";
import { registerApi, type AppContext } from "../src/http/api.js";
import { buildServer } from "../src/http/server.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";
import { WifiManager } from "../src/wifi/manager.js";
import { createWizSocket, hexToRgb, localAddressFor, rgbToHex, wizActions, wizCaps, wizId, wizKelvinRange, wizPilot, wizReadings, type WizMessage, type WizReply, type WizSocket } from "../src/wifi/wiz.js";

const RGB = "ESP01_SHRGB1C_31";

describe("WiZ : ce que l'appareil sait faire, d'après son nom de module", () => {
  it("RGB = couleur, blancs et variation ; TW = blancs ; DW = variation ; SOCKET = prise", () => {
    expect(wizCaps(RGB)).toEqual({ socket: false, dim: true, color: true, kelvin: { min: 2200, max: 6500 } });
    expect(wizCaps("ESP01_SHTW1C_31")).toEqual({ socket: false, dim: true, color: false, kelvin: { min: 2700, max: 6500 } });
    expect(wizCaps("ESP01_SHDW1_31")).toEqual({ socket: false, dim: true, color: false, kelvin: null });
    expect(wizCaps("ESP10_SOCKET_06")).toEqual({ socket: true, dim: false, color: false, kelvin: null });
  });

  it("un module inconnu est un variateur simple ; la plage de blancs annoncée par l'appareil l'emporte", () => {
    expect(wizCaps(null)).toEqual({ socket: false, dim: true, color: false, kelvin: null });
    expect(wizCaps(RGB, { min: 2700, max: 5000 }).kelvin).toEqual({ min: 2700, max: 5000 });
    expect(wizKelvinRange({ cctRange: [2200, 2700, 6500, 6500] })).toEqual({ min: 2200, max: 6500 });
    expect(wizKelvinRange(null, { extRange: [2700, 6500] })).toEqual({ min: 2700, max: 6500 });
    expect(wizKelvinRange({ cctRange: "?" }, null)).toBeNull();
  });

  it("commandes proposées : une prise ne fait que marche / arrêt", () => {
    expect(wizActions(wizCaps("ESP10_SOCKET_06"))).toEqual({ power: true });
    expect(wizActions(wizCaps(RGB))).toEqual({ power: true, light: { brightness: true, color: true, kelvin: { min: 2200, max: 6500 } } });
    expect(wizActions(wizCaps("ESP01_SHDW1_31"))).toEqual({ power: true, light: { brightness: true, color: false } });
  });
});

describe("WiZ : état → lectures NeoHome", () => {
  it("blanc : luminosité et température de blanc", () => {
    expect(wizReadings({ mac: "a8bb50aabbcc", rssi: -61, state: true, sceneId: 0, temp: 2700, dimming: 80 })).toEqual({ on: true, brightness: 80, colorTemp: 2700, lightMode: "white", wifiRssi: -61 });
  });
  it("couleur : rouge, vert, bleu → #rrggbb", () => {
    expect(wizReadings({ state: true, sceneId: 0, r: 255, g: 122, b: 0, c: 0, w: 0, dimming: 40 })).toEqual({ on: true, brightness: 40, color: "#ff7a00", lightMode: "color" });
  });
  it("ambiance animée, lampe éteinte, état vide", () => {
    expect(wizReadings({ state: true, sceneId: 4, speed: 100, dimming: 100 })).toEqual({ on: true, brightness: 100, lightMode: "scene" });
    expect(wizReadings({ state: false, sceneId: 0, temp: 4000, dimming: 55 }).on).toBe(false);
    expect(wizReadings({})).toEqual({});
  });
});

describe("WiZ : ordres NeoHome → setPilot", () => {
  const caps = wizCaps(RGB);
  it("marche / arrêt", () => {
    expect(wizPilot({ action: "power", value: true }, caps)).toEqual({ state: true });
    expect(wizPilot({ action: "light", value: { on: false, brightness: 50 } }, caps)).toEqual({ state: false });
  });
  it("régler allume ; la variation WiZ ne descend pas sous 10", () => {
    expect(wizPilot({ action: "light", value: { brightness: 3 } }, caps)).toEqual({ state: true, dimming: 10 });
    expect(wizPilot({ action: "light", value: { brightness: 60, kelvin: 2700 } }, caps)).toEqual({ state: true, dimming: 60, temp: 2700 });
    expect(wizPilot({ action: "light", value: { color: "#00C8FF" } }, caps)).toEqual({ state: true, r: 0, g: 200, b: 255 });
  });
  it("une lampe sans couleur ignore la couleur ; un blanc hors plage est ramené dedans", () => {
    expect(wizPilot({ action: "light", value: { color: "#ff0000" } }, wizCaps("ESP01_SHTW1C_31"))).toEqual({ state: true });
    expect(wizPilot({ action: "light", value: { kelvin: 1500 } }, wizCaps("ESP01_SHTW1C_31"))).toEqual({ state: true, temp: 2700 });
  });
  it("conversions de couleur", () => {
    expect(rgbToHex(255, 0, 300)).toBe("#ff00ff");
    expect(hexToRgb("#0a141e")).toEqual({ r: 10, g: 20, b: 30 });
    expect(() => hexToRgb("rouge")).toThrow();
    expect(wizId("A8:BB:50:AA:BB:CC")).toBe("wiz-a8bb50aabbcc");
  });
});

describe("réglage de lumière commun à tous les protocoles", () => {
  const caps = { brightness: true, color: true, kelvin: { min: 2200, max: 6500 } };
  const lamp = { name: "Lampadaire" };
  it("borne la luminosité et le blanc, met la couleur en minuscules", () => {
    expect(cleanLight(lamp, caps, { brightness: 140 })).toEqual({ brightness: 100 });
    expect(cleanLight(lamp, caps, { brightness: 0.2 })).toEqual({ brightness: 1 });
    expect(cleanLight(lamp, caps, { kelvin: 9000 })).toEqual({ kelvin: 6500 });
    expect(cleanLight(lamp, caps, { kelvin: 2731 })).toEqual({ kelvin: 2730 });
    expect(cleanLight(lamp, caps, { color: "#FF7A00", brightness: 40 })).toEqual({ color: "#ff7a00", brightness: 40 });
    expect(cleanLight(lamp, caps, { on: false })).toEqual({ on: false });
  });
  it("refuse ce que la lampe ne sait pas faire, et les demandes contradictoires ou vides", () => {
    expect(() => cleanLight(lamp, undefined, { on: true })).toThrow(/pas une lumière/);
    expect(() => cleanLight(lamp, { brightness: true, color: false }, { color: "#ff0000" })).toThrow(/couleur/);
    expect(() => cleanLight(lamp, { brightness: true, color: false }, { kelvin: 3000 })).toThrow(/blanc/);
    expect(() => cleanLight(lamp, caps, { kelvin: 3000, color: "#ff0000" })).toThrow(/pas les deux/);
    expect(() => cleanLight(lamp, caps, { color: "red" })).toThrow(/#rrggbb/);
    expect(() => cleanLight(lamp, caps, {})).toThrow(/Aucun réglage/);
  });
  it("texte pour le journal et les scénarios", () => {
    expect(lightText({ on: false })).toBe("éteinte");
    expect(lightText({ brightness: 40, color: "#ff7a00" })).toBe("40 % · orange");
    expect(lightText({ brightness: 80, kelvin: 2700 })).toBe("80 % · blanc chaud");
    expect(lightText({ on: true })).toBe("allumée");
    expect(colorName("#1030f0")).toBe("bleu");
  });
});

describe("adresse locale à donner à l'appareil pour ses changements poussés", () => {
  const ifaces = {
    lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", internal: true, mac: "", cidr: null }],
    eth0: [{ address: "192.168.1.10", netmask: "255.255.255.0", family: "IPv4", internal: false, mac: "", cidr: null }],
    docker0: [{ address: "172.17.0.1", netmask: "255.255.0.0", family: "IPv4", internal: false, mac: "", cidr: null }],
  } as unknown as NodeJS.Dict<import("node:os").NetworkInterfaceInfo[]>;
  it("celle du même sous-réseau que l'appareil", () => {
    expect(localAddressFor("192.168.1.77", ifaces)).toBe("192.168.1.10");
    expect(localAddressFor("172.17.0.9", ifaces)).toBe("172.17.0.1");
  });
  it("sinon une adresse du réseau local, sinon rien", () => {
    expect(localAddressFor("10.0.0.5", ifaces)).toBe("192.168.1.10");
    expect(localAddressFor("10.0.0.5", { lo: ifaces.lo })).toBeNull();
  });
});

/* ---------------- Fausse ampoule (canal simulé) ---------------- */

class FakeWiz implements WizSocket {
  bulbs = new Map<string, { mac: string; module: string; pilot: Record<string, unknown>; mute?: boolean; model?: Record<string, unknown> }>();
  sent: Array<{ host: string; msg: WizMessage }> = [];
  registered: string[] = [];
  closed = false;
  private push: ((host: string, params: Record<string, unknown>) => void) | null = null;

  add(host: string, mac: string, module: string, pilot: Record<string, unknown>) {
    this.bulbs.set(host, { mac, module, pilot: { mac, rssi: -55, sceneId: 0, ...pilot } });
    return this.bulbs.get(host)!;
  }
  async request(host: string, msg: WizMessage): Promise<WizReply> {
    this.sent.push({ host, msg });
    const b = this.bulbs.get(host);
    if (!b || b.mute) throw new Error(`pas de réponse de ${host}`);
    if (msg.method === "getSystemConfig") return { method: msg.method, result: { mac: b.mac, moduleName: b.module, fwVersion: "1.30.0" } };
    if (msg.method === "getModelConfig") return b.model ? { method: msg.method, result: b.model } : { method: msg.method, error: { code: -32601, message: "Method not found" } };
    if (msg.method === "getUserConfig") return { method: msg.method, result: {} };
    if (msg.method === "getPilot") return { method: msg.method, result: { ...b.pilot } };
    if (msg.method === "setPilot") {
      const p = msg.params ?? {};
      if ("temp" in p) for (const k of ["r", "g", "b"]) delete b.pilot[k];
      if ("r" in p) delete b.pilot.temp;
      Object.assign(b.pilot, p);
      return { method: msg.method, result: { success: true } };
    }
    return { method: msg.method, error: { code: -32601, message: "Method not found" } };
  }
  async discover() {
    return [...this.bulbs].filter(([, b]) => !b.mute).map(([host, b]) => ({ host, mac: b.mac }));
  }
  register(host: string) {
    this.registered.push(host);
  }
  onPush(cb: (host: string, params: Record<string, unknown>) => void) {
    this.push = cb;
  }
  emit(host: string, params: Record<string, unknown>) {
    this.push?.(host, params);
  }
  close() {
    this.closed = true;
  }
}

function setup() {
  const store = new Store(":memory:");
  const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
  const ingest = new Ingest(store, "zwave", home.devices);
  const wiz = new FakeWiz();
  let t = 1_763_000_000_000;
  const wifi = new WifiManager({ store, devices: () => home.devices, ingest, fetch: async () => { throw new TypeError("fetch failed"); }, now: () => t, probeMs: 100, wiz });
  const commands = new CommandService(store, [wifi], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: (id) => (store.readingsFor(id).find((r) => r.key === "nodeStatus")?.value as string) ?? null, minIntervalMs: 0 });
  const adopt = (id: string, name: string) => home.repo.add({ name, room: home.devices[0]!.room, kind: wifi.config(id)!.kind, integration: "wifi", externalId: id, model: wifi.config(id)!.model ?? undefined });
  return { store, home, ingest, wifi, wiz, commands, adopt, tick: (ms: number) => (t += ms) };
}

describe("gestionnaire Wi-Fi : appareils WiZ", () => {
  it("ajout par adresse : identité, capacités, premières lectures, inscription aux changements", async () => {
    const { wifi, wiz } = setup();
    wiz.add("192.168.1.60", "a8bb50aabbcc", RGB, { state: true, temp: 2700, dimming: 80 });
    const v = await wifi.add({ host: "192.168.1.60" });
    expect(v).toMatchObject({ id: "wiz-a8bb50aabbcc", type: "wiz", name: "Lumière WiZ bbcc", host: "192.168.1.60", port: 38899, model: RGB, fw: "1.30.0", kind: "light", canSwitch: true, online: true });
    expect(v.readings).toEqual({ on: true, brightness: 80, colorTemp: 2700, lightMode: "white", wifiRssi: -55 });
    expect(wifi.config(v.id)!.wiz).toEqual({ mac: "a8bb50aabbcc", module: RGB, caps: { socket: false, dim: true, color: true, kelvin: { min: 2200, max: 6500 } } });
    expect(wiz.registered).toEqual(["192.168.1.60"]);
  });

  it("une prise WiZ est une prise ; la plage de blancs lue sur l'appareil est gardée", async () => {
    const { wifi, wiz } = setup();
    wiz.add("192.168.1.61", "a8bb50000001", "ESP10_SOCKET_06", { state: false });
    wiz.add("192.168.1.62", "a8bb50000002", "ESP01_SHTW1C_31", { state: true, temp: 3000, dimming: 50 }).model = { cctRange: [2700, 2700, 5000, 5000] };
    expect(await wifi.add({ host: "192.168.1.61" })).toMatchObject({ kind: "plug", name: "Prise WiZ 0001", readings: { on: false } });
    const tw = await wifi.add({ host: "192.168.1.62" });
    expect(wifi.config(tw.id)!.wiz!.caps.kelvin).toEqual({ min: 2700, max: 5000 });
  });

  it("recherche : les appareils WiZ du réseau apparaissent, les déjà ajoutés sont marqués", async () => {
    const { wifi, wiz } = setup();
    wiz.add("192.168.1.60", "a8bb50aabbcc", RGB, { state: true });
    wiz.add("192.168.1.63", "a8bb50ddeeff", RGB, { state: false });
    await wifi.add({ host: "192.168.1.60" });
    const s = await wifi.scan();
    expect(s.mdns).toBe(true);
    expect(s.lastScan).toMatchObject({ found: 2, error: null });
    expect(s.discovered.map((d) => [d.id, d.type, d.host, d.via, d.known])).toEqual([
      ["wiz-a8bb50aabbcc", "wiz", "192.168.1.60", "udp", true],
      ["wiz-a8bb50ddeeff", "wiz", "192.168.1.63", "udp", false],
    ]);
    // Trouvé par la recherche : l'ajout va droit au protocole WiZ.
    expect((await wifi.add({ host: "192.168.1.63" })).type).toBe("wiz");
  });

  it("rien à cette adresse : message clair", async () => {
    const { wifi } = setup();
    await expect(wifi.add({ host: "192.168.1.99" })).rejects.toThrow();
  });

  it("pilotage : luminosité, blanc, couleur, extinction, avec les bornes de l'appareil", async () => {
    const { wifi, wiz, commands, adopt } = setup();
    const bulb = wiz.add("192.168.1.60", "a8bb50aabbcc", RGB, { state: false, temp: 2700, dimming: 100 });
    const v = await wifi.add({ host: "192.168.1.60" });
    const lamp = adopt(v.id, "Lampadaire");
    expect(await commands.actions(lamp, true)).toEqual({ power: true, light: { brightness: true, color: true, kelvin: { min: 2200, max: 6500 } } });

    await commands.send(lamp.id, { action: "light", value: { brightness: 40, color: "#FF7A00" } });
    expect(wiz.sent.findLast((s) => s.msg.method === "setPilot")!.msg.params).toEqual({ state: true, dimming: 40, r: 255, g: 122, b: 0 });
    await new Promise((r) => setTimeout(r, 5));
    expect(wifi.state().devices[0]!.readings).toMatchObject({ on: true, brightness: 40, color: "#ff7a00", lightMode: "color" });

    await commands.send(lamp.id, { action: "light", value: { kelvin: 9000 } });
    expect(bulb.pilot).toMatchObject({ state: true, temp: 6500 });
    await commands.send(lamp.id, { action: "power", value: false });
    expect(bulb.pilot.state).toBe(false);
    await expect(commands.send(lamp.id, { action: "light", value: { kelvin: 3000, color: "#ff0000" } })).rejects.toThrow(/pas les deux/);
  });

  it("une prise WiZ refuse un réglage de lumière", async () => {
    const { wifi, wiz, commands, adopt } = setup();
    wiz.add("192.168.1.61", "a8bb50000001", "ESP10_SOCKET_06", { state: false });
    const plug = adopt((await wifi.add({ host: "192.168.1.61" })).id, "Prise bureau");
    await expect(commands.send(plug.id, { action: "light", value: { brightness: 50 } })).rejects.toThrow(/pas une lumière/);
    await commands.send(plug.id, { action: "power", value: true });
    expect(wiz.bulbs.get("192.168.1.61")!.pilot.state).toBe(true);
  });

  it("changement poussé par l'ampoule (interrupteur, appli WiZ) : pris tout de suite, enregistré dans l'historique", async () => {
    const { wifi, wiz, store, adopt } = setup();
    wiz.add("192.168.1.60", "a8bb50aabbcc", RGB, { state: true, temp: 2700, dimming: 80 });
    const v = await wifi.add({ host: "192.168.1.60" });
    const lamp = adopt(v.id, "Lampadaire");
    wifi.replay(v.id);
    wiz.emit("192.168.1.60", { mac: "a8bb50aabbcc", rssi: -50, state: true, sceneId: 0, r: 0, g: 80, b: 255, dimming: 30 });
    expect(wifi.state().devices[0]!.readings).toMatchObject({ brightness: 30, color: "#0050ff", lightMode: "color" });
    const stored = Object.fromEntries(store.readingsFor(lamp.id).map((r) => [r.key, r.value]));
    expect(stored).toMatchObject({ on: true, brightness: 30, color: "#0050ff", lightMode: "color" });
    // Un inconnu qui pousse un état n'est pas pris pour un appareil suivi.
    wiz.emit("192.168.1.200", { mac: "ffffffffffff", state: true });
    expect(wifi.state().devices).toHaveLength(1);
  });

  it("adresse changée par la box : l'ampoule est suivie à sa nouvelle adresse", async () => {
    const { wifi, wiz } = setup();
    wiz.add("192.168.1.60", "a8bb50aabbcc", RGB, { state: true });
    await wifi.add({ host: "192.168.1.60" });
    wiz.emit("192.168.1.75", { mac: "a8bb50aabbcc", state: false });
    expect(wifi.state().devices[0]).toMatchObject({ host: "192.168.1.75", readings: { on: false } });
  });

  it("ampoule débranchée : « ne répond pas » après trois relèves ratées, puis retour", async () => {
    const { wifi, wiz } = setup();
    const bulb = wiz.add("192.168.1.60", "a8bb50aabbcc", RGB, { state: true });
    await wifi.add({ host: "192.168.1.60" });
    bulb.mute = true;
    await wifi.pollAll();
    await wifi.pollAll();
    expect(wifi.state().devices[0]!.online).toBe(true);
    await wifi.pollAll();
    expect(wifi.state().devices[0]!.online).toBe(false);
    bulb.mute = false;
    await wifi.pollAll();
    expect(wifi.state().devices[0]!.online).toBe(true);
  });

  it("l'arrêt du gestionnaire ferme le canal", () => {
    const { wifi, wiz } = setup();
    wifi.stop();
    expect(wiz.closed).toBe(true);
  });
});

/* ---------------- Canal réel, contre une fausse ampoule UDP ---------------- */

describe("canal UDP réel", () => {
  const open: Array<{ close(): void }> = [];
  afterEach(() => {
    for (const s of open.splice(0)) s.close();
  });

  /** Fausse ampoule sur 127.0.0.1 : répond en JSON, peut ignorer les premiers paquets (UDP perdu). */
  async function bulb(drop = 0) {
    const s: Socket = createSocket("udp4");
    const got: WizMessage[] = [];
    let state = { mac: "a8bb50aabbcc", rssi: -60, state: true, sceneId: 0, temp: 2700, dimming: 70 } as Record<string, unknown>;
    s.on("message", (buf, r) => {
      const m = JSON.parse(buf.toString()) as WizMessage;
      got.push(m);
      if (got.length <= drop) return;
      let reply: WizReply;
      if (m.method === "getPilot") reply = { method: "getPilot", result: state };
      else if (m.method === "setPilot") {
        state = { ...state, ...m.params };
        reply = { method: "setPilot", result: { success: true } };
      } else if (m.method === "registration") reply = { method: "registration", result: { mac: state.mac, success: true } };
      else reply = { method: m.method, error: { code: -32601, message: "Method not found" } };
      s.send(JSON.stringify({ env: "pro", ...reply }), r.port, r.address);
    });
    await new Promise<void>((r) => s.bind(0, "127.0.0.1", r));
    open.push(s);
    return { port: (s.address() as AddressInfo).port, got, socket: s };
  }

  it("demande et réponse, puis un ordre", async () => {
    const b = await bulb();
    const wiz = createWizSocket({ port: b.port, pushPort: 0 });
    open.push(wiz);
    expect((await wiz.request("127.0.0.1", { method: "getPilot" })).result).toMatchObject({ dimming: 70, temp: 2700 });
    expect((await wiz.request("127.0.0.1", { method: "setPilot", params: { dimming: 20 } })).result).toEqual({ success: true });
    expect((await wiz.request("127.0.0.1", { method: "getPilot" })).result).toMatchObject({ dimming: 20 });
  });

  it("paquet perdu : la demande est renvoyée toute seule", async () => {
    const b = await bulb(1);
    const wiz = createWizSocket({ port: b.port, pushPort: 0 });
    open.push(wiz);
    expect((await wiz.request("127.0.0.1", { method: "getPilot" }, 2_000)).result).toMatchObject({ state: true });
    expect(b.got.length).toBeGreaterThanOrEqual(2);
  });

  it("silence : erreur après le délai, sans rester en attente", async () => {
    const b = await bulb(99);
    const wiz = createWizSocket({ port: b.port, pushPort: 0 });
    open.push(wiz);
    await expect(wiz.request("127.0.0.1", { method: "getPilot" }, 300)).rejects.toThrow(/pas de réponse/);
  });

  it("une erreur rendue par l'appareil arrive telle quelle", async () => {
    const b = await bulb();
    const wiz = createWizSocket({ port: b.port, pushPort: 0 });
    open.push(wiz);
    expect((await wiz.request("127.0.0.1", { method: "getModelConfig" })).error?.message).toBe("Method not found");
  });

  it("recherche : ceux qui répondent à l'appel, avec leur adresse MAC", async () => {
    const b = await bulb();
    const wiz = createWizSocket({ port: b.port, pushPort: 0, broadcast: "127.0.0.1" });
    open.push(wiz);
    expect(await wiz.discover(250)).toEqual([{ host: "127.0.0.1", mac: "a8bb50aabbcc" }]);
  });

  it("changement poussé sur le port d'écoute", async () => {
    const b = await bulb();
    const listen = createSocket("udp4");
    await new Promise<void>((r) => listen.bind(0, "127.0.0.1", r));
    const pushPort = (listen.address() as AddressInfo).port;
    await new Promise<void>((r) => listen.close(() => r()));
    const wiz = createWizSocket({ port: b.port, pushPort });
    open.push(wiz);
    const seen: Array<Record<string, unknown>> = [];
    wiz.onPush((_h, p) => seen.push(p));
    await wiz.request("127.0.0.1", { method: "getPilot" });
    b.socket.send(JSON.stringify({ method: "syncPilot", env: "pro", params: { mac: "a8bb50aabbcc", state: false } }), pushPort, "127.0.0.1");
    await new Promise((r) => setTimeout(r, 80));
    expect(seen).toEqual([{ mac: "a8bb50aabbcc", state: false }]);
  });
});

describe("nom du modèle affiché sur la fiche", () => {
  it("dit ce que l'appareil sait faire, pas son nom de module", async () => {
    const { wizLabel } = await import("../src/wifi/wiz.js");
    expect(wizLabel(wizCaps(RGB))).toBe("WiZ · ampoule couleur");
    expect(wizLabel(wizCaps("ESP01_SHTW1C_31"))).toBe("WiZ · ampoule à blancs réglables");
    expect(wizLabel(wizCaps("ESP01_SHDW1_31"))).toBe("WiZ · ampoule à variation");
    expect(wizLabel(wizCaps("ESP10_SOCKET_06"))).toBe("WiZ · prise");
  });
});

describe("API : du réseau à la couleur, comme le fait le site", () => {
  const json = (body: unknown) => ({ payload: JSON.stringify(body), headers: { "content-type": "application/json" } });
  it("chercher, ajouter, mettre dans une pièce, régler en orange à 40 %", async () => {
    const s = setup();
    const ctx = { store: s.store, home: s.home, ingest: s.ingest, commands: s.commands, auth: new Auth(s.store, "proxy"), bus: new EventEmitter(), wifi: s.wifi, refresh: async () => ({ refreshed: [] }), site: () => ({ name: "Test" }), info: { version: "test", zwaveMode: "none", startedAt: 0 } } as unknown as AppContext;
    const app = buildServer({ registry: s.home, store: s.store, ingest: s.ingest, mqttConnected: () => true, writeEnabled: false, logLevel: "silent", repo: s.home.repo, commands: s.commands, integrations: { zwaveMode: "zwave-js", weatherEnabled: false, wifi: s.wifi }, extend: (a) => registerApi(a, ctx) });
    s.wiz.add("192.168.1.60", "a8bb50aabbcc", RGB, { state: false, temp: 2700, dimming: 100 });

    const scan = (await app.inject({ method: "POST", url: "/api/wifi/scan", ...json({}) })).json() as { discovered: Array<{ id: string; type: string }> };
    expect(scan.discovered).toEqual([expect.objectContaining({ id: "wiz-a8bb50aabbcc", type: "wiz" })]);
    const added = await app.inject({ method: "POST", url: "/api/wifi/add", ...json({ host: "192.168.1.60" }) });
    expect(added.statusCode).toBe(201);
    const room = s.home.devices[0]!.room;
    const adopted = await app.inject({ method: "POST", url: "/api/wifi/devices/wiz-a8bb50aabbcc/adopt", ...json({ name: "Lampadaire", room }) });
    expect(adopted.statusCode).toBe(201);
    const dev = adopted.json() as { id: string; kind: string; model: string };
    expect(dev).toMatchObject({ kind: "light", model: "WiZ · ampoule couleur" });

    // Le site lit ce que l'appareil sait faire pour montrer curseur, blancs et palette.
    expect((await app.inject(`/api/devices/${dev.id}/actions`)).json()).toEqual({ power: true, light: { brightness: true, color: true, kelvin: { min: 2200, max: 6500 } } });

    const ok = await app.inject({ method: "POST", url: `/api/devices/${dev.id}/command`, ...json({ action: "light", value: { brightness: 40, color: "#ff7a00" } }) });
    expect(ok.statusCode).toBe(200);
    expect(s.wiz.bulbs.get("192.168.1.60")!.pilot).toMatchObject({ state: true, dimming: 40, r: 255, g: 122, b: 0 });
    await new Promise((r) => setTimeout(r, 5));
    const view = (await app.inject(`/api/devices/${dev.id}`)).json() as { readings: Record<string, unknown>; controls: { light?: unknown } };
    expect(view.readings).toMatchObject({ on: true, brightness: 40, color: "#ff7a00", lightMode: "color" });
    expect(view.controls.light).toEqual({ brightness: true, color: true, kelvin: { min: 2200, max: 6500 } });

    // Demandes refusées avec un message clair, sans rien envoyer à l'ampoule.
    const before = s.wiz.sent.length;
    expect((await app.inject({ method: "POST", url: `/api/devices/${dev.id}/command`, ...json({ action: "light", value: { color: "orange" } }) })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/api/devices/${dev.id}/command`, ...json({ action: "light", value: {} }) })).statusCode).toBe(400);
    expect(s.wiz.sent.length).toBe(before);
    await app.close();
  });
});
