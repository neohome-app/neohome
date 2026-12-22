import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { AutoAction } from "../src/automation/engine.js";
import { coverText } from "../src/commands/light.js";
import { CommandService } from "../src/commands/service.js";
import { parseRegistry } from "../src/devices.js";
import { HapClient, HttpParser, newController } from "../src/homekit/client.js";
import { fromHapMdns, HomeKitHub, normalizePin, type HomeKitBridgeConfig } from "../src/homekit/hub.js";
import { describeAccessory, homekitReadings, shortType } from "../src/homekit/model.js";
import { decodeTlv, encodeTlv, TLV } from "../src/homekit/tlv.js";
import { openHome } from "../src/home.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";
import type { MdnsService } from "../src/wifi/discovery.js";
import { homekitId, WifiManager, type WifiDeviceConfig } from "../src/wifi/manager.js";
import { startFakeBridge, type FakeBridge } from "./helpers/hapBridge.js";

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const LAN = "192.168.0.50";
const until = async (ok: () => boolean, ms = 3_000) => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error("condition jamais remplie");
    await new Promise((r) => setTimeout(r, 15));
  }
};

/** Un faux pont (protocole réel, tenu par hap-nodejs), annoncé sur le réseau comme le serait une passerelle. */
async function setup(opts: { shutters?: string[]; slowMs?: number; followMs?: number; readsAtEnd?: boolean; stopLeadMs?: number; retryMs?: number; now?: () => number } = {}) {
  const bridge = await startFakeBridge(opts);
  const net = { port: bridge.port };
  const announce = (b: FakeBridge): MdnsService => ({ name: "iDiamant 4F2A", type: "hap", host: "idiamant.local", port: net.port, addresses: [LAN], txt: { id: b.id.toLowerCase(), md: "iDiamant", ci: "2", sf: b.paired() ? "0" : "1" } });
  const store = new Store(":memory:");
  const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
  const ingest = new Ingest(store, "zwave", home.devices);
  const make = () => {
    // Le faux pont écoute sur cette machine : on lui parle là, quelle que soit l'adresse annoncée.
    const hub = new HomeKitHub({ store, mdns: async () => [announce(bridge)], scanMs: 1, client: (t) => new HapClient({ host: "127.0.0.1", port: t.port }, { timeoutMs: 4_000 }) });
    const wifi = new WifiManager({ store, devices: () => home.devices, ingest, homekit: hub, homekitRetryMs: opts.retryMs ?? 0, ...(opts.now ? { now: opts.now } : {}), ...(opts.followMs ? { homekitFollowMs: opts.followMs } : {}), ...(opts.stopLeadMs !== undefined ? { homekitStopLeadMs: opts.stopLeadMs } : {}) });
    cleanup.push(() => wifi.stop());
    return { hub, wifi };
  };
  const { hub, wifi } = make();
  const commands = new CommandService(store, [wifi], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: (id) => (store.readingsFor(id).find((r) => r.key === "nodeStatus")?.value as string) ?? null, minIntervalMs: 0 });
  cleanup.push(() => bridge.stop());
  const reading = (id: string, key: string) => store.readingsFor(id).find((r) => r.key === key)?.value;
  /** Appaire, suit le premier volet et le place dans la maison. */
  const withShutter = async () => {
    await hub.scan();
    await hub.pair({ id: bridge.id, pin: bridge.pin });
    const view = await wifi.addHomeKit({ bridge: bridge.id, aid: bridge.shutters[0]!.aid() });
    const device = home.repo.add({ name: "Volet du salon", room: "salon", kind: "cover", integration: "wifi", externalId: view.id });
    wifi.replay(view.id);
    return { view, device };
  };
  return { bridge, net, store, home, hub, wifi, commands, reading, make, withShutter };
}

