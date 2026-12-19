import { describe, expect, it } from "vitest";
import { originWhy } from "../src/activity.js";
import type { Notification } from "../src/automation/engine.js";
import type { PlanItem } from "../src/automation/scenes.js";
import type { Device } from "../src/devices.js";
import {
  FAILURE_IDLE,
  WINDOW_IDLE,
  correctedSetpoint,
  failureMessage,
  failureStep,
  hysteresisBand,
  hysteresisSetpoint,
  hysteresisStep,
  hysteresisWhy,
  measure,
  nextSetpoint,
  normalizeSensorSettings,
  offsetOf,
  parseSensorSettings,
  roomPhrase,
  smooth,
  windowStep,
  type Sample,
} from "../src/heating/calibration.js";
import { HeatingService, parisToUtc, type Program } from "../src/heating/schedule.js";
import { authorize } from "../src/http/policy.js";
import type { Principal } from "../src/auth.js";
import { Store } from "../src/store/db.js";

const MIN = 60e3;
const SPIRIT = { min: 8, max: 28, step: 0.5 };

describe("consigne corrigée", () => {
  it("ajoute l'écart tête − pièce, arrondi au pas de la tête", () => {
    expect(offsetOf(21.0, 19.2)).toBe(1.8);
    expect(correctedSetpoint(20, 1.8, SPIRIT)).toBe(22); // 21,8 → 22
    expect(correctedSetpoint(20, 1.6, SPIRIT)).toBe(21.5); // 21,6 → 21,5
    expect(correctedSetpoint(20, -0.7, SPIRIT)).toBe(19.5); // tête plus froide que la pièce
  });

  it("limite la correction à ±5 °C et reste dans les bornes de la tête", () => {
    expect(offsetOf(30, 19)).toBe(5);
    expect(offsetOf(12, 19)).toBe(-5);
    expect(correctedSetpoint(26, 5, SPIRIT)).toBe(28);
    expect(correctedSetpoint(10, -5, SPIRIT)).toBe(8);
  });

  it("freine : 0,5 °C d'écart et 20 min entre deux corrections", () => {
    const last = { sent: 21.5, base: 20, at: 0 };
    expect(nextSetpoint(22, 20, last, 10 * MIN)).toEqual({ sent: 21.5, reason: "hold" }); // trop tôt
    expect(nextSetpoint(22, 20, last, 25 * MIN)).toEqual({ sent: 22, reason: "correction" });
    expect(nextSetpoint(21.5, 20, last, 60 * MIN)).toEqual({ sent: 21.5, reason: "hold" }); // rien à changer
    expect(nextSetpoint(23, 21, last, 1 * MIN)).toEqual({ sent: 23, reason: "base" }); // programme changé : tout de suite
    expect(nextSetpoint(21, 20, null, 0)).toEqual({ sent: 21, reason: "first" });
  });
});

