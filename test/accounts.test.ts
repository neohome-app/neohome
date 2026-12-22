import { EventEmitter } from "node:events";
import { get as httpGet } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildActivity } from "../src/activity.js";
import { Auth, hashPassword, type AuthMode } from "../src/auth.js";
import { pickAdmin, resetLink } from "../src/tools/reset-admin.js";
import { SceneRepo } from "../src/automation/scenes.js";
import { CommandService } from "../src/commands/service.js";
import { parseRegistry } from "../src/devices.js";
import { HeatingService } from "../src/heating/schedule.js";
import { openHome } from "../src/home.js";
import { registerApi, type AppContext } from "../src/http/api.js";
import { registerBackupApi } from "../src/http/backupApi.js";
import { registerCameraApi } from "../src/http/cameraApi.js";
import { registerHeatingApi } from "../src/http/heatingApi.js";
import { authorize } from "../src/http/policy.js";
import { buildServer } from "../src/http/server.js";
import { registerAddApi } from "../src/http/addApi.js";
import { AddService } from "../src/add/service.js";
import { Catalog } from "../src/catalog/catalog.js";
import { Ingest } from "../src/ingest.js";
import { Mailer, type MailMessage } from "../src/mail.js";
import { PushService } from "../src/push/push.js";
import { Store } from "../src/store/db.js";

const H = 3600e3;

function setup(mode: AuthMode = "builtin", opts: { legacy?: string; fresh?: boolean; abonnement?: unknown; remote?: unknown } = {}) {
  const clock = { t: Date.now() };
  const store = new Store(":memory:");
  const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
  const ingest = new Ingest(store, "zwave", home.devices);
  const commands = new CommandService(store, [], { enabled: false, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: () => null });
  const heating = new HeatingService({ store, devices: () => home.devices, rooms: () => home.repo.rooms(), apply: async () => ({ applied: [], skipped: [], failed: [] }), enabled: () => false, now: () => clock.t });
  if (opts.legacy) store.setSetting("auth.password", hashPassword(opts.legacy));
  if (!opts.fresh) store.setSetting("setup.done", true);
  const auth = new Auth(store, mode, { now: () => clock.t });
  const mails: Array<MailMessage & { from: string }> = [];
  const mailer = new Mailer(store, {}, () => ({ sendMail: async (m) => void mails.push(m) }));
  const notifier = { list: () => [], settings: () => ({}), markAllRead: () => {} };
  const ctx = {
    store,
    home,
    ingest,
    commands,
    scenes: new SceneRepo(store),
    engine: { list: () => [], runs: () => [] },
    notifier,
    boiler: { report: () => null, plug: () => undefined },
    auth,
    mailer,
    heating,
    publicUrl: "https://maison.exemple.fr",
    bus: new EventEmitter(),
    refresh: async () => ({ refreshed: [] }),
    site: () => ({ name: "La Grange" }),
    info: { version: "test", zwaveMode: "none", startedAt: 0 },
    abonnement: opts.abonnement,
    remote: opts.remote,
  } as unknown as AppContext;
  const app = buildServer({
    registry: home,
    store,
    ingest,
    mqttConnected: () => true,
    writeEnabled: false,
    logLevel: "silent",
    repo: home.repo,
    commands,
    newUi: true,
    extend: (a) => {
      registerHeatingApi(a, heating, { store, engine: ctx.engine, notifier: notifier as never, devices: () => home.devices });
      registerBackupApi(a, {} as never);
      registerCameraApi(a, {} as never);
      const catalog = new Catalog({ generatedAt: "2026-11-20", sources: { zwave: "15", zigbee: "26" }, items: [{ id: "zigbee:sonoff:snzb-02d", p: "zigbee", b: "SONOFF", m: "SNZB-02D", d: "Temperature and humidity sensor", t: "sensor", c: ["temperature", "humidity"] }] });
      registerAddApi(a, { add: new AddService({ catalog, devices: () => home.devices }), catalog });
      registerApi(a, ctx);
    },
  });
  return { app, store, auth, mailer, mails, heating, clock, home };
}