describe("HomeKit : briques du protocole", () => {
  it("TLV8 : une valeur de plus de 255 octets est découpée puis recollée", () => {
    const big = Buffer.alloc(600, 7);
    const raw = encodeTlv([[TLV.state, 3], [TLV.publicKey, big], [TLV.identifier, "NeoHome"]]);
    expect(raw.length).toBe(3 + (2 + 255) * 2 + (2 + 90) + (2 + 7));
    const back = decodeTlv(raw);
    expect(back.get(TLV.state)).toEqual(Buffer.from([3]));
    expect(back.get(TLV.publicKey)!.equals(big)).toBe(true);
    expect(back.get(TLV.identifier)!.toString()).toBe("NeoHome");
    expect(() => decodeTlv(raw.subarray(0, 40))).toThrow(/tronqué/);
  });

  it("code d'appairage : accepté avec ou sans tirets, refusé s'il n'a pas 8 chiffres", () => {
    expect(normalizePin("12345678")).toBe("123-45-678");
    expect(normalizePin(" 123-45-678 ")).toBe("123-45-678");
    expect(normalizePin("1234 5678")).toBe("123-45-678");
    expect(() => normalizePin("1234567")).toThrow(/8 chiffres/);
  });

  it("réponses HTTP : corps en plusieurs morceaux, découpage « chunked », événement poussé", () => {
    const p = new HttpParser();
    const a = Buffer.from('HTTP/1.1 200 OK\r\nContent-Type: application/hap+json\r\nContent-Length: 11\r\n\r\n{"a":');
    expect(p.push(a)).toEqual([]);
    const [m] = p.push(Buffer.from('12345}EVENT/1.0 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{"b":\r\n2\r\n1}\r\n0\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n'));
    expect(m).toMatchObject({ event: false, status: 200 });
    expect(m!.body.toString()).toBe('{"a":12345}');
    const rest = new HttpParser().push(Buffer.from('EVENT/1.0 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{"b":\r\n2\r\n1}\r\n0\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n'));
    expect(rest.map((x) => [x.event, x.status, x.body.toString()])).toEqual([[true, 200, '{"b":1}'], [false, 204, ""]]);
  });

  it("ordres de volet en clair, pour le fil d'activité et les scénarios", () => {
    expect([{ position: 0 }, { position: 100 }, { position: 42.4 }, { stop: true }, {}].map(coverText)).toEqual(["fermé", "ouvert", "ouvert à 42 %", "arrêté", "manœuvré"]);
  });

  it("annonces du réseau : pont ou accessoire seul, libre ou déjà pris", () => {
    const svc = (over: Partial<MdnsService> & { txt: Record<string, string> }): MdnsService => ({ name: "x", type: "hap", host: "x.local", port: 80, addresses: [LAN], ...over });
    const found = fromHapMdns([
      svc({ name: "iDiamant", port: 5001, txt: { id: "aa:bb:cc:dd:ee:01", md: "iDiamant", ci: "2", sf: "1" } }),
      svc({ name: "Ampoule", addresses: ["fe80::1", "192.168.0.9"], txt: { id: "AA:BB:CC:DD:EE:02", ci: "5", sf: "0" } }),
      svc({ name: "Imprimante", type: "http", txt: { id: "AA:BB:CC:DD:EE:03" } }),
      svc({ name: "Sans identifiant", txt: {} }),
    ]);
    expect(found).toEqual([
      { id: "AA:BB:CC:DD:EE:02", name: "Ampoule", host: "192.168.0.9", port: 80, model: null, bridge: false, taken: true },
      { id: "AA:BB:CC:DD:EE:01", name: "iDiamant", host: LAN, port: 5001, model: "iDiamant", bridge: true, taken: false },
    ]);
  });

  it("description d'un accessoire : volet, prise, sonde ; le pont lui-même n'est pas un appareil", () => {
    expect(shortType("0000008C-0000-1000-8000-0026BB765291")).toBe("8C");
    expect(shortType("8c")).toBe("8C");
    const info = { iid: 1, type: "3E", characteristics: [{ iid: 2, type: "20", value: "Bubendorff" }, { iid: 3, type: "21", value: "ID3 Solar" }, { iid: 4, type: "23", value: "Pont" }] };
    const cover = describeAccessory({ aid: 3, services: [info, { iid: 8, type: "0000008C-0000-1000-8000-0026BB765291", characteristics: [{ iid: 9, type: "23", value: "Volet cuisine" }, { iid: 10, type: "6D", value: 40, perms: ["pr", "ev"] }, { iid: 11, type: "7C", value: 40, perms: ["pr", "pw", "ev"] }, { iid: 12, type: "72", value: 2, perms: ["pr", "ev"] }, { iid: 13, type: "6F", perms: ["pw"] }] }] });
    expect(cover).toMatchObject({ aid: 3, name: "Volet cuisine", manufacturer: "Bubendorff", model: "ID3 Solar", profile: { kind: "cover", cover: { position: 10, target: 11, moving: 12, hold: 13 } } });
    expect(homekitReadings(cover.profile!, [{ iid: 10, value: 40.4 }, { iid: 11, value: 0 }, { iid: 12, value: 0 }, { iid: 99, value: 1 }])).toEqual({ position: 40, positionTarget: 0, moving: "closing" });
    expect(describeAccessory({ aid: 1, services: [info] })).toMatchObject({ name: "Pont", profile: null });
    expect(describeAccessory({ aid: 4, services: [info, { iid: 8, type: "47", characteristics: [{ iid: 9, type: "25", value: false, perms: ["pr", "pw"] }] }] }).profile).toEqual({ kind: "plug", on: 9 });
    const probe = describeAccessory({ aid: 5, services: [info, { iid: 8, type: "8A", characteristics: [{ iid: 9, type: "11", value: 19.46 }] }, { iid: 10, type: "82", characteristics: [{ iid: 11, type: "10", value: 51 }] }] });
    expect(probe.profile).toEqual({ kind: "sensor", temperature: 9, humidity: 11 });
    expect(homekitReadings(probe.profile!, [{ iid: 9, value: 19.46 }, { iid: 11, value: 51 }])).toEqual({ temperature: 19.5, humidity: 51 });
    // Volet en lecture seule (position sans ordre possible) : rien à piloter.
    expect(describeAccessory({ aid: 6, services: [info, { iid: 8, type: "8C", characteristics: [{ iid: 10, type: "6D", value: 40, perms: ["pr"] }, { iid: 11, type: "7C", value: 40, perms: ["pr"] }] }] }).profile).toBeNull();
  });
});

