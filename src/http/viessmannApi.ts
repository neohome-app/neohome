import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { P300Error } from "../viessmann/p300.js";
import { SettingError, settingsList, type ViessmannService } from "../viessmann/service.js";

/**
 * Chaudière Viessmann par Optolink.
 *  GET  /api/viessmann        état de la liaison, dernières valeurs, réglages modifiables et leurs bornes
 *  POST /api/viessmann/set    { key, value } : change un réglage (consignes, programme), relu derrière
 *  PUT  /api/viessmann        { address } : adresse du relais (ou null pour arrêter) — administrateur
 *  POST /api/viessmann/read   { address: "0800", length: 2 } : lecture brute d'une adresse — administrateur
 */
export function registerViessmannApi(app: FastifyInstance, ctx: { viessmann: ViessmannService }) {
  const { viessmann } = ctx;

  app.get("/api/viessmann", async () => ({ ...viessmann.state(), settings: settingsList() }));

  app.post("/api/viessmann/set", async (req, reply) => {
    const body = z.object({ key: z.string().max(40), value: z.number() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Réglage et valeur attendus" });
    try {
      return await viessmann.set(body.data.key, body.data.value);
    } catch (e) {
      return reply.code(e instanceof SettingError ? e.status : 502).send({ error: (e as Error).message });
    }
  });

  app.put("/api/viessmann", async (req, reply) => {
    const body = z.object({ address: z.string().max(120).nullable() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Adresse attendue" });
    try {
      viessmann.configure(body.data.address);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    return viessmann.state();
  });

  app.post("/api/viessmann/read", async (req, reply) => {
    const body = z.object({ address: z.string().regex(/^[0-9a-fA-F]{1,4}$/), length: z.number().int().min(1).max(32) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Adresse en hexadécimal (0800) et longueur de 1 à 32 octets" });
    try {
      return { address: body.data.address.toUpperCase().padStart(4, "0"), length: body.data.length, bytes: await viessmann.probe(parseInt(body.data.address, 16), body.data.length) };
    } catch (e) {
      const refused = e instanceof P300Error && e.kind === "refused";
      return reply.code(refused ? 404 : 502).send({ error: (e as Error).message });
    }
  });
}