type App = ReturnType<typeof setup>["app"];
const sessionOf = (res: { headers: Record<string, unknown> }) => {
  const c = String(res.headers["set-cookie"] ?? "");
  const m = /nh_session=([^;]+)/.exec(c);
  return m ? `nh_session=${m[1]}` : "";
};
const call = (app: App, method: string, url: string, cookie?: string, body?: unknown, ip = "10.0.0.1") =>
  app.inject({ method: method as "GET", url, headers: { ...(cookie ? { cookie } : {}), "x-forwarded-for": ip, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });

/** Crée le premier admin et renvoie son cookie. */
async function firstAdmin(s: ReturnType<typeof setup>, legacyPassword?: string) {
  const r = await call(s.app, "POST", "/api/auth/first-admin", undefined, { name: "Alex", email: "Admin@Exemple.fr", password: "motdepasse-admin", legacyPassword });
  expect(r.statusCode).toBe(200);
  return sessionOf(r);
}

/** L'admin invite quelqu'un, la personne accepte : renvoie son cookie et son id. */
async function invite(s: ReturnType<typeof setup>, admin: string, body: Record<string, unknown>) {
  const r = await call(s.app, "POST", "/api/users", admin, body);
  expect(r.statusCode).toBe(201);
  const { link, user } = r.json() as { link: string; user: { id: string } };
  const token = new URL(link.replace("#/", "")).searchParams.get("jeton")!;
  const a = await call(s.app, "POST", "/api/auth/invitation", undefined, { token, password: "un-mot-de-passe" });
  expect(a.statusCode).toBe(200);
  return { cookie: sessionOf(a), id: user.id, token, link };
}

describe("comptes : premier administrateur", () => {
  it("installation existante avec l'ancien mot de passe : il faut le donner une fois", async () => {
    const s = setup("builtin", { legacy: "ancien-secret" });
    const a = (await call(s.app, "GET", "/api/auth")).json();
    expect(a).toMatchObject({ mode: "builtin", needsAdmin: true, legacyPassword: true, loggedIn: false });
    expect((await call(s.app, "GET", "/api/home")).statusCode).toBe(401);
    const bad = await call(s.app, "POST", "/api/auth/first-admin", undefined, { name: "C", email: "a@b.fr", password: "motdepasse-admin", legacyPassword: "faux" });
    expect(bad.statusCode).toBe(403);
    const cookie = await firstAdmin(s, "ancien-secret");
    expect(cookie).toMatch(/^nh_session=/);
    expect(s.store.setting("auth.password", null)).toBeNull();
    expect((await call(s.app, "GET", "/api/auth", cookie)).json()).toMatchObject({ loggedIn: true, needsAdmin: false, user: { role: "admin", email: "admin@exemple.fr" } });
    // Une seule fois.
    expect((await call(s.app, "POST", "/api/auth/first-admin", undefined, { name: "X", email: "x@y.fr", password: "motdepasse-autre" })).statusCode).toBe(409);
  });

  it("nouvelle installation : l'assistant crée l'administrateur", async () => {
    const s = setup("builtin", { fresh: true });
    expect((await call(s.app, "GET", "/api/auth")).json()).toMatchObject({ setupDone: false, needsAdmin: true, legacyPassword: false });
    expect((await call(s.app, "POST", "/api/setup", undefined, { name: "La Grange" })).statusCode).toBe(400);
    const weak = await call(s.app, "POST", "/api/setup", undefined, { name: "La Grange", admin: { name: "C", email: "c@exemple.fr", password: "court" } });
    expect(weak.statusCode).toBe(400);
    const ok = await call(s.app, "POST", "/api/setup", undefined, { name: "La Grange", admin: { name: "C", email: "c@exemple.fr", password: "motdepasse-admin" } });
    expect(ok.statusCode).toBe(200);
    const cookie = sessionOf(ok);
    expect((await call(s.app, "GET", "/api/auth", cookie)).json()).toMatchObject({ setupDone: true, loggedIn: true, user: { role: "admin" } });
    // Une fois faite, l'installation n'est plus ouverte à tous.
    expect((await call(s.app, "POST", "/api/setup", undefined, { name: "Pirate" })).statusCode).toBe(403);
  });

  it("le chauffage choisi au démarrage est gardé, et se change dans les réglages", async () => {
    const s = setup("builtin", { fresh: true });
    const ok = await call(s.app, "POST", "/api/setup", undefined, { name: "Le chalet", chauffage: "fioul", admin: { name: "C", email: "c@exemple.fr", password: "motdepasse-admin" } });
    expect(ok.statusCode).toBe(200);
    const c = sessionOf(ok);
    const saved = () => s.store.setting<{ heating?: string }>("site", {}).heating;
    expect(saved()).toBe("fioul");
    expect((await call(s.app, "PUT", "/api/settings/site", c, { name: "Le chalet", heating: "pac" })).statusCode).toBe(200);
    expect(saved()).toBe("pac");
    expect((await call(s.app, "PUT", "/api/settings/site", c, { name: "Le chalet", heating: "charbon" })).statusCode).toBe(400);
  });

  it("le mode proxy reste ouvert, comme avant", async () => {
    const s = setup("proxy");
    expect((await call(s.app, "GET", "/api/auth")).json()).toMatchObject({ mode: "proxy", loggedIn: true, needsAdmin: false, user: { role: "admin" } });
    expect((await call(s.app, "GET", "/api/devices")).statusCode).toBe(200);
    expect((await call(s.app, "GET", "/api/settings")).statusCode).toBe(200);
  });
});

describe("comptes : connexion", () => {
  it("message générique, mot de passe de 10 caractères, limite de 5 essais", async () => {
    const s = setup();
    await firstAdmin(s);
    const login = (email: string, password: string, ip?: string) => call(s.app, "POST", "/api/auth/login", undefined, { email, password }, ip);
    const wrong = await login("admin@exemple.fr", "mauvais");
    const unknown = await login("personne@exemple.fr", "mauvais");
    expect(wrong.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json());
    expect(wrong.json().error).toBe("Email ou mot de passe incorrect");
    for (let i = 0; i < 4; i++) await login("admin@exemple.fr", "mauvais");
    expect((await login("admin@exemple.fr", "motdepasse-admin")).statusCode).toBe(429);
    // Une autre adresse IP n'est pas bloquée.
    const ok = await login("ADMIN@exemple.fr", "motdepasse-admin", "10.0.0.2");
    expect(ok.statusCode).toBe(200);
    expect(String(ok.headers["set-cookie"])).toMatch(/HttpOnly; SameSite=Lax/);
    // Derrière https, le cookie est Secure.
    const sec = await s.app.inject({ method: "POST", url: "/api/auth/login", headers: { "content-type": "application/json", "x-forwarded-proto": "https", "x-forwarded-for": "10.0.0.3" }, payload: JSON.stringify({ email: "admin@exemple.fr", password: "motdepasse-admin" }) });
    expect(String(sec.headers["set-cookie"])).toMatch(/; Secure/);
    // Déconnexion : la session ne sert plus.
    const c = sessionOf(ok);
    await call(s.app, "POST", "/api/auth/logout", c);
    expect((await call(s.app, "GET", "/api/home", c)).statusCode).toBe(401);
    // Les connexions refusées sont dans le fil d'activité.
    const items = buildActivity({ store: s.store, engine: { list: () => [], runs: () => [] } as never, notifier: { list: () => [] } as never, devices: [] });
    expect(items.some((i) => i.kind === "account" && /Connexion bloquée/.test(i.title))).toBe(true);
  });
});

describe("comptes : invitation", () => {
  it("lien à usage unique, valable 72 h, et repli « copier le lien » sans SMTP", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const r = await call(s.app, "POST", "/api/users", admin, { name: "Sam", email: "sam@exemple.fr", role: "member" });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.mail).toEqual({ sent: false, error: expect.stringMatching(/pas réglé/) });
    expect(body.link).toMatch(/^https:\/\/maison\.exemple\.fr\/#\/invitation\?jeton=/);
    expect(body.user).toMatchObject({ status: "invited", role: "member" });
    const token = new URL(body.link.replace("#/", "")).searchParams.get("jeton")!;
    // Le jeton n'est stocké qu'en empreinte.
    expect(JSON.stringify(s.store.db.prepare("SELECT * FROM user_tokens").all())).not.toContain(token);
    expect((await call(s.app, "GET", `/api/auth/invitation?jeton=${token}`)).json()).toMatchObject({ name: "Sam", purpose: "invite" });
    expect((await call(s.app, "POST", "/api/auth/invitation", undefined, { token, password: "court" })).statusCode).toBe(400);
    const ok = await call(s.app, "POST", "/api/auth/invitation", undefined, { token, password: "un-mot-de-passe" });
    expect(ok.statusCode).toBe(200);
    expect((await call(s.app, "POST", "/api/auth/invitation", undefined, { token, password: "un-mot-de-passe" })).statusCode).toBe(410);
    expect((await call(s.app, "POST", "/api/auth/login", undefined, { email: "sam@exemple.fr", password: "un-mot-de-passe" })).statusCode).toBe(200);
    // Lien périmé après 72 h.
    const late = await call(s.app, "POST", "/api/users", admin, { name: "Lucas", email: "lucas@exemple.fr", role: "member" });
    const t2 = new URL(late.json().link.replace("#/", "")).searchParams.get("jeton")!;
    s.clock.t += 73 * H;
    expect((await call(s.app, "POST", "/api/auth/invitation", undefined, { token: t2, password: "un-mot-de-passe" })).statusCode).toBe(410);
  });

  it("envoie l'e-mail quand le SMTP est réglé, sans jamais renvoyer son mot de passe", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const put = await call(s.app, "PUT", "/api/settings/mail", admin, { url: "smtps://maison%40gmail.com@smtp.gmail.com:465", password: "secret-smtp", from: "NeoHome <maison@gmail.com>" });
    expect(put.statusCode).toBe(200);
    expect(JSON.stringify(put.json())).not.toContain("secret-smtp");
    expect(put.json()).toMatchObject({ password: "••••••", configured: true });
    // Renvoyer le masque garde le mot de passe.
    await call(s.app, "PUT", "/api/settings/mail", admin, { url: put.json().url, password: "••••••", from: "NeoHome <maison@gmail.com>" });
    expect(s.mailer.current().url).toContain("secret-smtp");
    const r = await call(s.app, "POST", "/api/users", admin, { name: "Sam", email: "sam@exemple.fr", role: "member" });
    expect(r.json().mail).toEqual({ sent: true, error: null });
    expect(s.mails).toHaveLength(1);
    expect(s.mails[0]).toMatchObject({ to: "sam@exemple.fr", from: "NeoHome <maison@gmail.com>", subject: expect.stringMatching(/Invitation/) });
    expect(s.mails[0]!.text).toContain(r.json().link);
    expect(JSON.stringify((await call(s.app, "GET", "/api/settings", admin)).json())).not.toContain("secret-smtp");
  });

  it("révoquer coupe tout de suite les sessions et les alertes sur téléphone", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const m = await invite(s, admin, { name: "Sam", email: "sam@exemple.fr", role: "member" });
    const sub = { endpoint: "https://push.exemple/abc", keys: { p256dh: "p256dh-key-xxxx", auth: "auth-key" } };
    new PushService(s.store, { generateVAPIDKeys: () => ({ publicKey: "a", privateKey: "b" }), sendNotification: async () => ({ statusCode: 201 }) }).subscribe(sub, "iPhone", m.id);
    expect((await call(s.app, "GET", "/api/home", m.cookie)).statusCode).toBe(200);
    expect((await call(s.app, "POST", `/api/users/${m.id}/revoke`, admin)).statusCode).toBe(200);
    expect((await call(s.app, "GET", "/api/home", m.cookie)).statusCode).toBe(401);
    expect(s.store.db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get()).toEqual({ n: 0 });
    expect((await call(s.app, "POST", "/api/auth/login", undefined, { email: "sam@exemple.fr", password: "un-mot-de-passe" })).statusCode).toBe(401);
    // Le dernier administrateur ne peut être ni révoqué ni rétrogradé.
    const me = (await call(s.app, "GET", "/api/me", admin)).json() as { id: string };
    expect((await call(s.app, "POST", `/api/users/${me.id}/revoke`, admin)).statusCode).toBe(409);
    expect((await call(s.app, "PATCH", `/api/users/${me.id}`, admin, { role: "member" })).statusCode).toBe(409);
    const items = buildActivity({ store: s.store, engine: { list: () => [], runs: () => [] } as never, notifier: { list: () => [] } as never, devices: [] });
    expect(items.map((i) => i.title)).toEqual(expect.arrayContaining(["Invitation de Sam", "Sam a activé son compte", "Accès de Sam révoqué"]));
  });
});

