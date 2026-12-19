import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { FuelService } from "../energy/fuel.js";

const ReadingBody = z.object({
  liters: z.number().min(0).max(100_000),
  /** Date du relevé (ms) ; maintenant par défaut. */
  at: z.number().int().positive().optional(),
  kind: z.enum(["reading", "refill"]).default("reading"),
  note: z.string().trim().max(200).optional(),
});

const SettingsBody = z.object({
  capacity: z.number().min(50).max(100_000).nullable(),
  reserve: z.number().min(0).max(10_000),
  alertDays: z.number().int().min(1).max(120),
  rateOverride: z.number().min(0.3).max(20).nullable(),
});

/** Réserve de fioul : relevés de jauge, livraisons, réglages. Les invités n'y ont pas accès (policy.ts). */
export function registerFuelApi(app: FastifyInstance, fuel: FuelService, now: () => number = () => Date.now()) {
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "Données invalides", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) });
    const e = err as Error & { status?: number };
    return reply.code(typeof e.status === "number" ? e.status : 400).send({ error: e.message });
  };

  app.get("/api/fuel", async () => fuel.report());

  app.post("/api/fuel/readings", async (req, reply) => {
    try {
      const b = ReadingBody.parse(req.body);
      if (b.at !== undefined && b.at > now() + 10 * 60_000) return reply.code(400).send({ error: "La date du relevé est dans le futur" });
      const settings = fuel.settings();
      if (settings.capacity && b.liters > settings.capacity * 1.05) return reply.code(400).send({ error: `Plus que la contenance de la cuve (${settings.capacity} L)` });
      fuel.add(b);
      fuel.check();
      return reply.code(201).send(fuel.report(0));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/fuel/readings/:id", async (req, reply) => {
    if (!fuel.remove(req.params.id)) return reply.code(404).send({ error: "Relevé inconnu" });
    fuel.check();
    return fuel.report(0);
  });

  app.put("/api/fuel/settings", async (req, reply) => {
    try {
      // Champs absents : on garde la valeur actuelle.
      const b = { ...fuel.settings(), ...SettingsBody.partial().parse(req.body) };
      fuel.setSettings({ ...b, rateOverride: b.rateOverride ? Math.round(b.rateOverride * 100) / 100 : null });
      fuel.check();
      return fuel.report(0);
    } catch (err) {
      return fail(reply, err);
    }
  });
}
