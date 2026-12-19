import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { CommandService } from "../src/commands/service.js";
import { parseRegistry } from "../src/devices.js";
import { openHome } from "../src/home.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";
import { WifiManager, type WifiDeviceConfig } from "../src/wifi/manager.js";
import { TuyaSession, type Dps, type TuyaAnnounce, type TuyaVersion } from "../src/wifi/tuya.js";
import { TuyaHub, type TuyaListener } from "../src/wifi/tuyaHub.js";
import { fakeTuyaDevice, LSC_BULB, LSC_CAMERA } from "./helpers/tuyaDevice.js";

const KEY = "0123456789abcdef";
const DEV = "bf97a4620ea1d30f8ackux";
const HOST = "192.168.0.26";
/** Ce que la prise LSC d'Action répond pour de vrai (relevé du 28/11/2026, protocole 3.5). */
const LSC_PLUG: Dps = { "1": false, "9": 0, "18": 0, "19": 0, "20": 2271, "21": 1, "22": 569, "23": 27176, "24": 14935, "25": 2780, "26": 0, "38": "memory", "39": false, "40": "relay", "41": false, "44": "" };

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup(version: TuyaVersion, dps: Dps, deviceKey = KEY, extra: { ptzMaxMs?: number } = {}) {
  const dev = fakeTuyaDevice(version, { ...dps }, { key: deviceKey, id: DEV });
  const port = await dev.listen();
  const store = new Store(":memory:");
  const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
  const ingest = new Ingest(store, "zwave", home.devices);
  // Le faux appareil écoute sur cette machine : on lui parle là, quelle que soit l'adresse annoncée.
  const wifi = new WifiManager({ store, devices: () => home.devices, ingest, ...extra, tuyaSession: (t) => new TuyaSession({ ...t, host: "127.0.0.1", port }, { heartbeatMs: 0, timeoutMs: 800 }) });
  const commands = new CommandService(store, [wifi], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: (id) => (store.readingsFor(id).find((r) => r.key === "nodeStatus")?.value as string) ?? null, minIntervalMs: 0 });
  cleanup.push(() => dev.close(), () => wifi.stop());
  const reading = (id: string, key: string) => store.readingsFor(id).find((r) => r.key === key)?.value;
  return { dev, store, home, wifi, commands, reading };
}
const target = (versions: TuyaVersion[] = ["3.5", "3.3", "3.4"]) => ({ devId: DEV, key: KEY, host: HOST, versions, name: "LSC Power Plug FR incl. Power meter", model: "LSC Power Plug FR incl. Power meter" });