describe("comptes : droits de la famille", () => {
  it("pilote et voit tout, sans les comptes, réglages, réseau ni sauvegardes", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const { cookie } = await invite(s, admin, { name: "Sam", email: "sam@exemple.fr", role: "member" });
    for (const [method, url] of [
      ["GET", "/api/users"],
      ["POST", "/api/users"],
      ["POST", "/api/tablets"],
      ["GET", "/api/settings"],
      ["PUT", "/api/settings/site"],
      ["GET", "/api/settings/mail"],
      ["GET", "/api/backup"],
      ["POST", "/api/backup/run"],
      ["POST", "/api/zwave/inclusion/start"],
      ["GET", "/api/zigbee"],
      ["GET", "/api/add"],
      ["POST", "/api/add/start"],
      ["POST", "/api/add/adopt"],
      ["POST", "/api/wifi/scan"],
      ["PUT", "/api/assistant/llm"],
      ["POST", "/api/devices"],
      ["DELETE", "/api/devices/trv-salon"],
      ["POST", "/api/cameras"],
    ]) {
      expect([method, url, (await call(s.app, method!, url!, cookie, method === "GET" ? undefined : {})).statusCode]).toEqual([method, url, 403]);
    }
    expect((await call(s.app, "GET", "/api/devices", cookie)).statusCode).toBe(200);
    // Le catalogue du matériel compatible se consulte en famille ; ajouter un appareil reste à l'admin.
    expect((await call(s.app, "GET", "/api/catalog?q=sonoff", cookie)).json()).toMatchObject({ total: 1, items: [{ brand: "SONOFF", level: "compatible", typeLabel: "Capteur" }] });
    expect((await call(s.app, "GET", "/api/catalog/item?id=zigbee:sonoff:snzb-02d", cookie)).json()).toMatchObject({ capabilities: ["Température", "Humidité"] });
    expect((await call(s.app, "GET", "/api/heating", cookie)).statusCode).toBe(200);
    expect((await call(s.app, "PUT", "/api/heating/mode", cookie, { mode: "away" })).statusCode).toBe(200);
    expect((await call(s.app, "POST", "/api/heating/rooms/cuisine/override", cookie, { setpoint: 24, until: 60 })).statusCode).toBe(200);
    expect((await call(s.app, "GET", "/api/me", cookie)).json()).toMatchObject({ role: "member", name: "Sam" });
    expect((await call(s.app, "POST", "/api/me/password", cookie, { current: "faux-faux-faux", password: "nouveau-mot-de-passe" })).statusCode).toBe(403);
    expect((await call(s.app, "POST", "/api/me/password", cookie, { current: "un-mot-de-passe", password: "nouveau-mot-de-passe" })).statusCode).toBe(200);
  });
});