describe("mesures", () => {
  it("lisse sur 30 min en pondérant par la durée", () => {
    const s: Sample[] = [
      [0, 20],
      [40 * MIN, 22],
    ];
    // De 25 à 40 min : 20 ; de 40 à 55 : 22.
    expect(smooth(s, 55 * MIN, 30 * MIN)).toBeCloseTo(21);
    expect(smooth(s, 100 * MIN, 30 * MIN)).toBe(22);
  });

  it("une mesure de plus de 45 min ne sert plus, sauf appareil vivant qui n'envoie qu'aux changements", () => {
    const s: Sample[] = [[0, 20]];
    expect(measure(s, 44 * MIN).ok).toBe(true);
    expect(measure(s, 50 * MIN)).toMatchObject({ ok: false, reason: "stale" });
    expect(measure(s, 50 * MIN, { seenAt: 45 * MIN }).ok).toBe(true);
    expect(measure(s, 7 * 3600e3, { seenAt: 7 * 3600e3 }).ok).toBe(false);
    expect(measure([], 0)).toMatchObject({ ok: false, reason: "missing" });
  });

  it("réglages : sonde choisie → tout ou rien (écart 1 °C) et fenêtre activés par défaut", () => {
    const ref = { deviceId: "s", key: "temperature" };
    expect(parseSensorSettings({ referenceSensor: ref })).toEqual({ referenceSensor: ref, regulation: "hysteresis", hysteresis: 1, correction: true, windowDetection: true });
    expect(parseSensorSettings({ referenceSensor: null, correction: true })).toEqual({ referenceSensor: null, regulation: "none", hysteresis: 1, correction: false, windowDetection: false });
  });

  it("réglages : compatibilité avec l'ancien « correction » et l'app iPhone", () => {
    const ref = { deviceId: "s", key: "temperature" };
    // Enregistré avant le tout ou rien : correction vraie = correction douce, fausse = rien.
    expect(normalizeSensorSettings({ referenceSensor: ref, correction: true, windowDetection: true })).toEqual({ referenceSensor: ref, regulation: "offset", hysteresis: 1, correction: true, windowDetection: true });
    expect(normalizeSensorSettings({ referenceSensor: ref, correction: false, windowDetection: false })).toMatchObject({ regulation: "none", correction: false });
    expect(normalizeSensorSettings({ referenceSensor: ref, regulation: "hysteresis", hysteresis: 1.46, correction: true, windowDetection: true })).toMatchObject({ regulation: "hysteresis", hysteresis: 1.5 });
    expect(normalizeSensorSettings(undefined)).toMatchObject({ referenceSensor: null, regulation: "none", correction: false });
    // L'app iPhone n'envoie que correction / windowDetection : le mode en place est gardé.
    const hyst = parseSensorSettings({ referenceSensor: ref, regulation: "hysteresis", hysteresis: 1.4 });
    expect(parseSensorSettings({ referenceSensor: ref, correction: true, windowDetection: false }, hyst)).toMatchObject({ regulation: "hysteresis", hysteresis: 1.4, windowDetection: false });
    const offset = normalizeSensorSettings({ referenceSensor: ref, correction: true, windowDetection: true });
    expect(parseSensorSettings({ referenceSensor: ref, correction: true, windowDetection: true }, offset)).toMatchObject({ regulation: "offset", correction: true });
    expect(parseSensorSettings({ referenceSensor: ref, correction: false, windowDetection: true }, hyst)).toMatchObject({ regulation: "none", correction: false, hysteresis: 1.4 });
    // Remise en route depuis l'app : tout ou rien.
    const none = parseSensorSettings({ referenceSensor: ref, regulation: "none" });
    expect(parseSensorSettings({ referenceSensor: ref, correction: true }, none)).toMatchObject({ regulation: "hysteresis", correction: true });
    // regulation l'emporte sur correction ; écart borné à 0,4 – 3 °C.
    expect(parseSensorSettings({ referenceSensor: ref, regulation: "offset", correction: false })).toMatchObject({ regulation: "offset", correction: true });
    expect(() => parseSensorSettings({ referenceSensor: ref, hysteresis: 0.3 })).toThrow();
    expect(() => parseSensorSettings({ referenceSensor: ref, hysteresis: 3.5 })).toThrow();
    expect(() => parseSensorSettings({ referenceSensor: ref, regulation: "pid" })).toThrow();
  });
});

