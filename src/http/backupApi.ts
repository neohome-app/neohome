import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { BackupService } from "../backup.js";

const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, err: unknown) => {
  const e = err as Error & { status?: number };
  return reply.code(e.status ?? (e instanceof z.ZodError ? 400 : 500)).send({ error: e instanceof z.ZodError ? "Réglage invalide : vérifie les champs" : e.message });
};

/**
 * Sauvegardes : réglages, destinations (test, connexion Dropbox), lancement à la demande,
 * téléchargement et restauration. `restart` : redémarre NeoHome (le conteneur repart tout seul).
 */
export function registerBackupApi(app: FastifyInstance, backup: BackupService, restart: () => void = () => process.exit(0)) {
  app.get("/api/backup", async () => ({ settings: backup.publicSettings(), last: backup.last(), history: backup.history(), progress: backup.progress(), sent: backup.sent() }));
  // Léger, demandé chaque seconde par la barre de progression pendant une sauvegarde.
  app.get("/api/backup/progress", async () => ({ progress: backup.progress() }));
  app.put("/api/backup/settings", async (req, reply) => {
    try {
      return backup.save(req.body);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof z.ZodError ? "Réglage invalide : vérifie les champs des destinations" : (err as Error).message });
    }
  });
  app.post("/api/backup/run", async (_req, reply) => {
    try {
      return await backup.run();
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.post("/api/backup/test", async (req, reply) => {
    try {
      return await backup.test(req.body);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof z.ZodError ? "Réglage invalide : vérifie les champs" : (err as Error).message });
    }
  });
  app.post("/api/backup/dropbox/start", async (req, reply) => {
    try {
      const b = z.object({ id: z.string().min(1).max(40), appKey: z.string().max(100).optional() }).parse(req.body);
      return backup.dropboxStart(b.id, b.appKey);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.post("/api/backup/dropbox/finish", async (req, reply) => {
    try {
      const b = z.object({ id: z.string().min(1).max(40), code: z.string().min(4).max(200), name: z.string().max(80).optional(), folder: z.string().max(100).optional() }).parse(req.body);
      return await backup.dropboxFinish(b.id, b.code, b.name, b.folder);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.post("/api/backup/google/start", async (req, reply) => {
    try {
      const b = z.object({ id: z.string().min(1).max(40), clientId: z.string().max(200).optional(), clientSecret: z.string().max(200).optional(), name: z.string().max(80).optional(), folder: z.string().max(100).optional() }).parse(req.body);
      return await backup.googleStart(b.id, b);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.post("/api/backup/google/poll", async (req, reply) => {
    try {
      const b = z.object({ id: z.string().min(1).max(40) }).parse(req.body);
      return await backup.googlePoll(b.id);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.get<{ Params: { file: string } }>("/api/backup/files/:file", async (req, reply) => {
    try {
      const data = backup.read(req.params.file);
      return reply.header("content-type", "application/octet-stream").header("content-disposition", `attachment; filename="${req.params.file}"`).send(data);
    } catch (err) {
      return fail(reply, err);
    }
  });
  // Restaurer une sauvegarde de la liste.
  app.post("/api/backup/restore", async (req, reply) => {
    try {
      const b = z.object({ file: z.string().max(80), passphrase: z.string().max(200).optional() }).parse(req.body);
      const r = await backup.restore(b);
      setTimeout(restart, 1500);
      return { ...r, restarting: true };
    } catch (err) {
      return fail(reply, err);
    }
  });
  // Restaurer un fichier envoyé (corps brut). La phrase secrète passe dans l'en-tête x-backup-passphrase.
  app.register(async (scoped) => {
    scoped.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 2 * 1024 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    scoped.post("/api/backup/restore/upload", { bodyLimit: 2 * 1024 * 1024 * 1024 }, async (req, reply) => {
      try {
        const pass = req.headers["x-backup-passphrase"];
        const r = await backup.restore({ data: req.body as Buffer, passphrase: typeof pass === "string" ? decodeURIComponent(pass) : undefined });
        setTimeout(restart, 1500);
        return { ...r, restarting: true };
      } catch (err) {
        return fail(reply, err);
      }
    });
  });
}