describe("comptes : mes maisons (passer d'un NeoHome à l'autre)", () => {
  it("chacun garde sa liste ; les adresses sont nettoyées, les invités n'y ont pas accès", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const { cookie } = await invite(s, admin, { name: "Sam", email: "sam@exemple.fr", role: "member" });
    expect((await call(s.app, "GET", "/api/me/houses", admin)).json()).toEqual({ houses: [] });
    const saved = await call(s.app, "PUT", "/api/me/houses", admin, { houses: [{ name: " La Grange ", url: "grange.exemple.fr" }, { name: "Banc d'essai", url: "http://192.168.0.36:8080/#/pieces/salon?x=1" }, { name: "Doublon", url: "https://grange.exemple.fr/" }] });
    expect(saved.json()).toEqual({ houses: [{ name: "La Grange", url: "https://grange.exemple.fr/" }, { name: "Banc d'essai", url: "http://192.168.0.36:8080/" }] });
    expect((await call(s.app, "GET", "/api/me/houses", admin)).json()).toEqual(saved.json());
    // La liste de Sam est la sienne.
    expect((await call(s.app, "GET", "/api/me/houses", cookie)).json()).toEqual({ houses: [] });
    expect((await call(s.app, "PUT", "/api/me/houses", cookie, { houses: [{ name: "Chez Sam", url: "https://relais.neohome.fr/m/abcdef123456/" }] })).json()).toEqual({ houses: [{ name: "Chez Sam", url: "https://relais.neohome.fr/m/abcdef123456/" }] });
    expect(((await call(s.app, "GET", "/api/me/houses", admin)).json() as { houses: unknown[] }).houses).toHaveLength(2);
    // Adresses refusées : autre chose qu'une page web, identifiants dans l'adresse, nom vide.
    for (const url of ["javascript:alert(1)//", "ftp://maison.exemple.fr", "https://moi:secret@maison.exemple.fr", "http://"]) {
      const res = await call(s.app, "PUT", "/api/me/houses", admin, { houses: [{ name: "X", url }] });
      expect([url, res.statusCode]).toEqual([url, 400]);
    }
    expect((await call(s.app, "PUT", "/api/me/houses", admin, { houses: [{ name: "  ", url: "https://a.exemple.fr" }] })).json()).toMatchObject({ error: "Donne un nom à la maison" });
    expect(((await call(s.app, "GET", "/api/me/houses", admin)).json() as { houses: unknown[] }).houses).toHaveLength(2);
    // Un invité (location) ne voit ni ne change cette liste.
    const g = await invite(s, admin, { name: "Famille Martin", email: "martin@exemple.fr", role: "guest", validFrom: s.clock.t - H, validTo: s.clock.t + 48 * H, rooms: ["salon"], min: 17, max: 21 });
    expect((await call(s.app, "GET", "/api/me/houses", g.cookie)).statusCode).toBe(403);
    expect((await call(s.app, "PUT", "/api/me/houses", g.cookie, { houses: [] })).statusCode).toBe(403);
  });
});