describe("fenêtre ouverte", () => {
  const T = 100 * MIN;
  const falling: Sample[] = [
    [T - 30 * MIN, 20.5],
    [T - 4 * MIN, 20.1],
    [T, 19.3],
  ];

  it("chute de 1 °C en 10 min pendant la chauffe → pause de 15 min", () => {
    const r = windowStep(WINDOW_IDLE, falling, T, true);
    expect(r.state).toMatchObject({ phase: "open", until: T + 15 * MIN, from: 20.5, to: 19.3 });
    expect(r.event).toMatchObject({ type: "open", from: 20.5, to: 19.3 });
    expect(windowStep(WINDOW_IDLE, falling, T, false).state.phase).toBe("idle"); // pas de chauffe : rien
    expect(windowStep(WINDOW_IDLE, [[T - 30 * MIN, 20.5], [T, 19.8]], T, true).state.phase).toBe("idle"); // 0,7 °C : rien
  });

  it("reprend après 15 min, ne se réarme que quand la pièce ne baisse plus", () => {
    const open = windowStep(WINDOW_IDLE, falling, T, true).state;
    expect(windowStep(open, falling, T + 10 * MIN, true).state.phase).toBe("open");
    const resumed = windowStep(open, falling, T + 15 * MIN, true);
    expect(resumed.event).toEqual({ type: "resume" });
    expect(resumed.state.phase).toBe("settling");
    // Toujours en baisse 20 min plus tard : pas réarmée, pas de nouvelle pause.
    const still: Sample[] = [...falling, [T + 30 * MIN, 18.9], [T + 35 * MIN, 18.4]];
    const s2 = windowStep(resumed.state, still, T + 35 * MIN, true);
    expect(s2.state.phase).toBe("settling");
    expect(s2.event).toBeUndefined();
    // Stable : réarmée.
    const stable: Sample[] = [...still, [T + 40 * MIN, 18.5], [T + 46 * MIN, 18.6]];
    expect(windowStep(s2.state, stable, T + 46 * MIN, true)).toMatchObject({ state: { phase: "idle" }, event: { type: "rearmed" } });
  });
});

describe("pièce qui ne chauffe pas", () => {
  it("une seule alerte après 2 h sous la consigne sans monter, puis rien pendant 12 h", () => {
    const samples: Sample[] = [];
    let st = FAILURE_IDLE;
    const alerts: unknown[] = [];
    for (let m = 0; m <= 6 * 60; m += 10) {
      samples.push([m * MIN, 17.1]);
      const r = failureStep(st, 17.1, 20, samples, m * MIN);
      st = r.state;
      if (r.alert) alerts.push({ at: m, ...r.alert });
    }
    expect(alerts).toEqual([{ at: 120, temperature: 17.1, wanted: 20, hours: 2 }]);
  });

  it("pas d'alerte si la pièce monte, ni sans chauffe", () => {
    let st = FAILURE_IDLE;
    const samples: Sample[] = [];
    for (let m = 0; m <= 150; m += 10) {
      const t = 16 + m / 100; // +1,5 °C en 2 h 30
      samples.push([m * MIN, t]);
      const r = failureStep(st, t, 20, samples, m * MIN);
      st = r.state;
      expect(r.alert).toBeUndefined();
    }
    expect(failureStep({ belowSince: 0, alertedAt: null }, 16, null, samples, 3 * 3600e3).state.belowSince).toBeNull();
  });

  it("message clair", () => {
    expect(failureMessage("Salon", { temperature: 17.1, wanted: 20, hours: 2 })).toBe("Le salon ne chauffe pas : 17,1 °C depuis 2 h pour 20 °C demandés. Vanne, piles ou chaudière à vérifier.");
    expect(roomPhrase("Chambre RDC")).toBe("La chambre RDC");
    expect(roomPhrase("Entrée")).toBe("L'entrée");
    expect(roomPhrase("Sous-sol")).toBe("Le sous-sol");
  });
});

/* ---------- Dans le planning ---------- */

