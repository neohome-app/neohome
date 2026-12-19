import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const webpush = vi.hoisted(() => ({
  generateVAPIDKeys: vi.fn(() => ({ publicKey: "BPUBLIC-key_123", privateKey: "private-key" })),
  sendNotification: vi.fn(async (..._args: unknown[]) => ({ statusCode: 201 })),
}));
vi.mock("web-push", () => ({ default: webpush, ...webpush }));

const { PushService, labelFor } = await import("../src/push/push.js");
const { registerPushRoutes } = await import("../src/push/routes.js");
const { Notifier } = await import("../src/automation/notify.js");
const { Store } = await import("../src/store/db.js");

const sub = (n: number) => ({ endpoint: `https://push.example.com/send/${n}`, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } });
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

describe("alertes sur téléphone (Web Push)", () => {
  beforeEach(() => {
    webpush.generateVAPIDKeys.mockClear();
    webpush.sendNotification.mockReset();
    webpush.sendNotification.mockResolvedValue({ statusCode: 201 });
  });

  it("crée les clés VAPID une seule fois et les garde", () => {
    const store = new Store(":memory:");
    const push = new PushService(store);
    expect(push.publicKey()).toBe("BPUBLIC-key_123");
    expect(new PushService(store).publicKey()).toBe("BPUBLIC-key_123");
    expect(webpush.generateVAPIDKeys).toHaveBeenCalledTimes(1);
    expect(store.setting("push.vapid", null)).toEqual({ publicKey: "BPUBLIC-key_123", privateKey: "private-key" });
  });

  it("abonne, nomme l'appareil d'après le navigateur et ne crée pas de doublon", () => {
    const push = new PushService(new Store(":memory:"), undefined, undefined, () => 1000);
    expect(push.subscribe(sub(1), IPHONE).label).toBe("iPhone");
    push.subscribe(sub(1), IPHONE);
    push.subscribe({ ...sub(2), label: "Tablette cuisine" });
    expect(push.count()).toBe(2);
    expect(push.list().map((s) => s.label)).toEqual(["iPhone", "Tablette cuisine"]);
    expect(push.unsubscribe(sub(1).endpoint)).toBe(true);
    expect(push.count()).toBe(1);
    expect(labelFor("Mozilla/5.0 (Linux; Android 14; Pixel 8)")).toBe("Téléphone Android");
  });

  it("envoie à chaque abonné et supprime ceux qui n'existent plus (404/410)", async () => {
    const push = new PushService(new Store(":memory:"), undefined, "mailto:test@example.com", () => 5000);
    for (const n of [1, 2, 3]) push.subscribe(sub(n));
    webpush.sendNotification.mockImplementation(async (s: unknown) => {
      const e = (s as { endpoint: string }).endpoint;
      if (e.endsWith("/2")) throw Object.assign(new Error("Gone"), { statusCode: 410 });
      if (e.endsWith("/3")) throw Object.assign(new Error("Server error"), { statusCode: 500 });
      return { statusCode: 201 };
    });
    const r = await push.send({ title: "Chaudière", body: "Ne démarre plus", url: "/#/energie", level: "alert", actions: [{ action: "voir", title: "Voir" }] });
    expect(r).toMatchObject({ sent: 1, failed: 1, pruned: 1 });
    expect(push.list().map((s) => s.endpoint)).toEqual([sub(1).endpoint, sub(3).endpoint]);
    const [first] = push.list();
    expect(first!.lastOkAt).toBe(5000);
    expect(push.list()[1]!.lastError).toBe("erreur 500");

    const [, payload, options] = webpush.sendNotification.mock.calls[0]! as [unknown, string, { vapidDetails: { subject: string; publicKey: string }; urgency: string }];
    expect(JSON.parse(payload)).toMatchObject({ title: "Chaudière", body: "Ne démarre plus", url: "/#/energie", actions: [{ action: "voir", title: "Voir" }] });
    expect(options.vapidDetails).toMatchObject({ subject: "mailto:test@example.com", publicKey: "BPUBLIC-key_123" });
    expect(options.urgency).toBe("high");
  });

  it("chaque alerte de NeoHome part aussi sur les téléphones, en plus du webhook", async () => {
    const store = new Store(":memory:");
    const push = new PushService(store);
    const fetchImpl = vi.fn(async () => new Response("", { status: 200 })) as unknown as typeof fetch;
    const notifier = new Notifier(store, fetchImpl, push);

    // Sans abonné ni webhook : gardée dans NeoHome seulement.
    expect(await notifier.send({ at: 1, title: "Test", message: "rien", source: "test", level: "info" })).toEqual({ delivered: false });
    expect(webpush.sendNotification).not.toHaveBeenCalled();

    push.subscribe(sub(1));
    store.setSetting("notify", { webhookUrl: "https://n8n.example.com/webhook/neohome" });
    const r = await notifier.send({ at: 2, title: "Chaudière", message: "Le brûleur ne démarre plus", source: "chaudiere", level: "alert" });
    expect(r).toMatchObject({ delivered: true, webhook: { delivered: true }, push: { sent: 1, failed: 0, pruned: 0 } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(webpush.sendNotification.mock.calls[0]![1] as string);
    expect(payload).toMatchObject({ title: "Chaudière", body: "Le brûleur ne démarre plus", url: "/#/energie", level: "alert" });
    expect(notifier.list()).toHaveLength(2);
    // Chaque alerte rangée dit où elle est partie : « est-ce que mon téléphone l'a reçue ? »
    expect(notifier.list()[0]!.delivery).toEqual({ subscribed: 1, phones: 1, failed: 0, webhook: true });
    expect(notifier.list()[1]!.delivery).toEqual({ subscribed: 0, phones: 0, failed: 0 });

    // Corbeille de la page Alertes : tout effacer
    expect(notifier.clear()).toBe(2);
    expect(notifier.list()).toEqual([]);
  });

  it("routes : clé, abonnement, essai, désabonnement", async () => {
    const store = new Store(":memory:");
    const push = new PushService(store);
    const app = Fastify();
    const remembered: Array<{ title: string; message: string }> = [];
    registerPushRoutes(app, push, () => "La Grange", (n) => remembered.push(n));

    expect((await app.inject({ method: "GET", url: "/api/push/key" })).json()).toEqual({ publicKey: "BPUBLIC-key_123", subscribers: 0 });
    expect((await app.inject({ method: "POST", url: "/api/push/test", payload: {} })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/api/push/subscribe", payload: { endpoint: "pas-une-url", keys: {} } })).statusCode).toBe(400);

    const ok = await app.inject({ method: "POST", url: "/api/push/subscribe", payload: sub(7), headers: { "user-agent": IPHONE } });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ ok: true, label: "iPhone", subscribers: 1 });

    const test = await app.inject({ method: "POST", url: "/api/push/test", payload: { endpoint: sub(7).endpoint } });
    expect(test.json()).toMatchObject({ sent: 1, failed: 0 });
    expect(JSON.parse(webpush.sendNotification.mock.calls[0]![1] as string).body).toContain("La Grange");
    // L'essai est aussi rangé dans les alertes de NeoHome
    expect(remembered).toHaveLength(1);
    expect(remembered[0]).toMatchObject({ title: "Essai d'alerte" });
    expect(remembered[0]!.message).toContain("La Grange");
    expect((await app.inject({ method: "POST", url: "/api/push/test", payload: { endpoint: "https://inconnu" } })).statusCode).toBe(404);

    const del = await app.inject({ method: "DELETE", url: "/api/push/subscribe", payload: { endpoint: sub(7).endpoint } });
    expect(del.json()).toMatchObject({ removed: true, subscribers: 0 });
    await app.close();
  });
});
