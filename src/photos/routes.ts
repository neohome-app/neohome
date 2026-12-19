import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MAX_PHOTO_BYTES, MIME, type PhotoService } from "./photos.js";

const Settings = z.object({ enabled: z.boolean(), interval: z.number().min(5).max(600), shuffle: z.boolean() }).partial();

/**
 * Photos du diaporama de la box :
 *   GET    /api/photos             la liste et les réglages du diaporama
 *   POST   /api/photos             une photo (corps = l'image, Content-Type image/jpeg, png ou webp)
 *   GET    /api/photos/:id         l'image
 *   DELETE /api/photos/:id
 *   PUT    /api/photos/settings    { enabled, interval (s), shuffle }
 */
export function registerPhotoRoutes(app: FastifyInstance, photos: PhotoService) {
  // Corps brut pour les images (le reste de l'API reste en JSON)
  app.addContentTypeParser(/^image\/(jpeg|png|webp)$/, { parseAs: "buffer", bodyLimit: MAX_PHOTO_BYTES + 1024 }, (_req, body, done) => done(null, body));

  const view = () => ({
    photos: photos.list().map((p) => ({ id: p.id, at: p.at, by: p.by, bytes: p.bytes, url: `/api/photos/${p.id}` })),
    settings: photos.settings(),
  });

  app.get("/api/photos", async () => view());

  app.post("/api/photos", async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: "Envoie l'image elle-même (Content-Type image/jpeg, image/png ou image/webp)" });
    try {
      const user = (req as { user?: { id: string; name: string } | null }).user;
      const p = photos.add(req.body, user && user.id !== "proxy" ? user.name : null);
      return reply.code(201).send({ id: p.id, at: p.at, by: p.by, bytes: p.bytes, url: `/api/photos/${p.id}` });
    } catch (err) {
      const code = (err as { code?: number }).code;
      return reply.code(typeof code === "number" ? code : 400).send({ error: (err as Error).message });
    }
  });

  app.put("/api/photos/settings", async (req, reply) => {
    try {
      return photos.setSettings(Settings.parse(req.body ?? {}));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof z.ZodError ? "Réglages invalides" : (err as Error).message });
    }
  });

  app.get<{ Params: { id: string } }>("/api/photos/:id", async (req, reply) => {
    const r = photos.get(req.params.id);
    if (!r) return reply.code(404).send({ error: "Photo introuvable" });
    return reply.type(MIME[r.photo.ext]).header("cache-control", "private, max-age=31536000, immutable").send(r.data);
  });

  app.delete<{ Params: { id: string } }>("/api/photos/:id", async (req, reply) => {
    return photos.remove(req.params.id) ? { ok: true } : reply.code(404).send({ error: "Photo introuvable" });
  });
}