describe("comptes : invité (location)", () => {
  async function guest() {
    const s = setup();
    const admin = await firstAdmin(s);
    const g = await invite(s, admin, { name: "Famille Martin", email: "martin@exemple.fr", role: "guest", validFrom: s.clock.t - H, validTo: s.clock.t + 48 * H, rooms: ["salon", "chambre-rdc"], min: 17, max: 21 });
    return { ...s, admin, ...g };
  }

  it("un invité doit avoir une période et des pièces", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    expect((await call(s.app, "POST", "/api/users", admin, { name: "X", email: "x@exemple.fr", role: "guest", rooms: ["salon"] })).statusCode).toBe(400);
    expect((await call(s.app, "POST", "/api/users", admin, { name: "X", email: "x@exemple.fr", role: "guest", validFrom: s.clock.t, validTo: s.clock.t + H })).statusCode).toBe(400);
  });

  it("ne voit que ses pièces, filtrées par le serveur", async () => {
    const s = await guest();
    const home = (await call(s.app, "GET", "/api/home", s.cookie)).json();
    expect(home.guest).toBe(true);
    expect(home.rooms.map((r: { id: string }) => r.id).sort()).toEqual(["chambre-rdc", "salon"]);
    expect(home).not.toHaveProperty("boiler");
    expect(home).not.toHaveProperty("scenes");
    expect(home).not.toHaveProperty("notifications");
    expect(home.rooms[0]).not.toHaveProperty("devices");
    expect(home.bounds).toEqual({ min: 17, max: 21 });
  });

  it("n'atteint rien d'autre", async () => {
    const s = await guest();
    for (const [method, url, body] of [
      ["GET", "/api/devices"],
      ["GET", "/api/devices/trv-salon"],
      ["GET", "/api/automations"],
      ["POST", "/api/automations", {}],
      ["GET", "/api/backup"],
      ["GET", "/api/cameras"],
      ["GET", "/api/cameras/cam1/snapshot"],
      ["GET", "/api/activity"],
      ["GET", "/api/heating"],
      ["PUT", "/api/heating/mode", { mode: "away" }],
      ["GET", "/api/rooms/salon/detail"],
      ["GET", "/api/stream"],
      ["GET", "/api/catalog"],
      ["GET", "/api/add"],
      ["GET", "/api/site"],
      ["GET", "/api/settings"],
      ["GET", "/api/users"],
      ["POST", "/api/scenes/x/apply", {}],
      ["POST", "/api/devices/trv-salon/command", { action: "setpoint", value: 25 }],
      ["POST", "/api/heating/rooms/cuisine/override", { setpoint: 19 }],
      ["DELETE", "/api/heating/rooms/cuisine/override"],
      ["GET", "/api/inconnue"],
    ] as Array<[string, string, unknown?]>) {
      expect([method, url, (await call(s.app, method, url, s.cookie, body)).statusCode]).toEqual([method, url, 403]);
    }
  });

  it("règle la consigne de ses pièces dans la fourchette, 3 h au plus", async () => {
    const s = await guest();
    const r = await call(s.app, "POST", "/api/heating/rooms/salon/override", s.cookie, { setpoint: 20.5 });
    expect(r.statusCode).toBe(200);
    expect(r.json().override).toMatchObject({ setpoint: 20.5 });
    expect(r.json().override.until).toBeLessThanOrEqual(s.clock.t + 3 * H);
    // Une durée demandée plus longue est ignorée.
    const long = await call(s.app, "POST", "/api/heating/rooms/salon/override", s.cookie, { setpoint: 19, until: 600 });
    expect(long.json().override.until).toBeLessThanOrEqual(s.clock.t + 3 * H);
    // Hors fourchette : refusé.
    const hot = await call(s.app, "POST", "/api/heating/rooms/salon/override", s.cookie, { setpoint: 25 });
    expect(hot.statusCode).toBe(400);
    expect(hot.json().error).toMatch(/entre 17 et 21/);
    expect((await call(s.app, "POST", "/api/heating/rooms/salon/override", s.cookie, { setpoint: 12 })).statusCode).toBe(400);
    // Pas de Hors-gel ni de Nuit pour un invité.
    expect((await call(s.app, "POST", "/api/heating/rooms/salon/override", s.cookie, { preset: "frost" })).statusCode).toBe(400);
    // Confort au-dessus du maximum : ramené au maximum.
    s.heating.setTemps({ comfort: 23, eco: 16, night: 16, frost: 8 });
    const comfort = await call(s.app, "POST", "/api/heating/rooms/salon/override", s.cookie, { preset: "comfort" });
    expect(comfort.json().override).toMatchObject({ preset: "comfort", setpoint: 21 });
    const eco = await call(s.app, "POST", "/api/heating/rooms/salon/override", s.cookie, { preset: "eco" });
    expect(eco.json().override).toMatchObject({ setpoint: 17 });
    expect((await call(s.app, "DELETE", "/api/heating/rooms/salon/override", s.cookie)).statusCode).toBe(200);
  });

  it("le compte expire tout seul après la date de départ", async () => {
    const s = await guest();
    s.clock.t += 49 * H;
    const r = await call(s.app, "GET", "/api/home", s.cookie);
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toMatch(/terminé/);
    expect((await call(s.app, "POST", "/api/auth/login", undefined, { email: "martin@exemple.fr", password: "un-mot-de-passe" })).statusCode).toBe(403);
    const users = (await call(s.app, "GET", "/api/users", s.admin)).json().users as Array<{ email: string; status: string }>;
    expect(users.find((u) => u.email === "martin@exemple.fr")!.status).toBe("expired");
    s.auth.sweep();
    expect(s.store.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(s.id)).toEqual({ n: 0 });
  });
});

describe("comptes : tablette murale", () => {
  it("lien à usage unique échangé contre un cookie, portée invité", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const r = await call(s.app, "POST", "/api/tablets", admin, { name: "Tablette entrée", scope: "guest", rooms: ["salon"], min: 18, max: 22 });
    expect(r.statusCode).toBe(201);
    const { link, qr } = r.json() as { link: string; qr: string };
    expect(link).toMatch(/\/#\/tablette\?jeton=/);
    expect(qr).toMatch(/^<svg/);
    const token = new URL(link.replace("#/", "")).searchParams.get("jeton")!;
    const ex = await call(s.app, "POST", "/api/auth/tablet", undefined, { token });
    expect(ex.statusCode).toBe(200);
    expect(String(ex.headers["set-cookie"])).toMatch(/HttpOnly/);
    expect((await call(s.app, "POST", "/api/auth/tablet", undefined, { token })).statusCode).toBe(410);
    const c = sessionOf(ex);
    const home = (await call(s.app, "GET", "/api/home", c)).json();
    expect(home.rooms.map((x: { id: string }) => x.id)).toEqual(["salon"]);
    expect((await call(s.app, "GET", "/api/devices", c)).statusCode).toBe(403);
    expect((await call(s.app, "POST", "/api/me/password", c, { current: "x", password: "yyyyyyyyyyyy" })).statusCode).toBe(403);
    expect((await call(s.app, "POST", "/api/heating/rooms/salon/override", c, { setpoint: 22 })).statusCode).toBe(200);
    // Une tablette ne se connecte pas avec un mot de passe.
    const id = (r.json() as { user: { id: string } }).user.id;
    expect((await call(s.app, "POST", `/api/users/${id}/revoke`, admin)).statusCode).toBe(200);
    expect((await call(s.app, "GET", "/api/home", c)).statusCode).toBe(401);
  });

  it("portée famille : voit les appareils, pas les comptes", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const r = await call(s.app, "POST", "/api/tablets", admin, { name: "Cuisine", scope: "member" });
    const token = new URL(r.json().link.replace("#/", "")).searchParams.get("jeton")!;
    const c = sessionOf(await call(s.app, "POST", "/api/auth/tablet", undefined, { token }));
    expect((await call(s.app, "GET", "/api/devices", c)).statusCode).toBe(200);
    expect((await call(s.app, "GET", "/api/users", c)).statusCode).toBe(403);
  });
});

