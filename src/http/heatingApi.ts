import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { buildActivity } from "../activity.js";
import type { AutomationEngine } from "../automation/engine.js";
import type { Notifier } from "../automation/notify.js";
import type { Device } from "../devices.js";
import type { Principal } from "../auth.js";
import type { ReliefGuard } from "../heating/relief.js";
import type { HeatingService, PresetTemps } from "../heating/schedule.js";
import type { Store } from "../store/db.js";

/** Routes du planning de chauffage (programmes, préréglages, pièces, dérogations). */
export function registerHeatingApi(app: FastifyInstance, heating: HeatingService, activity?: { store: Store; engine: AutomationEngine; notifier: Notifier; devices: () => Device[] }, relief?: ReliefGuard) {
  const fail = (reply: FastifyReply, err: unknown) => {
    const e = err as Error & { status?: number };
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "Données invalides", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) });
    return reply.code(typeof e.status === "number" ? e.status : 400).send({ error: e.message });
  };
  const wrap =
    <T>(fn: (req: T) => unknown) =>
    async (req: T, reply: FastifyReply) => {
      try {
        return await fn(req);
      } catch (err) {
        return fail(reply, err);
      }
    };

  app.get("/api/heating", async () => heating.overview());
  app.get<{ Querystring: { days?: string } }>("/api/activity", async (req) => {
    if (!activity) return [];
    const days = Math.min(Math.max(Number(req.query.days ?? 3) || 3, 1), 30);
    return buildActivity({ ...activity, devices: activity.devices() }, { since: Date.now() - days * 864e5, limit: 300 });
  });
  app.put("/api/heating/mode", wrap((req: { body: unknown }) => heating.setMode(req.body)));
  // Radiateur de décharge : la tête qui s'ouvre quand toutes les autres sont fermées (réglage réservé à l'admin par policy.ts).
  app.get("/api/heating/relief", async () => relief?.view() ?? null);
  app.put("/api/heating/relief", wrap((req: { body: unknown }) => {
    if (!relief) throw Object.assign(new Error("Règle de décharge indisponible"), { status: 503 });
    return relief.setConfigured(req.body);
  }));
  app.put("/api/heating/presets", wrap((req: { body: unknown }) => heating.setTemps(req.body)));
  app.post("/api/heating/programs", wrap((req: { body: unknown }) => heating.createProgram(req.body)));
  app.put<{ Params: { id: string } }>("/api/heating/programs/:id", wrap((req: { params: { id: string }; body: unknown }) => heating.updateProgram(req.params.id, req.body)));
  app.delete<{ Params: { id: string } }>(
    "/api/heating/programs/:id",
    wrap((req: { params: { id: string } }) => {
      heating.removeProgram(req.params.id);
      return { ok: true };
    }),
  );
  app.put<{ Params: { room: string } }>(
    "/api/heating/rooms/:room",
    // Programme de la pièce, « suit les modes de la maison » et consigne de la pièce sans programme
    // (famille et admin ; refusé aux invités par policy.ts).
    wrap((req: { params: { room: string }; body: unknown; user?: Principal | null }) => {
      if (req.user?.scope === "guest") throw Object.assign(new Error("Ton compte n'a pas accès à cette partie de NeoHome"), { status: 403 });
      const b = z
        .object({ programId: z.string().nullable().optional(), followHouseMode: z.boolean().optional(), manualSetpoint: z.number().min(5).max(30).nullable().optional() })
        .refine((o) => o.programId !== undefined || o.followHouseMode !== undefined || o.manualSetpoint !== undefined, "Préciser un programme, « suit les modes de la maison » ou une consigne")
        .parse(req.body);
      let view = b.programId !== undefined ? heating.assign(req.params.room, b.programId) : heating.view(req.params.room);
      if (b.followHouseMode !== undefined) view = heating.setFollowHouseMode(req.params.room, b.followHouseMode);
      if (b.manualSetpoint !== undefined) view = heating.setManualSetpoint(req.params.room, b.manualSetpoint);
      return view;
    }),
  );
  app.get<{ Params: { room: string } }>("/api/heating/rooms/:room", async (req) => heating.view(req.params.room));
  // Sonde de la pièce : réglage et choix possibles (famille et admin ; refusé aux invités par policy.ts).
  app.get<{ Params: { room: string } }>("/api/heating/rooms/:room/sensor", async (req) => ({ settings: heating.sensorSettings(req.params.room), candidates: heating.sensorCandidates(req.params.room) }));
  app.put<{ Params: { room: string } }>(
    "/api/heating/rooms/:room/sensor",
    wrap((req: { params: { room: string }; body: unknown; user?: Principal | null }) => {
      if (req.user?.scope === "guest") throw Object.assign(new Error("Ton compte n'a pas accès à cette partie de NeoHome"), { status: 403 });
      return heating.setSensor(req.params.room, req.body);
    }),
  );
  app.post<{ Params: { room: string } }>(
    "/api/heating/rooms/:room/override",
    wrap((req: { params: { room: string }; body: unknown; user?: Principal | null }) => {
      const u = req.user;
      if (u?.scope === "guest") return heating.setOverride(req.params.room, guestOverride(u, req.params.room, req.body, heating.temps()), { maxMs: GUEST_OVERRIDE_MAX_MS });
      return heating.setOverride(req.params.room, req.body);
    }),
  );
  app.delete<{ Params: { room: string } }>(
    "/api/heating/rooms/:room/override",
    wrap((req: { params: { room: string }; user?: Principal | null }) => {
      if (req.user?.scope === "guest" && !req.user.rooms.includes(req.params.room)) throw Object.assign(new Error("Cette pièce ne fait pas partie de ton accès"), { status: 403 });
      return heating.clearOverride(req.params.room);
    }),
  );
}

/** Une dérogation d'invité dure jusqu'au prochain créneau, 3 heures au plus. */
export const GUEST_OVERRIDE_MAX_MS = 3 * 3600e3;

const GuestOverride = z
  .object({ preset: z.enum(["comfort", "eco"]).optional(), setpoint: z.number().min(5).max(28).optional() })
  .refine((o) => o.preset !== undefined || o.setpoint !== undefined, "Préciser Confort, Éco ou une température");

/**
 * Ce qu'un invité peut demander : Confort, Éco ou une température dans sa fourchette, sur ses pièces.
 * Un préréglage hors fourchette est ramené dans la fourchette ; une température hors fourchette est refusée.
 */
export function guestOverride(u: Principal, room: string, body: unknown, temps: PresetTemps) {
  if (!u.rooms.includes(room)) throw Object.assign(new Error("Cette pièce ne fait pas partie de ton accès"), { status: 403 });
  const b = GuestOverride.parse(body);
  const { min, max } = u.bounds;
  if (b.setpoint !== undefined && (b.setpoint < min || b.setpoint > max)) {
    throw Object.assign(new Error(`La température doit rester entre ${fmt(min)} et ${fmt(max)} °C`), { status: 400 });
  }
  const setpoint = b.setpoint ?? Math.min(max, Math.max(min, temps[b.preset!]));
  return { preset: b.setpoint === undefined ? b.preset : undefined, setpoint, until: "next" as const };
}

const fmt = (n: number) => n.toLocaleString("fr-FR");
