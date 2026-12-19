import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { CameraService } from "../camera.js";

export function registerCameraApi(app: FastifyInstance, cams: CameraService) {
  const fail = (reply: FastifyReply, err: unknown) => {
    const e = err as Error & { status?: number };
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "Données invalides", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) });
    return reply.code(e.status ?? 400).send({ error: e.message });
  };
  app.get("/api/cameras", async () => cams.list());
  app.post("/api/cameras", async (req, reply) => {
    try {
      return cams.add(req.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.delete<{ Params: { id: string } }>("/api/cameras/:id", async (req) => {
    cams.remove(req.params.id);
    return { ok: true };
  });
  app.get<{ Params: { id: string } }>("/api/cameras/:id/snapshot", async (req, reply) => {
    try {
      const s = await cams.snapshot(req.params.id);
      return reply.header("content-type", s.type).header("cache-control", "no-store").header("x-snapshot-at", String(s.at)).send(s.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
}
