import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { VirtualService } from "../virtual.js";

/** Appareils virtuels et testeur d'expressions (mode expert). */
export function registerVirtualApi(app: FastifyInstance, virtual: VirtualService) {
  const fail = (reply: FastifyReply, err: unknown) => {
    const e = err as Error & { status?: number };
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "Données invalides", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) });
    return reply.code(typeof e.status === "number" ? e.status : 400).send({ error: e.message });
  };
  app.get("/api/virtual", async () => virtual.defs());
  app.post("/api/virtual", async (req, reply) => {
    try {
      return virtual.create(req.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.put<{ Params: { id: string } }>("/api/virtual/:id", async (req, reply) => {
    try {
      return virtual.update(req.params.id, req.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.delete<{ Params: { id: string } }>("/api/virtual/:id", async (req) => {
    virtual.remove(req.params.id);
    return { ok: true };
  });
  app.post("/api/expr/test", async (req, reply) => {
    try {
      const { expr } = z.object({ expr: z.string().max(1000) }).parse(req.body);
      return virtual.test(expr);
    } catch (err) {
      return fail(reply, err);
    }
  });
}