describe("HomeKit : appairage et session avec un vrai accessoire", () => {
  it("mauvais code : refus clair, rien n'est gardé ; bon code : appairé, les clés ne sortent pas du serveur", async () => {
    const { bridge, hub, store } = await setup();
    const st = await hub.scan();
    expect(st.found).toEqual([{ id: bridge.id, name: "iDiamant 4F2A", host: LAN, port: bridge.port, model: "iDiamant", bridge: true, taken: false, known: false }]);
    await expect(hub.pair({ id: bridge.id, pin: "111-22-333" })).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/Code HomeKit refusé/) });
    expect(hub.state().bridges).toEqual([]);
    expect(bridge.paired()).toBe(false);

    const view = await hub.pair({ id: bridge.id, pin: bridge.pin.replace(/-/g, "") });
    expect(bridge.paired()).toBe(true);
    expect(view).toMatchObject({ id: bridge.id, name: "iDiamant 4F2A", host: LAN, online: true, error: null });
    expect(view.accessories.map((a) => [a.name, a.profile?.kind ?? null])).toEqual([[expect.stringMatching(/Passerelle test/), null], ["Volet salon", "cover"], ["Volet chambre", "cover"], ["Prise test", "plug"]]);
    expect(view.accessories[1]).toMatchObject({ manufacturer: "Bubendorff", model: "ID3 Solar" });
    const saved = store.setting<HomeKitBridgeConfig[]>("homekit.bridges", []);
    expect(saved).toHaveLength(1);
    const secret = store.setting<{ secret: string } | null>("homekit.controller", null)!.secret;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(hub.state())).not.toContain(secret);
    expect(JSON.stringify(hub.state())).not.toContain(saved[0]!.accessoryKey);
    await expect(hub.pair({ id: bridge.id, pin: bridge.pin })).rejects.toThrow(/déjà relié à NeoHome/);
  });

  it("accessoire déjà pris par un autre contrôleur : message qui dit quoi faire", async () => {
    const { bridge, hub } = await setup();
    await new HapClient({ host: "127.0.0.1", port: bridge.port }).pairSetup(bridge.pin, newController());
    await hub.scan();
    expect(hub.state().found[0]).toMatchObject({ taken: true, known: false });
    await expect(hub.pair({ id: bridge.id, pin: bridge.pin })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/déjà relié à un autre contrôleur/) });
  });

  it("un inconnu ne peut pas ouvrir de session, ni se faire passer pour le pont", async () => {
    const { bridge, hub, store } = await setup();
    await hub.scan();
    await hub.pair({ id: bridge.id, pin: bridge.pin });
    const saved = store.setting<HomeKitBridgeConfig[]>("homekit.bridges", [])[0]!;
    const good = { accessoryId: bridge.id, accessoryKey: saved.accessoryKey };
    // Contrôleur que le pont ne connaît pas.
    await expect(new HapClient({ host: "127.0.0.1", port: bridge.port }).verify(newController(), good)).rejects.toThrow(/ne reconnaît plus NeoHome/);
    // Pont dont la clé n'est pas celle gardée à l'appairage.
    const mine = store.setting<ReturnType<typeof newController> | null>("homekit.controller", null)!;
    await expect(new HapClient({ host: "127.0.0.1", port: bridge.port }).verify(mine, { ...good, accessoryKey: newController().publicKey })).rejects.toThrow(/prouver son identité/);
    const ok = new HapClient({ host: "127.0.0.1", port: bridge.port });
    await ok.verify(mine, good);
    expect((await ok.accessories()).length).toBe(4);
    ok.close();
  });
});

