import type { FastifyInstance, FastifyReply } from "fastify";
import { houseTz } from "../tz.js";
import { z } from "zod";
import { adviseCurrent, DEFAULT_SURPLUS, VOLTS, type SurplusInput, type SurplusSettings } from "../energy/surplus.js";
import { inSlots, isOffPeak, type TariffService } from "../energy/tariffs.js";
import type { ZendureService } from "../energy/zendure.js";
import type { OcppServer } from "../ev/ocpp.js";
import type { Store } from "../store/db.js";
import { downsample } from "./server.js";

export interface EvContext {
  store: Store;
  ocpp: OcppServer;
  zendure?: ZendureService;
  tariffs?: TariffService;
  /** Où la borne doit se connecter. */
  ocppPort: number;
  tokenRequired: boolean;
  now?: () => number;
}

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof z.ZodError) return reply.code(400).send({ error: "Données invalides", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) });
  const e = err as Error & { status?: number };
  return reply.code(typeof e.status === "number" ? e.status : 502).send({ error: e.message });
}

const parisMinute = (t: number) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: houseTz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t));
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
};

const SettingsBody = z.object({
  mode: z.enum(["off", "solar", "solar+min", "night"]),
  minA: z.number().int().min(6).max(32),
  maxA: z.number().int().min(6).max(32),
  phases: z.union([z.literal(1), z.literal(3)]),
  batteryFirstUntilSoc: z.number().min(0).max(100),
  subscriptionKva: z.number().min(0).max(36),
});

/** Borne de recharge (OCPP), conseil solaire et batteries Zendure. */
export function registerEvApi(app: FastifyInstance, ctx: EvContext) {
  const { store, ocpp } = ctx;
  const now = ctx.now ?? (() => Date.now());
  const settings = (): SurplusSettings => ({ ...DEFAULT_SURPLUS, ...store.setting<Partial<SurplusSettings>>("ev.surplus", {}) });

  /** Entrées du conseil : mesures connues aujourd'hui (batterie Zendure, borne) ; compteur en temps réel à venir (TIC). */
  const advice = () => {
    const s = settings();
    const charger = ocpp.view();
    const z = ctx.zendure?.enabled ? ctx.zendure.summary().totals : null;
    const carW = charger?.powerW ?? 0;
    const input: SurplusInput = {
      solarW: z?.solarW ?? null,
      houseW: null,
      gridW: null,
      carW,
      batterySoc: z?.soc ?? null,
      batteryW: z?.batteryW ?? null,
      currentA: carW > 0 ? Math.round(carW / (VOLTS * s.phases)) : 0,
      offPeak: ctx.tariffs ? isOffPeak(ctx.tariffs.settings(), now()) : inSlots(parisMinute(now()), [["22:00", "06:00"]]),
    };
    return { settings: s, input, advice: adviseCurrent(input, s), automatic: false };
  };

  app.get("/api/ev", async () => {
    const charger = ocpp.view();
    const since = now() - 864e5;
    return {
      setup: { port: ctx.ocppPort, path: "/ocpp/borne", url: `ws://<IP du Pi>:${ctx.ocppPort}/ocpp/borne`, tokenRequired: ctx.tokenRequired },
      charger,
      chargers: ocpp.list().length,
      session: charger ? ocpp.currentSession(charger.id) : null,
      sessions: ocpp.sessions(10).filter((x) => x.stopAt !== null),
      monthKWh: ocpp.monthKWh(),
      power: charger ? downsample(store.historyPoints(charger.deviceId, "powerW", since), 600) : [],
      advice: advice(),
    };
  });

  app.post("/api/ev/start", async (_req, reply) => {
    try {
      await ocpp.remoteStart();
      return { ok: true, charger: ocpp.view() };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/ev/stop", async (_req, reply) => {
    try {
      await ocpp.remoteStop();
      return { ok: true, charger: ocpp.view() };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/ev/limit", async (req, reply) => {
    try {
      const { amps } = z.object({ amps: z.number().refine((a) => a === 0 || (a >= 6 && a <= 32), "0 (pause) ou entre 6 et 32 A") }).parse(req.body);
      await ocpp.setCurrentLimit(undefined, amps, settings().phases);
      return { ok: true, charger: ocpp.view() };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Conseil de recharge solaire : affiché seulement, aucun ordre n'est envoyé. */
  app.get("/api/ev/advice", async () => advice());

  app.put("/api/ev/settings", async (req, reply) => {
    try {
      const b = SettingsBody.parse(req.body);
      if (b.minA > b.maxA) return reply.code(400).send({ error: "Le minimum dépasse le maximum" });
      store.setSetting("ev.surplus", b);
      return advice();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get("/api/zendure", async () => {
    if (!ctx.zendure?.enabled) return { enabled: false, batteries: [], totals: null };
    const s = ctx.zendure.summary();
    const since = now() - 864e5;
    const first = s.batteries[0];
    return { ...s, history: first ? { soc: downsample(store.historyPoints(first.deviceId, "soc", since), 300), solarW: downsample(store.historyPoints(first.deviceId, "solarW", since), 300) } : null };
  });
}