const every = (slots: Program["days"][1]): Program["days"] => ({ 1: slots, 2: slots, 3: slots, 4: slots, 5: slots, 6: slots, 7: slots });
const days = every([{ at: "07:00", preset: "comfort" }, { at: "22:00", preset: "night" }]);
const dev = (id: string, room: string, kind: Device["kind"], model: string, integration: Device["integration"] = "zwave"): Device => ({ id, name: id, kind, room, integration, externalId: null, nodeId: null, model }) as unknown as Device;
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(now: { t: number }) {
  const store = new Store(":memory:");
  const sent: Array<{ origin: string; plan: PlanItem[] }> = [];
  const notes: Notification[] = [];
  const devices = [dev("v1", "salon", "trv", "Spirit"), dev("v2", "salon", "trv", "Eurotronic Spirit"), dev("f1", "salon", "trv", "Fibaro FGT-001"), dev("s1", "salon", "sensor", "SNZB-02D", "zigbee")];
  const svc = new HeatingService({
    store,
    devices: () => devices,
    rooms: () => [{ id: "salon", name: "Salon", floor: null, sort: 0 }],
    apply: async (plan, origin) => {
      sent.push({ origin, plan });
      return { applied: plan, skipped: [], failed: [] };
    },
    enabled: () => true,
    now: () => now.t,
    notify: (n) => void notes.push(n),
  });
  const prog = svc.createProgram({ name: "Test", days });
  svc.assign("salon", prog.id);
  const temp = (id: string, v: number, at = now.t) => store.upsertReading(id, "temperature", v, at, "test");
  return { svc, sent, store, notes, temp };
}

const setpoints = (sent: Array<{ plan: PlanItem[] }>) => Object.fromEntries(sent.flatMap((s) => s.plan.map((p) => [p.device.id, p.frost ? "hors-gel" : p.setpoint])));