describe("Wi-Fi local : appareils Tuya", () => {
  it("ajoute la prise LSC : reconnue comme prise avec mesure, sa clé ne sort pas du serveur", async () => {
    const { wifi, store } = await setup("3.5", LSC_PLUG);
    const view = await wifi.addTuya(target());
    expect(view).toMatchObject({ id: `tuya-${DEV}`, type: "tuya", name: "LSC Power Plug FR incl. Power meter", host: HOST, kind: "plug", online: true, canSwitch: true, owner: null });
    expect(view.readings).toEqual({ on: false, powerW: 0, currentA: 0, voltage: 227.1 });
    expect(JSON.stringify(wifi.state())).not.toContain(KEY);
    // Gardée avec les réglages, pour reparler à la prise après un redémarrage.
    const saved = store.setting<WifiDeviceConfig[]>("wifi.devices", []);
    expect(saved[0]!.tuya).toMatchObject({ devId: DEV, key: KEY, version: "3.5", profile: { kind: "plug", power: "1", metering: true } });
  });

  it("essaie les versions du protocole dans l'ordre et garde celle qui répond", async () => {
    const { wifi, store } = await setup("3.4", LSC_PLUG);
    await wifi.addTuya(target(["3.5", "3.3", "3.4"]));
    expect(store.setting<WifiDeviceConfig[]>("wifi.devices", [])[0]!.tuya!.version).toBe("3.4");
  });

  it("clé qui ne correspond pas à l'appareil : refus clair, rien n'est ajouté", async () => {
    const { wifi } = await setup("3.5", LSC_PLUG, "fedcba9876543210");
    await expect(wifi.addTuya(target(["3.5"]))).rejects.toThrow(/ne répond pas en local/);
    expect(wifi.state().devices).toEqual([]);
  });

  it("appareil que NeoHome ne sait pas encore piloter : refusé", async () => {
    const { wifi } = await setup("3.5", { "101": "x", "102": 3 });
    await expect(wifi.addTuya(target(["3.5"]))).rejects.toThrow(/ne sait pas encore piloter/);
    expect(wifi.state().devices).toEqual([]);
  });

  it("dans la maison : allumer depuis NeoHome, et suivre un changement fait sur la prise", async () => {
    const { wifi, home, commands, dev, reading } = await setup("3.5", LSC_PLUG);
    await wifi.addTuya(target());
    const d = home.repo.add({ name: "Prise bureau", room: "salon", kind: "plug", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC Power Plug" });
    wifi.replay(`tuya-${DEV}`);
    expect(reading(d.id, "on")).toBe(false);
    expect(reading(d.id, "voltage")).toBe(227.1);
    expect(await commands.actions(d, true)).toMatchObject({ power: true });

    await commands.send(d.id, { action: "power", value: true });
    await expect.poll(() => reading(d.id, "on")).toBe(true);
    expect(dev.dps["1"]).toBe(true);

    // Bouton de la prise, ou appli Smart Life : l'appareil pousse son état, NeoHome suit.
    dev.push({ "1": false, "19": 0 });
    await expect.poll(() => reading(d.id, "on")).toBe(false);
    // Une mesure qui bouge toute seule (0,1 W par unité).
    dev.push({ "19": 1234 });
    await expect.poll(() => reading(d.id, "powerW")).toBe(123.4);
  });

  it("relève : relit l'état ; appareil débranché : signalé hors ligne après trois échecs", async () => {
    const { wifi, home, dev, reading } = await setup("3.3", { "1": true, "19": 50, "20": 2300 });
    await wifi.addTuya(target(["3.3"]));
    const d = home.repo.add({ name: "Prise", room: "salon", kind: "plug", integration: "wifi", externalId: `tuya-${DEV}`, model: "Tuya" });
    wifi.replay(`tuya-${DEV}`);
    dev.dps["19"] = 80;
    await wifi.pollTuya(`tuya-${DEV}`);
    expect(reading(d.id, "powerW")).toBe(8);
    await dev.close();
    for (let i = 0; i < 3; i++) await wifi.pollTuya(`tuya-${DEV}`);
    expect(wifi.state().devices[0]).toMatchObject({ online: false });
    expect(reading(d.id, "nodeStatus")).toBe("Dead");
  });

  it("retirer l'appareil ferme sa connexion et oublie sa clé", async () => {
    const { wifi, store } = await setup("3.5", LSC_PLUG);
    await wifi.addTuya(target());
    expect(wifi.hasTuya(DEV)).toBe(true);
    wifi.remove(`tuya-${DEV}`);
    expect(wifi.hasTuya(DEV)).toBe(false);
    expect(JSON.stringify(store.setting("wifi.devices", []))).not.toContain(KEY);
  });

  it("caméra LSC : ajoutée comme caméra, réglages lus, modifiés, et suivis quand on les change dans l'appli", async () => {
    const { wifi, home, dev, reading } = await setup("3.5", LSC_CAMERA);
    const view = await wifi.addTuya({ ...target(), name: "3225722 LSC SMART indoor PTZ camera", model: "3225722 LSC SMART indoor PTZ camera" });
    expect(view).toMatchObject({ kind: "camera", online: true, canSwitch: false });
    const d = home.repo.add({ name: "Caméra salon", room: "salon", kind: "camera", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC PTZ" });
    wifi.replay(`tuya-${DEV}`);
    expect(wifi.isCamera(d)).toBe(true);
    expect(reading(d.id, "camPrivate")).toBe(false);

    const cam = wifi.cameraView(d);
    expect(cam).toMatchObject({ online: true, ptz: true, info: [{ key: "sd", value: "absente" }] });
    expect(cam.settings).toHaveLength(20);
    expect(JSON.stringify(cam)).not.toContain(KEY);

    const after = await wifi.cameraSet(d, "private", true);
    expect(dev.dps["105"]).toBe(true);
    expect(after.settings.find((s) => s.key === "private")!.value).toBe(true);
    await expect.poll(() => reading(d.id, "camPrivate")).toBe(true);
    await expect(wifi.cameraSet(d, "nightVision", "9")).rejects.toThrow(/Choix inconnu/);
    expect(dev.dps["108"]).toBe("0");

    // Réglage changé dans Smart Life : la caméra le pousse, NeoHome suit.
    dev.push({ "108": "2", "105": false });
    await expect.poll(() => wifi.cameraView(d).settings.find((s) => s.key === "nightVision")!.value).toBe("2");
    await expect.poll(() => reading(d.id, "camPrivate")).toBe(false);
  });

  it("caméra LSC : rotation, arrêt, et arrêt automatique si l'ordre d'arrêt se perd", async () => {
    const { home, dev, wifi } = await setup("3.5", LSC_CAMERA, KEY, { ptzMaxMs: 60 });
    await wifi.addTuya(target());
    const d = home.repo.add({ name: "Caméra", room: "salon", kind: "camera", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC PTZ" });
    dev.dps["116"] = false;
    await wifi.cameraMove(d, "left");
    await expect.poll(() => dev.dps["119"]).toBe("6");
    await wifi.cameraMove(d, "stop");
    await expect.poll(() => dev.dps["116"]).toBe(true);
    // Un départ arrivé après l'arrêt qui le suivait (numéros d'ordre) est écarté : la caméra ne repart pas.
    dev.dps["119"] = "x";
    await wifi.cameraMove(d, "stop", 12);
    await wifi.cameraMove(d, "right", 11);
    await new Promise((r) => setTimeout(r, 60));
    expect(dev.dps["119"]).toBe("x");
    await wifi.cameraMove(d, "right", 13);
    await expect.poll(() => dev.dps["119"]).toBe("2");
    await wifi.cameraMove(d, "stop", 14);
    // Sans ordre d'arrêt : NeoHome arrête la caméra de lui-même.
    dev.dps["116"] = false;
    await wifi.cameraMove(d, "up");
    await expect.poll(() => dev.dps["119"]).toBe("0");
    await expect.poll(() => dev.dps["116"]).toBe(true);
  });

  it("caméra LSC : un pas (appui bref) s'arrête tout seul, et un appui long qui suit garde la main", async () => {
    const { home, dev, wifi } = await setup("3.5", LSC_CAMERA, KEY, { ptzMaxMs: 5000 });
    await wifi.addTuya(target());
    const d = home.repo.add({ name: "Caméra", room: "salon", kind: "camera", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC PTZ" });
    // Un pas : départ, puis arrêt par NeoHome après le temps donné, sans second ordre de l'écran.
    dev.dps["116"] = false;
    await wifi.cameraMove(d, "left", 1, 40);
    await expect.poll(() => dev.dps["119"]).toBe("6");
    await expect.poll(() => dev.dps["116"]).toBe(true);
    // Appui gardé : la rotation continue remplace le pas, son arrêt automatique ne tombe plus.
    dev.dps["116"] = false;
    await wifi.cameraMove(d, "right", 2, 40);
    await wifi.cameraMove(d, "right", 3);
    await new Promise((r) => setTimeout(r, 120));
    expect(dev.dps["116"]).toBe(false);
    await wifi.cameraMove(d, "stop", 4);
    await expect.poll(() => dev.dps["116"]).toBe(true);
  });

  it("caméra LSC : un glissement sur l'image fait tourner puis incliner, et s'arrête tout seul", async () => {
    const { home, dev, wifi } = await setup("3.5", LSC_CAMERA, KEY, { ptzMaxMs: 5000 });
    await wifi.addTuya(target());
    const d = home.repo.add({ name: "Caméra", room: "salon", kind: "camera", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC PTZ" });
    dev.dps["116"] = false;
    // Un quarantième d'image vers la gauche, un peu vers le haut : deux mouvements courts, l'un après l'autre.
    const plan = await wifi.cameraNudge(d, -0.025, 0.03);
    expect(plan).toEqual({ panMs: 100, tiltMs: 105 });
    await expect.poll(() => dev.dps["119"]).toBe("6");
    await expect.poll(() => dev.dps["119"]).toBe("0");
    dev.dps["116"] = false;
    await expect.poll(() => dev.dps["116"]).toBe(true);
    // Trop petit pour que la caméra réagisse : rien ne part.
    dev.dps["119"] = "x";
    expect(await wifi.cameraNudge(d, 0.01, 0)).toEqual({ panMs: 0, tiltMs: 0 });
    await new Promise((r) => setTimeout(r, 60));
    expect(dev.dps["119"]).toBe("x");
    // Une flèche pendant un glissement reprend la main : le glissement n'enverra plus son arrêt.
    await wifi.cameraNudge(d, 1, 0);
    await expect.poll(() => dev.dps["119"]).toBe("2");
    await wifi.cameraMove(d, "stop");
    await expect.poll(() => dev.dps["116"]).toBe(true);
  });

  it("caméra LSC : glissement suivi, la caméra part pendant le geste et s'arrête à la distance voulue", async () => {
    const { home, dev, wifi } = await setup("3.5", LSC_CAMERA, KEY);
    await wifi.addTuya(target());
    const d = home.repo.add({ name: "Caméra", room: "salon", kind: "camera", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC PTZ" });
    dev.dps["116"] = false;
    dev.dps["119"] = "x";
    // Début du geste, encore trop court : rien ne part.
    expect(await wifi.cameraGlide(d, 1, 0.01, 0)).toEqual({ leftMs: 40 });
    expect(dev.dps["119"]).toBe("x");
    // Le geste grandit (un vingtième d'image vers la droite) : la caméra part tout de suite, sans attendre le lâcher.
    const { leftMs } = await wifi.cameraGlide(d, 1, 0.05, 0);
    expect(leftMs).toBeGreaterThan(100);
    await expect.poll(() => dev.dps["119"]).toBe("2");
    expect(dev.dps["116"]).toBe(false);
    // Elle s'arrête d'elle-même une fois la distance faite.
    await expect.poll(() => dev.dps["116"]).toBe(true);
    // Amplitude réglée à la moitié : moitié moins de rotation pour le même geste.
    expect((await wifi.cameraGlide(d, 2, 0.5, 0, 0.5)).leftMs).toBeGreaterThan(900);
    expect((await wifi.cameraGlide(d, 2, 0.5, 0, 0.5)).leftMs).toBeLessThanOrEqual(1000);
    // Geste abandonné : arrêt sur place.
    dev.dps["116"] = false;
    expect(await wifi.cameraGlide(d, 2, 0, 0, 1, { hold: true })).toEqual({ leftMs: 0 });
    await expect.poll(() => dev.dps["116"]).toBe(true);
    // Une flèche reprend la main sur un glissement suivi.
    await wifi.cameraGlide(d, 3, 1, 0);
    await wifi.cameraMove(d, "left");
    await expect.poll(() => dev.dps["119"]).toBe("6");
    await wifi.cameraMove(d, "stop");
  });

  it("une prise n'a pas de réglages de caméra", async () => {
    const { wifi, home } = await setup("3.5", LSC_PLUG);
    await wifi.addTuya(target());
    const d = home.repo.add({ name: "Prise", room: "salon", kind: "plug", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC" });
    expect(wifi.isCamera(d)).toBe(false);
    expect(() => wifi.cameraView(d)).toThrow(/n'est pas une caméra/);
    await expect(wifi.cameraMove(d, "left")).rejects.toThrow(/n'est pas une caméra/);
  });

  it("ampoule LSC : scène, minuterie et option, en local ; le blanc reprend la main ensuite", async () => {
    const { wifi, home, commands, dev, reading } = await setup("3.5", LSC_BULB);
    await wifi.addTuya(target());
    const d = home.repo.add({ name: "Lampe chambre", room: "salon", kind: "light", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC Smart A60 Spiral" });
    wifi.replay(`tuya-${DEV}`);
    expect(reading(d.id, "colorTemp")).toBe(4220);
    expect(wifi.lightExtras(d)).toMatchObject({ scene: null, timer: { remaining: 0 } });

    expect((await wifi.lightScene(d, "read")).scene).toBe("read");
    expect(dev.dps).toMatchObject({ "20": true, "21": "scene", "25": "010e0d0000000000000003e801f4" });
    await expect.poll(() => reading(d.id, "lightMode")).toBe("scene");

    expect((await wifi.lightTimer(d, 900)).timer).toEqual({ remaining: 900, max: 86_400 });
    expect(dev.dps["26"]).toBe(900);
    dev.push({ "26": 840 }); // la lampe décompte et le dit
    await expect.poll(() => wifi.lightExtras(d).timer!.remaining).toBe(840);
    expect((await wifi.lightOption(d, "quiet", true)).options[0]!.value).toBe(true);
    await expect(wifi.lightScene(d, "disco")).rejects.toThrow(/Scène inconnue/);

    // Régler un blanc sort de la scène.
    await commands.send(d.id, { action: "light", value: { kelvin: 6500 } });
    expect(dev.dps).toMatchObject({ "21": "white", "23": 1000 });
    await expect.poll(() => wifi.lightExtras(d).scene).toBeNull();
  });

  it("une prise n'a ni scène ni minuterie", async () => {
    const { wifi, home } = await setup("3.5", LSC_PLUG);
    await wifi.addTuya(target());
    const d = home.repo.add({ name: "Prise", room: "salon", kind: "plug", integration: "wifi", externalId: `tuya-${DEV}`, model: "LSC" });
    expect(wifi.lightExtras(d)).toEqual({ scenes: [], scene: null, timer: null, options: [] });
    await expect(wifi.lightTimer(d, 60)).rejects.toThrow(/n'a pas ce réglage/);
  });

  it("l'appareil change d'adresse : suivi", async () => {
    const { wifi } = await setup("3.5", LSC_PLUG);
    await wifi.addTuya(target());
    wifi.tuyaMoved(DEV, "192.168.0.99");
    expect(wifi.state().devices[0]!.host).toBe("192.168.0.99");
    wifi.tuyaMoved(DEV, "8.8.8.8"); // adresse hors de la maison : ignorée
    expect(wifi.state().devices[0]!.host).toBe("192.168.0.99");
  });
});

const ACCESS_ID = "abcdefghij0123456789";
const ACCESS_SECRET = "0123456789abcdef0123456789abcdef";

/** Faux cloud Tuya (API du projet de l'utilisateur, centre de données Europe centrale). */
function fakeCloud(devices: Array<Record<string, unknown>>) {
  const state = { tokens: 0, expire: 7200 };
  const ok = (result: unknown) => new Response(JSON.stringify({ success: true, result }));
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const h = (init?.headers ?? {}) as Record<string, string>;
    if (!url.startsWith("https://openapi.tuyaeu.com") || h.client_id !== ACCESS_ID) return new Response(JSON.stringify({ success: false, code: 1005, msg: "clientId is invalid" }));
    if (url.includes("/v1.0/token")) return (state.tokens++, ok({ access_token: `JETON-${state.tokens}`, expire_time: state.expire, uid: "u1" }));
    if (url.includes("/associated-users/devices")) return ok({ devices, has_more: false });
    return new Response(JSON.stringify({ success: false, code: 1108, msg: "uri path invalid" }));
  }) as unknown as typeof fetch;
  return { f, state };
}

function hub(devices: Array<Record<string, unknown>>, store = new Store(":memory:")) {
  const cloud = fakeCloud(devices);
  let announce: (a: TuyaAnnounce) => void = () => {};
  let solicited = 0;
  const listen: TuyaListener = (on) => ((announce = on), { solicit: () => void solicited++, close: () => {} });
  const h = new TuyaHub({ store, fetch: cloud.f, listen });
  h.start();
  cleanup.push(() => h.stop());
  return { h, cloud, store, announce: (a: TuyaAnnounce) => announce(a), solicited: () => solicited, link: () => h.linkProject(ACCESS_ID, ACCESS_SECRET) };
}
const PLUG = { id: DEV, name: "LSC Power Plug FR incl. Power meter", local_key: KEY, category: "cz", product_id: "p1", product_name: "LSC Power Plug FR incl. Power meter", online: true, sub: false };

describe("projet Tuya relié", () => {
  it("projet relié, puis les appareils du compte arrivent ; clé et secret ne sortent jamais", async () => {
    const { h, store, announce, link } = hub([PLUG]);
    expect(h.state()).toMatchObject({ connected: false, devices: [] });
    const st = await link();
    expect(st).toMatchObject({ connected: true, error: null });
    // L'appareil est dans le compte, mais pas encore vu sur le réseau de la maison.
    expect(st.devices).toEqual([{ id: DEV, name: PLUG.name, product: PLUG.product_name, host: null, version: null, sub: false }]);
    expect(() => h.resolve(DEV)).toThrow(/ne s'est pas signalé sur le réseau/);
    announce({ id: DEV, ip: HOST, version: "3.5", productKey: "k", encrypted: true });
    expect(h.state().devices[0]).toMatchObject({ host: HOST, version: "3.5" });
    expect(h.resolve(DEV)).toEqual({ devId: DEV, key: KEY, host: HOST, versions: ["3.5", "3.3", "3.4"], name: PLUG.name, model: PLUG.product_name });
    // Ni la clé, ni le secret, ni le jeton ne figurent dans ce que reçoit l'interface.
    expect(JSON.stringify(h.state())).not.toMatch(new RegExp(`${KEY}|${ACCESS_SECRET}|JETON-1`));
    // Le projet survit à un redémarrage.
    const again = new TuyaHub({ store, fetch: fakeCloud([]).f });
    expect(again.state()).toMatchObject({ connected: true });
  });

  it("un ancien lien (d'avant le projet Tuya) est ignoré, sans erreur", () => {
    const store = new Store(":memory:");
    store.setSetting("tuya.account", { accessToken: "x", refreshToken: "y", expiresAt: 0, uid: "u", endpoint: "https://exemple", username: "moi" });
    const h = new TuyaHub({ store });
    expect(h.state()).toMatchObject({ connected: false, username: null });
  });

  it("annonce venue d'une adresse hors de la maison : ignorée", async () => {
    const { h, announce, link } = hub([PLUG]);
    await link();
    announce({ id: DEV, ip: "203.0.113.9", version: "3.5", productKey: null, encrypted: true });
    expect(h.state().devices[0]!.host).toBeNull();
  });

  it("jeton d'accès périmé : redemandé tout seul avant de relire les appareils", async () => {
    const { h, cloud, solicited, link } = hub([PLUG]);
    cloud.state.expire = 30; // périmé dans moins d'une minute : à redemander
    await link();
    const before = cloud.state.tokens;
    cloud.state.expire = 7200;
    await h.refresh();
    expect(cloud.state.tokens).toBe(before + 1);
    await h.refresh();
    expect(cloud.state.tokens).toBe(before + 1); // le nouveau jeton vaut deux heures
    expect(solicited()).toBeGreaterThan(0); // on rappelle les appareils qui ne s'annoncent pas seuls
  });

  it("appareil derrière une passerelle, ou sans clé : explication plutôt qu'un ajout raté", async () => {
    const { h, link } = hub([{ ...PLUG, id: "sub1", name: "Capteur", sub: true }, { ...PLUG, id: "nokey", name: "Sans clé", local_key: "" }]);
    await link();
    expect(() => h.resolve("sub1")).toThrow(/passerelle/);
    expect(() => h.resolve("nokey")).toThrow(/pas donné de clé/);
    expect(() => h.resolve("inconnu")).toThrow(/pas dans le projet/);
  });

  it("délier le projet : plus rien de gardé", async () => {
    const { h, store, link } = hub([PLUG]);
    await link();
    h.logout();
    expect(h.state()).toMatchObject({ connected: false, devices: [], refreshedAt: null });
    expect(store.setting("tuya.account", "x")).toBeNull();
  });
});
