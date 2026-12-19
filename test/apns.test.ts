import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ApnsService, apnsEndpoint } from "../src/push/apns.js";
import { PushService } from "../src/push/push.js";
import { Store } from "../src/store/db.js";

const TOKEN = "a".repeat(64);

function make(status = 200, reason = "") {
  const store = new Store(":memory:");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const calls: Array<{ env: string; path: string; headers: Record<string, string>; body: string }> = [];
  const apns = new ApnsService(store, async (env, path, headers, body) => (calls.push({ env, path, headers, body }), { status, body: reason ? JSON.stringify({ reason }) : "" }));
  apns.save({ keyId: "ABC123DEFG", teamId: "TEAM123456", key: privateKey.export({ format: "pem", type: "pkcs8" }).toString() });
  const webSent: string[] = [];
  const push = new PushService(store, { generateVAPIDKeys: () => ({ publicKey: "p", privateKey: "k" }), sendNotification: async (s) => (webSent.push(s.endpoint), { statusCode: 201 }) }, "mailto:x@y.z", undefined, apns);
  return { store, apns, push, calls, publicKey, webSent };
}

describe("notifications de l'appli iPhone (APNs)", () => {
  it("clé masquée ; refuse une clé illisible", () => {
    const { apns } = make();
    expect(apns.publicSettings()).toMatchObject({ keyId: "ABC123DEFG", teamId: "TEAM123456", configured: true, key: expect.stringMatching(/^••••/) });
    apns.save({ key: "•••• (clé enregistrée)", keyId: "ABC123DEFG" });
    expect(apns.configured).toBe(true);
    expect(() => apns.save({ key: "pas une clé" })).toThrow(/illisible/);
  });

  it("envoie à Apple avec un jeton ES256 valable, et au Web Push en même temps", async () => {
    const { push, calls, publicKey, webSent } = make();
    push.subscribeApns(TOKEN.toUpperCase(), "production");
    push.subscribe({ endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "x".repeat(20), auth: "yyyy" } });
    expect(push.count()).toBe(2);
    const r = await push.send({ title: "Chauffage non piloté", body: "Les consignes n'arrivent plus", level: "alert", tag: "liaisons", url: "/#/planning" });
    expect(r).toMatchObject({ sent: 2, failed: 0 });
    expect(webSent).toEqual(["https://web.push.apple.com/abc"]);
    const c = calls[0]!;
    expect(c).toMatchObject({ env: "production", path: `/3/device/${TOKEN}` });
    expect(c.headers).toMatchObject({ "apns-topic": "fr.neovation.neohome", "apns-push-type": "alert", "apns-priority": "10" });
    expect(JSON.parse(c.body)).toMatchObject({ aps: { alert: { title: "Chauffage non piloté" }, "interruption-level": "time-sensitive" }, url: "/#/planning" });
    const [h, p, sig] = c.headers.authorization!.replace("bearer ", "").split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "ES256", kid: "ABC123DEFG" });
    expect(JSON.parse(Buffer.from(p!, "base64url").toString())).toMatchObject({ iss: "TEAM123456" });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("jeton périmé : le téléphone est retiré", async () => {
    const { push } = make(410, "Unregistered");
    push.subscribeApns(TOKEN, "production");
    const r = await push.send({ title: "x", body: "y" });
    expect(r).toMatchObject({ sent: 0, pruned: 1 });
    expect(push.list().some((s) => s.endpoint === apnsEndpoint(TOKEN, "production"))).toBe(false);
  });

  it("sans clé ici : passe par le relais de l'éditeur (inscription une fois, réinscription si oubliée)", async () => {
    const store = new Store(":memory:");
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    let known = true;
    const apns = new ApnsService(store, {
      relayUrl: "https://push.example",
      version: "0.1.0",
      site: () => "La Grange",
      relayFetch: async (url, init) => {
        calls.push({ url, headers: init.headers, body: init.body });
        if (url.endsWith("/v1/register")) return { status: 201, json: async () => ({ install: `inst${calls.length}`, secret: "s".repeat(43) }) };
        if (!known) {
          known = true;
          return { status: 401, json: async () => ({}) };
        }
        return { status: 200, json: async () => ({ ok: true }) };
      },
    });
    expect(apns.configured).toBe(true);
    expect(apns.viaRelay).toBe(true);
    const push = new PushService(store, { generateVAPIDKeys: () => ({ publicKey: "p", privateKey: "k" }), sendNotification: async () => ({ statusCode: 201 }) }, "mailto:x@y.z", undefined, apns);
    push.subscribeApns(TOKEN, "production");
    expect(await push.send({ title: "Essai", body: "ok" })).toMatchObject({ sent: 1 });
    expect(await push.send({ title: "Essai 2", body: "ok" })).toMatchObject({ sent: 1 });
    expect(calls.filter((c) => c.url.endsWith("/v1/register"))).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body)).toEqual({ name: "La Grange", version: "0.1.0" });
    expect(calls[1]!.headers.authorization).toBe(`Bearer inst1.${"s".repeat(43)}`);
    expect(JSON.parse(calls[1]!.body)).toMatchObject({ token: TOKEN, environment: "production", title: "Essai" });
    known = false; // le relais a perdu l'inscription : on se réinscrit et on renvoie
    expect(await push.send({ title: "Essai 3", body: "ok" })).toMatchObject({ sent: 1 });
    expect(calls.filter((c) => c.url.endsWith("/v1/register"))).toHaveLength(2);
  });
});