describe("comptes : QR code d'accès (sans e-mail)", () => {
  it("prénom seul → QR à usage unique → session longue, rôle famille", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const r = await call(s.app, "POST", "/api/users", admin, { name: "Lucas", email: "", role: "member" });
    expect(r.statusCode).toBe(201);
    const j = r.json() as { link: string; qr: string; join: boolean; user: { id: string; email: string | null; status: string } };
    expect(j.join).toBe(true);
    expect(j.user.email).toBeNull();
    expect(j.user.status).toBe("invited");
    expect(j.link).toMatch(/\/#\/rejoindre\?jeton=/);
    expect(j.qr).toMatch(/^<svg/);
    const token = new URL(j.link.replace("#/", "")).searchParams.get("jeton")!;
    const info = await call(s.app, "GET", `/api/auth/join?jeton=${token}`);
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ name: "Lucas", role: "member" });
    const ex = await call(s.app, "POST", "/api/auth/join", undefined, { token });
    expect(ex.statusCode).toBe(200);
    expect(String(ex.headers["set-cookie"])).toMatch(/Max-Age=(\d+)/);
    const maxAge = Number(/Max-Age=(\d+)/.exec(String(ex.headers["set-cookie"]))![1]);
    expect(maxAge).toBeGreaterThan(300 * 86400);
    // Une seule fois.
    expect((await call(s.app, "POST", "/api/auth/join", undefined, { token })).statusCode).toBe(410);
    expect((await call(s.app, "GET", `/api/auth/join?jeton=${token}`)).statusCode).toBe(410);
    const c = sessionOf(ex);
    expect((await call(s.app, "GET", "/api/devices", c)).statusCode).toBe(200);
    expect((await call(s.app, "GET", "/api/users", c)).statusCode).toBe(403);
    const list = (await call(s.app, "GET", "/api/users", admin)).json() as { users?: Array<{ name: string; status: string }> } | Array<{ name: string; status: string }>;
    const users = Array.isArray(list) ? list : list.users ?? [];
    expect(users.find((u) => u.name === "Lucas")?.status).toBe("active");
    // Révoqué : dehors.
    expect((await call(s.app, "POST", `/api/users/${j.user.id}/revoke`, admin)).statusCode).toBe(200);
    expect((await call(s.app, "GET", "/api/home", c)).statusCode).toBe(401);
  });

  it("renvoyer donne un nouveau QR, l'ancien ne marche plus ; pas d'administrateur sans e-mail", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const r = await call(s.app, "POST", "/api/users", admin, { name: "Jade", role: "guest", rooms: ["salon"], min: 17, max: 21, validFrom: s.clock.t - H, validTo: s.clock.t + 48 * H });
    expect(r.statusCode).toBe(201);
    const old = new URL(r.json().link.replace("#/", "")).searchParams.get("jeton")!;
    const again = await call(s.app, "POST", `/api/users/${r.json().user.id}/resend`, admin);
    expect(again.statusCode).toBe(200);
    expect(again.json().join).toBe(true);
    expect((await call(s.app, "POST", "/api/auth/join", undefined, { token: old })).statusCode).toBe(410);
    const fresh = new URL(again.json().link.replace("#/", "")).searchParams.get("jeton")!;
    const c = sessionOf(await call(s.app, "POST", "/api/auth/join", undefined, { token: fresh }));
    expect((await call(s.app, "GET", "/api/devices", c)).statusCode).toBe(403);
    expect((await call(s.app, "POST", "/api/users", admin, { name: "Chef", role: "admin" })).statusCode).toBe(400);
  });

  it("un QR périmé (24 h) ne sert plus", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const r = await call(s.app, "POST", "/api/users", admin, { name: "Hugo", role: "member" });
    const token = new URL(r.json().link.replace("#/", "")).searchParams.get("jeton")!;
    s.clock.t += 25 * H;
    expect((await call(s.app, "POST", "/api/auth/join", undefined, { token })).statusCode).toBe(410);
  });
});

describe("règles d'accès", () => {
  it("refus par défaut pour un invité, pièces contrôlées", () => {
    const g = { id: "g", name: "G", email: null, role: "guest" as const, scope: "guest" as const, rooms: ["salon"], bounds: { min: 17, max: 21 }, validFrom: null, validTo: null, session: null };
    expect(authorize(g, "GET", "/api/home").ok).toBe(true);
    expect(authorize(g, "POST", "/api/heating/rooms/:room/override", { room: "salon" }).ok).toBe(true);
    expect(authorize(g, "POST", "/api/heating/rooms/:room/override", { room: "cuisine" }).ok).toBe(false);
    expect(authorize(g, "PUT", "/api/heating/rooms/:room", { room: "salon" }).ok).toBe(false);
    expect(authorize(g, "GET", "/api/heating/rooms/:room", { room: "salon" }).ok).toBe(false);
    expect(authorize({ ...g, scope: "member", role: "member" }, "GET", "/api/backup").ok).toBe(false);
    expect(authorize({ ...g, scope: "admin", role: "admin" }, "GET", "/api/backup").ok).toBe(true);
  });
});

