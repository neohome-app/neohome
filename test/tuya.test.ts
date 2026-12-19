import { randomBytes, createHmac } from "node:crypto";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { fakeTuyaDevice } from "./helpers/tuyaDevice.js";
import {
  CMD,
  crc32,
  decodeAnnounce,
  decodeMessage,
  dpsOf,
  ecbDecrypt,
  ecbEncrypt,
  encodeMessage,
  pack55aa,
  pack6699,
  sessionKey,
  solicitation,
  splitFrames,
  TUYA_UDP_KEY,
  tuyaActions,
  tuyaCommand,
  tuyaKey,
  tuyaProfile,
  tuyaReadings,
  TuyaSession,
  unpack55aa,
  unpack6699,
  type Dps,
  type TuyaVersion,
} from "../src/wifi/tuya.js";

const KEY = "0123456789abcdef";
const ID = "bf0123456789abcdefghij";

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});

async function setup(version: TuyaVersion, dps: Dps, key = KEY) {
  const dev = fakeTuyaDevice(version, dps, { key: KEY, id: ID });
  const port = await dev.listen();
  const session = new TuyaSession({ host: "127.0.0.1", port, id: ID, key, version }, { heartbeatMs: 0, timeoutMs: 800 });
  cleanup.push(() => session.close(), () => dev.close());
  return { dev, session };
}