describe("HomeKit : volets dans NeoHome", () => {
  it("suit un volet : position lue, placé dans la maison, ordres « descendre », « stop », « à 30 % »", async () => {
    const { bridge, wifi, commands, reading, withShutter, store } = await setup();
    const { view, device } = await withShutter();
    const shutter = bridge.shutters[0]!;
    expect(view).toMatchObject({ id: homekitId(bridge.id, shutter.aid()), type: "homekit", name: "Volet salon", kind: "cover", model: "Bubendorff · ID3 Solar", host: LAN, online: true, canSwitch: false });
    expect(view.readings).toMatchObject({ position: 100, positionTarget: 100, moving: "stopped" });
    expect(await commands.actions(device, true)).toEqual({ cover: { stop: true } });
    expect(reading(device.id, "position")).toBe(100);
    expect(wifi.hasHomeKit(bridge.id, shutter.aid())).toBe(true);
    expect(store.setting<WifiDeviceConfig[]>("wifi.devices", [])[0]!.homekit).toMatchObject({ bridge: bridge.id, aid: shutter.aid(), profile: { kind: "cover" } });

    // Fermer : l'ordre part, la demande s'affiche tout de suite, puis le volet annonce qu'il est arrivé.
    await commands.send(device.id, { action: "cover", value: { position: 0 } });
    expect(shutter.target()).toBe(0);
    expect(reading(device.id, "positionTarget")).toBe(0);
    await until(() => reading(device.id, "position") === 0);

    await commands.send(device.id, { action: "cover", value: { position: 30.4 } });
    expect(shutter.target()).toBe(30);
    await until(() => reading(device.id, "position") === 30);

    // Stop : ce volet n'a pas d'ordre d'arrêt, on lui demande de rester où il est.
    shutter.moveTo(55);
    await until(() => reading(device.id, "position") === 55);
    await commands.send(device.id, { action: "cover", value: { stop: true } });
    expect(shutter.target()).toBe(55);

    await expect(commands.send(device.id, { action: "cover", value: { position: Number.NaN } })).rejects.toThrow(/Position de volet invalide/);
    await expect(commands.send(device.id, { action: "power", value: true })).rejects.toThrow(/ne se met pas en marche/);
  });

  it("volet qui n'annonce que son arrivée : relu pendant le mouvement, sa vraie position est suivie", async () => {
    const { store, commands, reading, withShutter } = await setup({ slowMs: 60, followMs: 15 });
    const { device } = await withShutter();
    await commands.send(device.id, { action: "cover", value: { position: 0 } });
    await until(() => reading(device.id, "position") === 0, 5_000);
    // Les positions de passage ont été lues (et gardées dans l'historique) : rien d'estimé.
    const seen = store.historyPoints(device.id, "position", 0).map(([, v]) => v);
    expect(seen.filter((v) => v > 0 && v < 100).length).toBeGreaterThanOrEqual(3);
    expect(seen).toEqual([...seen].sort((a, b) => b - a));
  });

  it("stop sur un volet qui ne donne sa position qu'à l'arrivée : il s'arrête où il est, il ne repart pas au départ", async () => {
    // Bug du 14/12 en essai : en pleine descente, l'iDiamant répondait encore la position de départ, et l'arrêt
    // (« va là où tu es ») renvoyait le volet en haut.
    const { commands, reading, withShutter, bridge } = await setup({ slowMs: 400, followMs: 50, readsAtEnd: true, stopLeadMs: 300 });
    const { device } = await withShutter();
    const real = () => bridge.shutters[0]!.position();
    // Une première course complète : NeoHome apprend le temps de course (environ 4 s).
    await commands.send(device.id, { action: "cover", value: { position: 0 } });
    await until(() => reading(device.id, "position") === 0, 8_000);
    // Puis il remonte, et on l'arrête à mi-course.
    await commands.send(device.id, { action: "cover", value: { position: 100 } });
    await new Promise((r) => setTimeout(r, 2_000));
    expect(reading(device.id, "position")).toBe(0); // la passerelle dit encore « en bas »
    const atStop = real();
    await commands.send(device.id, { action: "cover", value: { stop: true } });
    await new Promise((r) => setTimeout(r, 1_500));
    expect(real()).toBeGreaterThan(10); // pas renvoyé en bas…
    expect(real()).toBeLessThan(90); // …ni monté jusqu'en haut
    expect(Math.abs(real() - atStop)).toBeLessThanOrEqual(30);
    // Visé un poil en avant : il finit sa course un peu plus loin, il ne repart jamais en arrière.
    expect(real()).toBeGreaterThanOrEqual(atStop);
  }, 20_000);

  it("volet manœuvré au mur : NeoHome le voit sans rien demander", async () => {
    const { bridge, reading, withShutter } = await setup();
    const { device } = await withShutter();
    bridge.shutters[0]!.moveTo(12);
    await until(() => reading(device.id, "position") === 12);
    expect(reading(device.id, "positionTarget")).toBe(12);
  });

  it("prise derrière le pont : marche / arrêt", async () => {
    const { bridge, hub, wifi, home, commands, reading } = await setup();
    await hub.scan();
    const paired = await hub.pair({ id: bridge.id, pin: bridge.pin });
    const plug = paired.accessories.find((a) => a.profile?.kind === "plug")!;
    const view = await wifi.addHomeKit({ bridge: bridge.id, aid: plug.aid });
    expect(view).toMatchObject({ kind: "plug", canSwitch: true, readings: { on: false } });
    const device = home.repo.add({ name: "Prise", room: "salon", kind: "plug", integration: "wifi", externalId: view.id });
    await commands.send(device.id, { action: "power", value: true });
    expect(bridge.plug.on()).toBe(true);
    expect(reading(device.id, "on")).toBe(true);
    // Le pont lui-même n'est pas un appareil à suivre.
    await expect(wifi.addHomeKit({ bridge: bridge.id, aid: 1 })).rejects.toThrow(/ne sait pas encore piloter/);
    await expect(wifi.addHomeKit({ bridge: bridge.id, aid: 999 })).rejects.toThrow(/n'existe plus/);
  });

  it("après un redémarrage de NeoHome : la session se rouvre toute seule avec les clés gardées", async () => {
    const { bridge, make, withShutter, wifi, commands, home } = await setup();
    const { view, device } = await withShutter();
    wifi.stop();
    const again = make();
    expect(again.wifi.state().devices.map((d) => d.id)).toEqual([view.id]);
    expect(again.hub.state().bridges[0]).toMatchObject({ id: bridge.id, online: null, accessories: [] });
    bridge.shutters[0]!.moveTo(70);
    await again.wifi.pollAll();
    await until(() => again.wifi.state().devices[0]!.readings.position === 70);
    expect(again.hub.state().bridges[0]!.online).toBe(true);
    // La liste de ce que le pont expose est relue : on peut ajouter un autre volet sans appairer de nouveau.
    await until(() => again.hub.state().bridges[0]!.accessories.length === 4);
    // Et le pont pousse de nouveau ses changements.
    bridge.shutters[0]!.moveTo(20);
    await until(() => again.wifi.state().devices[0]!.readings.position === 20);
    const cmds = new CommandService(again.wifi["opts"].store, [again.wifi], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: () => null, minIntervalMs: 0 });
    await cmds.send(device.id, { action: "cover", value: { position: 100 } });
    expect(bridge.shutters[0]!.target()).toBe(100);
    void commands;
  });

  it("connexion coupée entre deux ordres : rouverte toute seule au suivant", async () => {
    const { bridge, hub, commands, reading, withShutter } = await setup();
    const { device } = await withShutter();
    (await hub.session(bridge.id)).close();
    expect(hub.connected(bridge.id)).toBe(false);
    await commands.send(device.id, { action: "cover", value: { position: 10 } });
    expect(bridge.shutters[0]!.target()).toBe(10);
    // La nouvelle session reçoit de nouveau ce que le pont pousse.
    await until(() => reading(device.id, "position") === 10);
    // Un client refermé pendant qu'il se connecte reste utilisable ensuite.
    const c = new HapClient({ host: "127.0.0.1", port: bridge.port });
    const first = c.accessories().catch((e: Error) => e.message);
    c.close();
    expect(await first).toMatch(/session HomeKit non ouverte/);
  });

  it("pont injoignable : volet signalé muet après plusieurs relèves, puis de retour", async () => {
    const { bridge, net, hub, wifi, reading, withShutter } = await setup();
    const { device } = await withShutter();
    const realPort = net.port;
    // Le pont redémarre sur un autre port où personne n'écoute : la session tombe, les relèves échouent.
    net.port = 9;
    await hub.scan();
    (await hub.session(bridge.id).catch(() => null))?.close();
    hub.stop();
    for (let i = 0; i < 3; i++) await wifi.pollAll();
    await until(() => wifi.state().devices[0]!.online === false);
    expect(reading(device.id, "nodeStatus")).toBe("Dead");
    expect(hub.state().bridges[0]).toMatchObject({ online: false, error: expect.stringMatching(/connexion impossible/) });
    // Il revient, annoncé sur son vrai port : NeoHome relit l'annonce et le retrouve.
    net.port = realPort;
    await wifi.pollAll();
    await until(() => wifi.state().devices[0]!.online === true);
    expect(reading(device.id, "nodeStatus")).toBe("Alive");
    expect(hub.bridge(bridge.id)!.port).toBe(realPort);
  });

  it("passerelle appairée sans volet suivi, débranchée puis revenue : reprise toute seule à la relève", async () => {
    // Cas du 21 (13/12) : après l'association d'un volet, la passerelle iDiamant quitte le Wi-Fi jusqu'à
    // ce qu'on la débranche ; au retour, NeoHome doit la retrouver et relire ses volets sans « Relire ».
    const { bridge, net, hub, wifi } = await setup();
    await hub.scan();
    await hub.pair({ id: bridge.id, pin: bridge.pin });
    const realPort = net.port;
    net.port = 9;
    await hub.scan();
    hub.stop();
    await wifi.pollAll();
    expect(hub.state().bridges[0]).toMatchObject({ online: false });
    net.port = realPort;
    await wifi.pollAll();
    await until(() => hub.state().bridges[0]!.online === true);
    await until(() => hub.state().bridges[0]!.accessories.some((a) => a.profile?.kind === "cover"));
  });

  it("pont qui ne répond plus : NeoHome espace ses tentatives (30 s, 1 min, 2 min…) au lieu de le harceler", async () => {
    // Cas du 21 (21/12/2026) : la passerelle iDiamant figée recevait une tentative toutes les 30 s.
    let t = Date.UTC(2027, 0, 1);
    const { bridge, net, hub, wifi } = await setup({ retryMs: 30_000, now: () => t });
    await hub.scan();
    await hub.pair({ id: bridge.id, pin: bridge.pin });
    const realPort = net.port;
    net.port = 9;
    await hub.scan();
    hub.stop();
    const opened: number[] = [];
    const session = hub.session.bind(hub);
    hub.session = (id: string) => {
      opened.push(t);
      return session(id);
    };
    // Une relève toutes les 30 s pendant 4 min : tentatives à 0 s, 30 s, 1 min 30, 3 min 30.
    for (let s = 0; s <= 240; s += 30) {
      t = Date.UTC(2027, 0, 1) + s * 1000;
      await wifi.pollAll();
    }
    expect(opened.map((x) => (x - Date.UTC(2027, 0, 1)) / 1000)).toEqual([0, 30, 90, 210]);
    // Il revient : à la tentative suivante, la session est rouverte et le rythme redevient normal.
    net.port = realPort;
    t = Date.UTC(2027, 0, 1) + 450_000;
    await wifi.pollAll();
    await until(() => hub.state().bridges[0]!.online === true);
  });

  it("retirer le pont : il redevient appairable, ses volets quittent la liste suivie", async () => {
    const { bridge, hub, wifi, withShutter, store } = await setup();
    await withShutter();
    await hub.unpair(bridge.id);
    expect(bridge.paired()).toBe(false);
    expect(hub.state().bridges).toEqual([]);
    expect(wifi.state().devices).toEqual([]);
    expect(store.setting<HomeKitBridgeConfig[]>("homekit.bridges", [])).toEqual([]);
    expect(hub.state().found[0]).toMatchObject({ taken: false, known: false });
  });
});

describe("HomeKit : volets dans les scénarios", () => {
  it("l'action « volet » d'un scénario passe par le même ordre, bornée et journalisée", async () => {
    const { bridge, commands, store, withShutter } = await setup();
    const { device } = await withShutter();
    expect(AutoAction.parse({ type: "cover", deviceId: device.id, position: 0 })).toEqual({ type: "cover", deviceId: device.id, position: 0 });
    expect(() => AutoAction.parse({ type: "cover", deviceId: device.id, position: 140 })).toThrow();
    await commands.send(device.id, { action: "cover", value: { position: 0 } }, "scénario Coucher du soleil");
    expect(bridge.shutters[0]!.target()).toBe(0);
    const last = store.recentCommands(1)[0]!;
    expect(last).toMatchObject({ deviceId: device.id, action: "cover", value: { position: 0 }, backend: "wifi", status: "ok", origin: "scénario Coucher du soleil" });
  });
});