describe("appli iPhone : connexion sans rien taper", () => {
  it("lien et QR code vers /app, page publique qui ouvre l'appli avec l'adresse et l'e-mail", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const r = await call(s.app, "GET", "/api/app-link", admin);
    expect(r.statusCode).toBe(200);
    expect(r.json().link).toBe("https://maison.exemple.fr/app?email=admin%40exemple.fr");
    expect(r.json().qr).toContain("<svg");
    const page = await call(s.app, "GET", "/app?email=admin%40exemple.fr");
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).toContain("neohome://connect?server=https%3A%2F%2Fmaison.exemple.fr&amp;email=admin%40exemple.fr");
    // Une adresse farfelue n'est pas recopiée dans la page.
    const bad = await call(s.app, "GET", `/app?email=${encodeURIComponent('"><script>x</script>@a.fr')}`);
    expect(bad.body).not.toContain("<script>x");
    expect(bad.body).toContain("neohome://connect?server=https%3A%2F%2Fmaison.exemple.fr\"");
    // Sans connexion, pas de lien personnel.
    expect((await call(s.app, "GET", "/api/app-link")).statusCode).toBe(401);
  });

  it("l'invité y a droit, la tablette non ; l'e-mail d'invitation mentionne l'appli", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    await call(s.app, "PUT", "/api/settings/mail", admin, { url: "smtps://maison%40gmail.com@smtp.gmail.com:465", password: "secret-smtp", from: "NeoHome <maison@gmail.com>" });
    const g = await invite(s, admin, { name: "Famille Martin", email: "martin@exemple.fr", role: "guest", validFrom: s.clock.t - H, validTo: s.clock.t + 48 * H, rooms: ["salon"], min: 17, max: 21 });
    expect((await call(s.app, "GET", "/api/app-link", g.cookie)).statusCode).toBe(200);
    expect(s.mails.at(-1)!.text).toContain("https://maison.exemple.fr/app?email=martin%40exemple.fr");
    expect(s.mails.at(-1)!.html).toContain("iPhone");
    expect(authorize({ role: "tablet", scope: "guest" } as never, "GET", "/api/app-link").ok).toBe(false);
  });
});

describe("accueil : ce qui est allumé dans une pièce", () => {
  it("une prise allumée figure dans « active », pas un appareil critique ni une tête", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const plug = s.home.repo.add({ name: "Prise PC", kind: "plug", room: "salon", integration: "zwave", externalId: "20" }).id;
    const ingest = new Ingest(s.store, "zwave", s.home.devices);
    ingest.recordReading(plug, "on", true, Date.now(), "test");
    ingest.recordReading("plug-chaudiere", "on", true, Date.now(), "test");
    const rooms = ((await call(s.app, "GET", "/api/home", admin)).json() as { rooms: Array<{ id: string; active: string[] }> }).rooms;
    expect(rooms.find((x) => x.id === "salon")!.active).toEqual(["Prise PC"]);
    expect(rooms.find((x) => x.id === "technique")!.active).toEqual([]);
    ingest.recordReading(plug, "on", false, Date.now() + 1, "test");
    const after = ((await call(s.app, "GET", "/api/home", admin)).json() as { rooms: Array<{ id: string; active: string[] }> }).rooms;
    expect(after.find((x) => x.id === "salon")!.active).toEqual([]);
  });
});

describe("arrêt du serveur et interface servie", () => {
  it("s'arrête tout de suite même avec un écran branché sur le flux temps réel", async () => {
    // Sans forceCloseConnections, un seul écran resté ouvert retenait l'arrêt jusqu'au délai du service
    // (90 s, maison à l'arrêt), à chaque mise à jour, et la page ne voyait jamais le redémarrage.
    const s = setup("proxy");
    await s.app.listen({ port: 0, host: "127.0.0.1" });
    const port = (s.app.server.address() as AddressInfo).port;
    let ended = false;
    await new Promise<void>((resolve, reject) => {
      const req = httpGet({ host: "127.0.0.1", port, path: "/api/stream" }, (res) => {
        res.once("data", () => resolve());
        res.on("close", () => (ended = true));
        res.on("error", () => (ended = true));
      });
      req.on("error", reject);
    });
    const closed = await Promise.race([s.app.close().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 3000))]);
    expect(closed).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(ended).toBe(true);
  });

  it("dit quelle interface il sert, sans connexion ; rien quand il n'en sert pas", async () => {
    const s = setup();
    const res = await call(s.app, "GET", "/api/ui");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ entry: null });
  });
});

describe("comptes : changer d'adresse e-mail", () => {
  it("avec le mot de passe actuel ; l'ancienne adresse ne sert plus, une adresse prise est refusée", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    const { cookie } = await invite(s, admin, { name: "Sam", email: "sam@exemple.fr", role: "member" });
    expect((await call(s.app, "POST", "/api/me/email", cookie, { email: "sam@nouveau.fr", current: "faux-faux-faux" })).statusCode).toBe(403);
    expect((await call(s.app, "POST", "/api/me/email", cookie, { email: "ADMIN@exemple.fr", current: "un-mot-de-passe" })).statusCode).toBe(409);
    expect((await call(s.app, "POST", "/api/me/email", cookie, { email: "pas-une-adresse", current: "un-mot-de-passe" })).statusCode).toBe(400);
    const ok = await call(s.app, "POST", "/api/me/email", cookie, { email: " Sam@Nouveau.fr ", current: "un-mot-de-passe" });
    expect(ok.json()).toEqual({ ok: true, email: "sam@nouveau.fr" });
    expect((await call(s.app, "GET", "/api/me", cookie)).json()).toMatchObject({ email: "sam@nouveau.fr" });
    const login = (email: string) => call(s.app, "POST", "/api/auth/login", undefined, { email, password: "un-mot-de-passe" });
    expect((await login("sam@exemple.fr")).statusCode).toBe(401);
    expect((await login("sam@nouveau.fr")).statusCode).toBe(200);
    // Même adresse qu'avant : rien à refuser.
    expect((await call(s.app, "POST", "/api/me/email", cookie, { email: "sam@nouveau.fr", current: "un-mot-de-passe" })).statusCode).toBe(200);
  });
});