describe("planning corrigé par la sonde de pièce", () => {
  it("chaque Spirit reçoit sa consigne corrigée, la Fibaro (capteur déporté) la consigne voulue", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent, temp } = setup(now);
    temp("s1", 19.0, now.t - 60 * MIN);
    temp("v1", 20.5, now.t - 60 * MIN);
    temp("v2", 21.0, now.t - 60 * MIN);
    temp("f1", 19.4, now.t - 5 * MIN);
    temp("s1", 19.0, now.t - 2 * MIN);
    temp("v1", 20.5, now.t - 2 * MIN);
    temp("v2", 21.0, now.t - 2 * MIN);
    await svc.tick(); // sans sonde : consigne voulue partout
    sent.length = 0;
    svc.setSensor("salon", { referenceSensor: { deviceId: "s1", key: "temperature" }, regulation: "offset" });
    await flush();
    await svc.tick();
    expect(setpoints(sent)).toEqual({ v1: 21.5, v2: 22 });
    expect(sent.every((s) => s.origin.includes("correction par sonde"))).toBe(true);
    expect(originWhy(sent[0]!.origin)).toBe("Planning « Test » : Confort — Correction par sonde : pièce 19,0 °C, tête 20,5 °C, pour 20 °C voulus");
    const cal = svc.view("salon").calibration;
    expect(cal.room?.value).toBe(19);
    expect(cal.valves.find((v) => v.deviceId === "f1")).toMatchObject({ corrected: false, skipped: "external" });
    expect(cal.valves.find((v) => v.deviceId === "v1")).toMatchObject({ corrected: true, temperature: 20.5, offset: 1.5, sent: 21.5 });
    expect(cal.fallback).toBeNull();
  });

  it("freine les corrections (20 min, 0,5 °C), ne réveille que la tête concernée, applique tout de suite un changement de consigne", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent, temp } = setup(now);
    const T0 = now.t;
    temp("s1", 19.0, T0 - 40 * MIN);
    temp("v1", 20.5, T0 - 40 * MIN);
    temp("v2", 21.0, T0 - 40 * MIN);
    svc.setSensor("salon", { referenceSensor: { deviceId: "s1", key: "temperature" }, regulation: "offset" });
    await flush();
    await svc.tick();
    expect(setpoints(sent)).toEqual({ v1: 21.5, v2: 22, f1: 20 });
    sent.length = 0;

    temp("v1", 23.0, T0 + 1 * MIN);
    temp("s1", 19.0, T0 + 1 * MIN);
    temp("v2", 21.0, T0 + 1 * MIN);
    now.t = T0 + 15 * MIN; // correction voulue (22,5) mais trop tôt
    await svc.tick();
    expect(sent).toHaveLength(0);

    now.t = T0 + 21 * MIN; // moyenne 22,2 → écart 3,2 → 23 °C
    await svc.tick();
    expect(setpoints(sent)).toEqual({ v1: 23 });

    sent.length = 0;
    now.t = T0 + 22 * MIN; // nouvel écart (3,3) : pas encore 20 min → rien
    await svc.tick();
    expect(sent).toHaveLength(0);

    now.t = T0 + 31 * MIN;
    svc.setOverride("salon", { setpoint: 22, until: "next" }); // consigne voulue changée : tout de suite
    await flush();
    await svc.tick();
    // v1 : moyenne 23 → écart 4 → 26 ; v2 : écart 2 → 24 ; Fibaro : 22.
    expect(setpoints(sent)).toEqual({ v1: 26, v2: 24, f1: 22 });
    expect(sent.find((s) => s.plan.some((p) => p.device.id === "v1"))!.origin).toContain("dérogation");
  });

  it("sonde silencieuse moins de 2 h (pièce stable, elle n'envoie qu'aux changements) : toujours utilisée, sans alerte", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent, temp } = setup(now);
    temp("s1", 19.0, now.t - 50 * MIN);
    temp("v1", 20.5, now.t - 5 * MIN);
    temp("v2", 21.0, now.t - 5 * MIN);
    svc.setSensor("salon", { referenceSensor: { deviceId: "s1", key: "temperature" }, regulation: "offset" });
    await flush();
    await svc.tick();
    expect(svc.view("salon").calibration.fallback).toBeNull();
    expect(setpoints(sent)).toMatchObject({ v1: 21.5, v2: 22 });
  });

  it("sonde muette depuis plus de 2 h : consigne normale, et la pièce le dit", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 17, 0) };
    const { svc, sent, temp } = setup(now);
    temp("s1", 19.0, now.t - 130 * MIN);
    temp("v1", 20.5, now.t - 5 * MIN);
    temp("v2", 21.0, now.t - 5 * MIN);
    svc.setSensor("salon", { referenceSensor: { deviceId: "s1", key: "temperature" }, regulation: "offset" });
    await flush();
    await svc.tick();
    expect(setpoints(sent)).toEqual({ v1: 20, v2: 20, f1: 20 });
    expect(svc.view("salon").calibration.valves.find((v) => v.deviceId === "v1")).toMatchObject({ corrected: true, next: 20, sent: 20 });
    expect(svc.view("salon").calibration.fallback).toBe("la sonde n'a rien envoyé depuis 2 h 10");

    // La sonde revient : correction tout de suite.
    temp("s1", 19.0);
    await svc.tick();
    expect(setpoints(sent)).toMatchObject({ v1: 21.5, v2: 22 });
    // Puis se tait à nouveau : retour à la consigne normale (après le délai de 20 min).
    sent.length = 0;
    const T = now.t;
    for (const m of [10, 30, 50, 90, 119, 126, 130]) {
      now.t = T + m * MIN;
      temp("v1", 20.5);
      temp("v2", 21.0);
      await svc.tick();
    }
    expect(setpoints(sent)).toEqual({ v1: 20, v2: 20 });
    expect(originWhy(sent[0]!.origin)).toBe("Planning « Test » : Confort — Sans correction : la sonde n'a rien envoyé depuis 2 h 06");
  });

  it("fenêtre ouverte : hors-gel 15 min, puis reprise, sans redéclencher", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent, store, temp } = setup(now);
    const T0 = now.t;
    temp("s1", 20.5, T0 - 40 * MIN);
    temp("v1", 21.5, T0 - 40 * MIN);
    temp("v2", 21.5, T0 - 40 * MIN);
    svc.setSensor("salon", { referenceSensor: { deviceId: "s1", key: "temperature" }, correction: false });
    await flush();
    await svc.tick();
    expect(setpoints(sent)).toEqual({ v1: 20, v2: 20, f1: 20 });
    sent.length = 0;

    temp("s1", 20.1, T0 + 6 * MIN);
    temp("s1", 19.3, T0 + 10 * MIN);
    now.t = T0 + 10 * MIN;
    await svc.tick();
    expect(setpoints(sent)).toEqual({ v1: "hors-gel", v2: "hors-gel", f1: "hors-gel" });
    expect(originWhy(sent[0]!.origin)).toContain("Fenêtre ouverte détectée (Salon : 20,5 °C → 19,3 °C)");
    const events = store.setting<Array<{ title: string; why: string }>>("heating.events", []);
    expect(events[0]!.title).toBe("Salon : fenêtre ouverte ?");
    expect(events[0]!.why).toContain("de 20,5 °C à 19,3 °C");
    expect(svc.view("salon").calibration.window).toMatchObject({ phase: "open" });
    sent.length = 0;

    now.t = T0 + 20 * MIN; // pendant la pause : rien
    await svc.tick();
    expect(sent).toHaveLength(0);

    now.t = T0 + 26 * MIN; // fin de la pause
    await svc.tick();
    expect(setpoints(sent)).toEqual({ v1: 20, v2: 20, f1: 20 });
    expect(originWhy(sent[0]!.origin)).toContain("Reprise après la fenêtre ouverte");
    sent.length = 0;

    temp("s1", 19.0, T0 + 27 * MIN);
    now.t = T0 + 28 * MIN;
    await svc.tick();
    expect(sent).toHaveLength(0);
  });

  it("alerte une seule fois quand la pièce ne chauffe pas", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 9, 0) };
    const { svc, notes, temp } = setup(now);
    temp("s1", 17.1);
    svc.setSensor("salon", { referenceSensor: { deviceId: "s1", key: "temperature" }, windowDetection: false });
    await flush();
    const T0 = now.t;
    for (let m = 0; m <= 5 * 60; m += 10) {
      now.t = T0 + m * MIN;
      temp("s1", 17.1);
      temp("v1", 19.9);
      temp("v2", 19.9);
      await svc.tick();
    }
    expect(notes).toHaveLength(1);
    expect(notes[0]!.message).toBe("Le salon ne chauffe pas : 17,1 °C depuis 2 h pour 20 °C demandés. Vanne, piles ou chaudière à vérifier.");
    expect(notes[0]!.at).toBe(T0 + 120 * MIN);
  });

  it("refuse une sonde qui ne donne pas de température ; liste celles de la pièce d'abord", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, temp } = setup(now);
    temp("s1", 19.0);
    temp("v1", 20.5);
    temp("f1", 19.4);
    expect(() => svc.setSensor("salon", { referenceSensor: { deviceId: "v1", key: "temperature" } })).toThrow(/ne donne pas/);
    expect(svc.sensorCandidates("salon").map((c) => c.deviceId).sort()).toEqual(["f1", "s1"]);
  });
});

describe("droits", () => {
  const who = (scope: Principal["scope"]): Principal => ({ id: "u", name: "u", email: null, role: scope === "guest" ? "guest" : scope === "admin" ? "admin" : "member", scope, rooms: ["salon"], bounds: { min: 16, max: 22 }, validFrom: null, validTo: null, session: null }) as unknown as Principal;
  it("famille et admin règlent la sonde, pas les invités", () => {
    const url = "/api/heating/rooms/:room/sensor";
    expect(authorize(who("admin"), "PUT", url, { room: "salon" }).ok).toBe(true);
    expect(authorize(who("member"), "PUT", url, { room: "salon" }).ok).toBe(true);
    expect(authorize(who("guest"), "PUT", url, { room: "salon" }).ok).toBe(false);
    expect(authorize(who("guest"), "GET", url, { room: "salon" }).ok).toBe(false);
  });
});

