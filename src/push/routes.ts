import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SubscriptionBody, type PushService } from "./push.js";

/** Routes des alertes sur téléphone : clé publique, abonnement, désabonnement, essai. */
export function registerPushRoutes(
  app: FastifyInstance,
  push: PushService,
  siteName: () => string,
  /** L'essai est aussi rangé dans les alertes de NeoHome (liste de l'appli et du site). */
  remember: (n: { at: number; title: string; message: string; source: string; level: "info" }) => void = () => {},
) {
  const bad = (err: unknown) =>
    err instanceof z.ZodError ? { error: "Abonnement invalide", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) } : { error: (err as Error).message };

  app.get("/api/push/key", async () => ({ publicKey: push.publicKey(), subscribers: push.count() }));

  app.get("/api/push/subscriptions", async () => push.list());

  app.post("/api/push/subscribe", async (req, reply) => {
    try {
      const b = SubscriptionBody.parse(req.body);
      const user = (req as { user?: { id: string } | null }).user;
      const row = push.subscribe(b, req.headers["user-agent"], user && user.id !== "proxy" ? user.id : null);
      return reply.code(201).send({ ok: true, label: row.label, subscribers: push.count() });
    } catch (err) {
      return reply.code(400).send(bad(err));
    }
  });

  app.delete("/api/push/subscribe", async (req, reply) => {
    try {
      const { endpoint } = z.object({ endpoint: z.string().min(1).max(2000) }).parse(req.body ?? {});
      const removed = push.unsubscribe(endpoint);
      return { ok: true, removed, subscribers: push.count() };
    } catch (err) {
      return reply.code(400).send(bad(err));
    }
  });

  /** Appli iPhone : jeton APNs du téléphone. */
  app.post("/api/push/apns", async (req, reply) => {
    try {
      const b = z.object({ token: z.string().regex(/^[0-9a-fA-F]{32,200}$/), environment: z.enum(["production", "sandbox"]).default("production"), label: z.string().trim().max(80).optional() }).parse(req.body);
      const user = (req as { user?: { id: string } | null }).user;
      const row = push.subscribeApns(b.token, b.environment, b.label, user && user.id !== "proxy" ? user.id : null);
      return reply.code(201).send({ ok: true, endpoint: row.endpoint, subscribers: push.count(), ready: Boolean(push.apns?.configured) });
    } catch (err) {
      return reply.code(400).send(bad(err));
    }
  });
  app.get("/api/push/apns/settings", async (_req, reply) => (push.apns ? push.apns.publicSettings() : reply.code(404).send({ error: "Indisponible" })));
  app.put("/api/push/apns/settings", async (req, reply) => {
    try {
      if (!push.apns) return reply.code(404).send({ error: "Indisponible" });
      return push.apns.save(req.body);
    } catch (err) {
      return reply.code(400).send(bad(err));
    }
  });

  /** Essai : à ce téléphone seulement (endpoint donné) ou à tous. */
  app.post("/api/push/test", async (req, reply) => {
    try {
      const { endpoint } = z.object({ endpoint: z.string().max(2000).optional() }).parse(req.body ?? {});
      if (endpoint && !push.list().some((s) => s.endpoint === endpoint)) return reply.code(404).send({ error: "Ce téléphone n'est pas abonné" });
      if (!push.count()) return reply.code(409).send({ error: "Aucun téléphone abonné" });
      const message = `Alerte de test depuis ${siteName()} ✅`;
      const r = await push.send({ title: "NeoHome", body: message, url: "/#/alertes", tag: "test", level: "info" }, endpoint);
      remember({ at: Date.now(), title: "Essai d'alerte", message, source: "essai", level: "info" });
      return r;
    } catch (err) {
      return reply.code(400).send(bad(err));
    }
  });
}