describe("comptes : mot de passe oublié", () => {
  const SMTP = { url: "smtps://maison%40gmail.com@smtp.gmail.com:465", password: "secret-smtp", from: "NeoHome <maison@gmail.com>" };
  const jeton = (text: string) => /jeton=([\w-]+)/.exec(text)![1]!;
  const flush = () => new Promise((r) => setTimeout(r, 20));

  it("avec l'envoi d'e-mails de la maison : un lien d'une heure, même réponse si l'adresse n'a pas de compte", async () => {
    const s = setup();
    const admin = await firstAdmin(s);
    await call(s.app, "PUT", "/api/settings/mail", admin, SMTP);
    const sam = await invite(s, admin, { name: "Sam", email: "sam@exemple.fr", role: "member" });
    s.mails.length = 0;
    const ok = await call(s.app, "POST", "/api/auth/forgot", undefined, { email: "SAM@exemple.fr" });
    expect(ok.json()).toEqual({ ok: true, envoi: true });
    const inconnu = await call(s.app, "POST", "/api/auth/forgot", undefined, { email: "personne@exemple.fr" }, "10.0.0.2");
    expect(inconnu.json()).toEqual({ ok: true, envoi: true });
    await flush();
    expect(s.mails).toHaveLength(1);
    expect(s.mails[0]).toMatchObject({ to: "sam@exemple.fr", subject: expect.stringMatching(/Nouveau mot de passe/) });
    expect(s.mails[0]!.text).toContain("valable 1 heure, une seule fois");
    // Le lien marche une fois, pendant une heure.
    const token = jeton(s.mails[0]!.text);
    expect((await call(s.app, "GET", `/api/auth/invitation?jeton=${token}`)).statusCode).toBe(200);
    s.clock.t += 61 * 60e3;
    expect((await call(s.app, "POST", "/api/auth/invitation", undefined, { token, password: "nouveau-mot-de-passe" })).statusCode).not.toBe(200);
    expect(sam.id).toBeTruthy();
  });

  it("sans envoi d'e-mails : l'e-mail part par Neovation, avec le lien de la maison", async () => {
    const asked: Array<Record<string, string>> = [];
    const s = setup("builtin", { abonnement: { motDePasse: async (o: Record<string, string>) => (asked.push(o), "envoye") } });
    await firstAdmin(s);
    const r = await call(s.app, "POST", "/api/auth/forgot", undefined, { email: "admin@exemple.fr", langue: "de" });
    expect(r.json()).toEqual({ ok: true, envoi: true });
    await flush();
    expect(asked).toEqual([{ to: "admin@exemple.fr", lien: expect.stringMatching(/^https:\/\/maison\.exemple\.fr\/#\/invitation\?jeton=[\w-]+$/), nom: "Alex", maison: "La Grange", langue: "de" }]);
    const token = jeton(asked[0]!.lien!);
    const a = await call(s.app, "POST", "/api/auth/invitation", undefined, { token, password: "nouveau-mot-de-passe" });
    expect(a.statusCode).toBe(200);
    expect((await call(s.app, "POST", "/api/auth/login", undefined, { email: "admin@exemple.fr", password: "nouveau-mot-de-passe" })).statusCode).toBe(200);
  });

  it("aucune voie d'envoi : la page le dit, rien n'est créé ; 5 demandes par quart d'heure au plus", async () => {
    const s = setup();
    await firstAdmin(s);
    expect((await call(s.app, "POST", "/api/auth/forgot", undefined, { email: "admin@exemple.fr" })).json()).toEqual({ ok: true, envoi: false });
    for (let i = 0; i < 4; i++) await call(s.app, "POST", "/api/auth/forgot", undefined, { email: "admin@exemple.fr" });
    expect((await call(s.app, "POST", "/api/auth/forgot", undefined, { email: "admin@exemple.fr" })).statusCode).toBe(429);
  });

  it("--reset-admin : un lien d'une heure pour l'administrateur, ou celui de l'adresse donnée", async () => {
    const s = setup();
    await firstAdmin(s);
    expect(pickAdmin(s.auth.list())?.name).toBe("Alex");
    expect(pickAdmin(s.auth.list(), "inconnu@exemple.fr")).toBeNull();
    const r = resetLink(s.auth, "http://192.168.0.36:8080/", "ADMIN@exemple.fr")!;
    expect(r.link).toMatch(/^http:\/\/192\.168\.0\.36:8080\/#\/invitation\?jeton=[\w-]+$/);
    expect(r.expiresAt - s.clock.t).toBe(3600e3);
    const a = await call(s.app, "POST", "/api/auth/invitation", undefined, { token: jeton(r.link), password: "nouveau-mot-de-passe" });
    expect(a.statusCode).toBe(200);
  });
});

describe("comptes : adresse confirmée avant l'accès à distance et l'abonnement", () => {
  function avec(statut: () => Promise<string>) {
    const sent: string[] = [];
    let enabled = false;
    const abonnement = {
      etat: () => ({ disponible: true }),
      adresse: async (email: string, _l: string, envoyer?: boolean) => (envoyer ? (sent.push(email), "attente") : statut()),
      lien: async () => ({ url: "https://neohome.fr/abonnement/?m=x", expire: 0 }),
    };
    const remote = { state: () => ({ available: true, enabled }), enable: async () => ((enabled = true), { available: true, enabled }) };
    return { s: setup("builtin", { abonnement, remote }), sent };
  }

  it("non confirmée : l'accès à distance et le lien d'abonnement attendent ; l'e-mail se demande d'ici", async () => {
    const { s, sent } = avec(async () => "aucun");
    const admin = await firstAdmin(s);
    expect((await call(s.app, "GET", "/api/abonnement/adresse", admin)).json()).toEqual({ email: "admin@exemple.fr", statut: "aucun" });
    const r = await call(s.app, "POST", "/api/remote/enable", admin);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Confirme d'abord ton adresse/);
    expect((await call(s.app, "POST", "/api/abonnement/lien", admin, {})).statusCode).toBe(409);
    expect((await call(s.app, "POST", "/api/abonnement/adresse", admin, { langue: "fr" })).json()).toEqual({ email: "admin@exemple.fr", statut: "attente" });
    expect(sent).toEqual(["admin@exemple.fr"]);
  });

  it("confirmée : tout s'allume ; service injoignable : rien n'est bloqué", async () => {
    const ok = avec(async () => "confirme");
    const a1 = await firstAdmin(ok.s);
    expect((await call(ok.s.app, "POST", "/api/remote/enable", a1)).json()).toMatchObject({ enabled: true });
    expect((await call(ok.s.app, "POST", "/api/abonnement/lien", a1, {})).statusCode).toBe(200);
    const panne = avec(async () => {
      throw new Error("injoignable");
    });
    const a2 = await firstAdmin(panne.s);
    expect((await call(panne.s.app, "GET", "/api/abonnement/adresse", a2)).json().statut).toBe("inconnu");
    expect((await call(panne.s.app, "POST", "/api/remote/enable", a2)).statusCode).toBe(200);
  });
});