describe("Tuya local : trames", () => {
  it("CRC32 standard", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  it("55AA : la longueur compte du code retour jusqu'à la fin, le CRC couvre tout ce qui précède", () => {
    const f = pack55aa({ seq: 7, cmd: CMD.DP_QUERY, payload: Buffer.from("abcd") });
    expect(f.subarray(0, 4).toString("hex")).toBe("000055aa");
    expect(f.readUInt32BE(12)).toBe(4 + 4 + 4);
    expect(f.subarray(-4).toString("hex")).toBe("0000aa55");
    expect(f.readUInt32BE(f.length - 8)).toBe(crc32(f.subarray(0, f.length - 8)));
    expect(unpack55aa(f, { retcode: false })).toEqual({ seq: 7, cmd: CMD.DP_QUERY, retcode: null, payload: Buffer.from("abcd") });
  });

  it("55AA abîmée ou signée avec une autre clé : refusée", () => {
    const f = pack55aa({ seq: 1, cmd: 7, payload: Buffer.from("abcd") });
    f[17] = f[17]! ^ 0xff;
    expect(() => unpack55aa(f, { retcode: false })).toThrow(/abîmée/);
    const signed = pack55aa({ seq: 1, cmd: 7, payload: Buffer.from("abcd") }, tuyaKey(KEY));
    expect(() => unpack55aa(signed, { hmacKey: tuyaKey("fedcba9876543210"), retcode: false })).toThrow(/clé locale/);
  });

  it("6699 : aller-retour, code retour dans la partie chiffrée, autre clé refusée", () => {
    const key = tuyaKey(KEY);
    const f = pack6699({ seq: 3, cmd: CMD.STATUS, retcode: 0, payload: Buffer.from('{"dps":{"1":true}}') }, key);
    expect(f.subarray(0, 4).toString("hex")).toBe("00006699");
    expect(f.subarray(-4).toString("hex")).toBe("00009966");
    expect(f.readUInt32BE(14)).toBe(f.length - 18 - 4);
    expect(unpack6699(f, key, { retcode: true })).toEqual({ seq: 3, cmd: CMD.STATUS, retcode: 0, payload: Buffer.from('{"dps":{"1":true}}') });
    expect(() => unpack6699(f, tuyaKey("fedcba9876543210"), { retcode: true })).toThrow(/clé locale/);
  });

  it("découpe un flux TCP : trames collées, coupées en deux, octets parasites", () => {
    const a = pack55aa({ seq: 1, cmd: 9, payload: Buffer.alloc(0) });
    const b = pack6699({ seq: 2, cmd: 8, payload: Buffer.from("x") }, tuyaKey(KEY));
    const stream = Buffer.concat([Buffer.from("zz"), a, b, a.subarray(0, 10)]);
    const { frames, rest } = splitFrames(stream);
    expect(frames).toHaveLength(2);
    expect(frames[0]!.equals(a)).toBe(true);
    expect(frames[1]!.equals(b)).toBe(true);
    expect(rest.equals(a.subarray(0, 10))).toBe(true);
    expect(splitFrames(Buffer.concat([rest, a.subarray(10)])).frames).toHaveLength(1);
  });

  it.each(["3.3", "3.4", "3.5"] as const)("%s : un ordre est chiffré, et rien de son contenu ne passe en clair", (v) => {
    const key = tuyaKey(KEY);
    const wire = encodeMessage(v, key, 1, CMD.CONTROL, Buffer.from('{"dps":{"1":true}}'));
    expect(wire.includes(Buffer.from("dps"))).toBe(false);
    // L'en-tête de version est en clair en 3.3, chiffré avec le reste ensuite.
    expect(wire.includes(Buffer.from(v))).toBe(v === "3.3");
  });

  it("3.3 : état poussé sans code retour (certains appareils)", () => {
    const key = tuyaKey(KEY);
    const body = Buffer.concat([Buffer.from("3.3"), Buffer.alloc(12), ecbEncrypt(key, Buffer.from('{"dps":{"1":false}}'))]);
    const f = decodeMessage("3.3", key, pack55aa({ seq: 5, cmd: CMD.STATUS, payload: body }));
    expect(dpsOf(f.payload)).toEqual({ "1": false });
  });

  it("clé locale : 16 caractères, sinon refus clair", () => {
    expect(tuyaKey(KEY)).toHaveLength(16);
    expect(() => tuyaKey("trop-court")).toThrow(/16 caractères/);
  });
});

describe("Tuya local : annonces sur le réseau", () => {
  const info = { ip: "192.168.1.57", gwId: ID, active: 2, ability: 0, mode: 0, encrypt: true, productKey: "keyabcdefgh12345", version: "3.4" };

  it("ancienne annonce en clair (port 6666)", () => {
    const d = pack55aa({ seq: 0, cmd: 0, retcode: 0, payload: Buffer.from(JSON.stringify({ ...info, version: "3.1", encrypt: false })) });
    expect(decodeAnnounce(d)).toEqual({ id: ID, ip: "192.168.1.57", version: "3.1", productKey: "keyabcdefgh12345", encrypted: false });
  });

  it("annonce chiffrée avec la clé commune (port 6667, 3.3 et 3.4)", () => {
    const d = pack55aa({ seq: 0, cmd: CMD.UDP_NEW, retcode: 0, payload: ecbEncrypt(TUYA_UDP_KEY, Buffer.from(JSON.stringify(info))) });
    expect(decodeAnnounce(d)).toEqual({ id: ID, ip: "192.168.1.57", version: "3.4", productKey: "keyabcdefgh12345", encrypted: true });
  });

  it("annonce 3.5 (trame 6699), avec ou sans code retour", () => {
    const json = Buffer.from(JSON.stringify({ ...info, version: "3.5" }));
    expect(decodeAnnounce(pack6699({ seq: 0, cmd: CMD.UDP_NEW, retcode: 0, payload: json }, TUYA_UDP_KEY))?.version).toBe("3.5");
    expect(decodeAnnounce(pack6699({ seq: 0, cmd: CMD.UDP_NEW, payload: json }, TUYA_UDP_KEY))?.id).toBe(ID);
  });

  it("autre chose qu'une annonce : ignoré", () => {
    expect(decodeAnnounce(Buffer.from("bonjour"))).toBeNull();
    expect(decodeAnnounce(pack55aa({ seq: 0, cmd: 0, retcode: 0, payload: Buffer.from('{"rien":1}') }))).toBeNull();
  });

  it("appel pour les appareils 3.5 qui ne s'annoncent plus d'eux-mêmes", () => {
    const f = unpack6699(solicitation("192.168.1.10"), TUYA_UDP_KEY, { retcode: false });
    expect(f.cmd).toBe(CMD.REQ_DEVINFO);
    expect(JSON.parse(f.payload.toString())).toEqual({ from: "app", ip: "192.168.1.10" });
  });
});

describe.each(["3.3", "3.4", "3.5"] as const)("Tuya local %s : connexion à l'appareil", (version) => {
  it("lit l'état complet", async () => {
    const { session } = await setup(version, { "1": true, "18": 120, "19": 265, "20": 2301 });
    expect(await session.status()).toEqual({ "1": true, "18": 120, "19": 265, "20": 2301 });
    expect(session.connected).toBe(true);
  });

  it("donne un ordre, que l'appareil confirme en poussant son nouvel état", async () => {
    const { session, dev } = await setup(version, { "1": false });
    const pushed: Dps[] = [];
    session.on("dps", (d) => pushed.push(d));
    await session.set({ "1": true });
    await expect.poll(() => pushed).toEqual([{ "1": true }]);
    expect(dev.dps["1"]).toBe(true);
    const order = dev.seen.at(-1)!;
    // Avant la 3.4, l'ordre porte l'identifiant de l'appareil ; depuis, il est sous « data ».
    expect(order.cmd).toBe(version === "3.3" ? CMD.CONTROL : CMD.CONTROL_NEW);
    expect(order.json).toMatchObject(version === "3.3" ? { devId: ID, dps: { "1": true } } : { protocol: 5, data: { dps: { "1": true } } });
  });

  it("reçoit un changement fait ailleurs (bouton de la prise, appli)", async () => {
    const { session, dev } = await setup(version, { "1": false });
    await session.status();
    const pushed: Dps[] = [];
    session.on("dps", (d) => pushed.push(d));
    dev.push({ "1": true });
    await expect.poll(() => pushed).toEqual([{ "1": true }]);
  });

  it("mauvaise clé locale : erreur claire, pas d'attente sans fin", async () => {
    const { session } = await setup(version, { "1": true }, "fedcba9876543210");
    await expect(session.status()).rejects.toThrow(/clé locale|ne répond pas|fermée/);
    expect(session.connected).toBe(false);
  });

  it("se reconnecte tout seul après une coupure", async () => {
    const { session } = await setup(version, { "1": true });
    await session.status();
    session.close();
    expect(session.connected).toBe(false);
    expect(await session.status()).toEqual({ "1": true });
  });
});

describe("Tuya local : appareil injoignable", () => {
  it("rien n'écoute à cette adresse", async () => {
    const session = new TuyaSession({ host: "127.0.0.1", port: 1, id: ID, key: KEY, version: "3.3" }, { heartbeatMs: 0, timeoutMs: 500 });
    await expect(session.status()).rejects.toThrow(/impossible|pas de réponse/);
  });
});

describe("Tuya : points de données → NeoHome", () => {
  it("prise avec mesure : marche, watts, ampères, volts", () => {
    const dps = { "1": true, "9": 0, "17": 3, "18": 1152, "19": 2650, "20": 2301 };
    const p = tuyaProfile(dps);
    expect(p).toMatchObject({ kind: "plug", power: "1", metering: true });
    expect(tuyaReadings(p, dps)).toEqual({ on: true, powerW: 265, currentA: 1.152, voltage: 230.1 });
    expect(tuyaActions(p)).toEqual({ power: true });
    expect(tuyaCommand({ action: "power", value: false }, p)).toEqual({ "1": false });
  });

  it("prise simple : pas de mesure", () => {
    const p = tuyaProfile({ "1": false, "9": 0 });
    expect(p).toMatchObject({ kind: "plug", metering: false });
    expect(tuyaReadings(p, { "1": false })).toEqual({ on: false });
  });

  it("ampoule à blancs réglables : luminosité en %, blanc en kelvins", () => {
    const dps = { "20": true, "21": "white", "22": 1000, "23": 0 };
    const p = tuyaProfile(dps);
    expect(p.kind).toBe("light");
    expect(tuyaActions(p)).toEqual({ power: true, light: { brightness: true, color: false, kelvin: { min: 2700, max: 6500 } } });
    expect(tuyaReadings(p, dps)).toEqual({ on: true, brightness: 100, colorTemp: 2700, lightMode: "white" });
    expect(tuyaReadings(p, { ...dps, "22": 10, "23": 1000 })).toMatchObject({ brightness: 1, colorTemp: 6500 });
    expect(tuyaCommand({ action: "light", value: { brightness: 50 } }, p)).toEqual({ "20": true, "22": 500 });
    expect(tuyaCommand({ action: "light", value: { kelvin: 6500 } }, p)).toEqual({ "20": true, "21": "white", "23": 1000 });
    expect(tuyaCommand({ action: "light", value: { on: false } }, p)).toEqual({ "20": false });
  });

  it("ampoule couleur : #rrggbb ↔ teinte, saturation, valeur", () => {
    const dps = { "20": true, "21": "colour", "22": 1000, "23": 500, "24": "000003e803e8" };
    const p = tuyaProfile(dps);
    expect(tuyaActions(p).light?.color).toBe(true);
    expect(tuyaReadings(p, dps)).toMatchObject({ on: true, color: "#ff0000", lightMode: "color" });
    expect(tuyaCommand({ action: "light", value: { color: "#00ff00" } }, p)).toEqual({ "20": true, "21": "colour", "24": "007803e803e8" });
    expect(tuyaCommand({ action: "light", value: { color: "#0000ff", brightness: 50 } }, p)["24"]).toBe("00f003e801f4");
  });

  it("ancienne ampoule (points 1 à 5) et appareil inconnu", () => {
    const old = tuyaProfile({ "1": true, "2": "white", "3": 255, "4": 255 });
    expect(old.light?.generation).toBe("old");
    expect(tuyaReadings(old, { "1": true, "2": "white", "3": 255, "4": 255 })).toEqual({ on: true, brightness: 100, colorTemp: 6500, lightMode: "white" });
    expect(tuyaCommand({ action: "light", value: { brightness: 1 } }, old)).toEqual({ "1": true, "3": 25 });
    const unknown = tuyaProfile({ "101": "x" });
    expect(unknown.kind).toBe("unknown");
    expect(tuyaActions(unknown)).toEqual({});
    expect(() => tuyaCommand({ action: "power", value: true }, unknown)).toThrow(/marche \/ arrêt/);
  });
});
