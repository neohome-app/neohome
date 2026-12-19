import { describe, expect, it } from "vitest";
import { originWhy } from "../src/activity.js";
import type { Notification } from "../src/automation/engine.js";
import type { PlanItem } from "../src/automation/scenes.js";
import type { Device } from "../src/devices.js";
import { RULES, hysteresisBand, hysteresisSetpoint, hysteresisStep, hysteresisWhy, type HystMemory } from "../src/heating/calibration.js";
import { HeatingService, parisToUtc, type Program } from "../src/heating/schedule.js";
import { stuckRequested, stuckValveMessage } from "../src/heating/valveWatch.js";
import { Store } from "../src/store/db.js";

const MIN = 60e3;
const H = 3600e3;
const SPIRIT = { min: 8, max: 28, step: 0.5 };
const FIBARO = { min: 10, max: 30, step: 0.5 };

/* ---------- Fonctions pures ---------- */

describe("tout ou rien : décision", () => {
  const open = (at = 0, wanted = 20): HystMemory => ({ state: "open", wanted, at });
  const closed = (at = 0, wanted = 20): HystMemory => ({ state: "closed", wanted, at });
  const T = 60 * MIN;

  it("écart toléré : 20 °C, 1 °C → 19,5 – 20,5 °C", () => {
    expect(hysteresisBand(20, 1)).toEqual({ low: 19.5, high: 20.5 });
    expect(hysteresisBand(19, 0.4)).toEqual({ low: 18.8, high: 19.2 });
    expect(hysteresisBand(21.5, 3)).toEqual({ low: 20, high: 23 });
  });

  it("ouvre sous le bas de l'écart, ferme au-dessus du haut, ne change rien entre les deux", () => {
    expect(hysteresisStep(19.4, 20, 1, closed(), T)).toEqual({ state: "open", reason: "below", switched: true });
    expect(hysteresisStep(19.5, 20, 1, closed(), T)).toEqual({ state: "open", reason: "below", switched: true }); // borne comprise
    expect(hysteresisStep(20.6, 20, 1, open(), T)).toEqual({ state: "closed", reason: "above", switched: true });
    expect(hysteresisStep(20.5, 20, 1, open(), T)).toEqual({ state: "closed", reason: "above", switched: true });
    // Entre 19,5 et 20,5 : on garde l'état précédent, dans un sens comme dans l'autre.
    for (const room of [19.6, 20, 20.4]) {
      expect(hysteresisStep(room, 20, 1, open(), T)).toEqual({ state: "open", reason: "hold", switched: false });
      expect(hysteresisStep(room, 20, 1, closed(), T)).toEqual({ state: "closed", reason: "hold", switched: false });
    }
    // Déjà dans le bon état : rien.
    expect(hysteresisStep(19, 20, 1, open(), T)).toMatchObject({ state: "open", switched: false });
    expect(hysteresisStep(21, 20, 1, closed(), T)).toMatchObject({ state: "closed", switched: false });
  });

  it("mise en route : ouvert si la pièce est sous la consigne, sinon fermé", () => {
    expect(hysteresisStep(19.8, 20, 1, null, T)).toEqual({ state: "open", reason: "first", switched: true });
    expect(hysteresisStep(20, 20, 1, null, T)).toEqual({ state: "closed", reason: "first", switched: true });
    expect(hysteresisStep(20.2, 20, 1, null, T)).toEqual({ state: "closed", reason: "first", switched: true });
  });

  it("10 min au moins entre deux bascules d'une tête ; une consigne voulue changée passe tout de suite", () => {
    expect(RULES.hysteresis.minSwitchMs).toBe(10 * MIN);
    expect(hysteresisStep(19, 20, 1, closed(T - 9 * MIN), T)).toEqual({ state: "closed", reason: "wait", switched: false });
    expect(hysteresisStep(19, 20, 1, closed(T - 10 * MIN), T)).toEqual({ state: "open", reason: "below", switched: true });
    // Programme Confort → Nuit une minute après une bascule : nouvel état tout de suite.
    expect(hysteresisStep(19.8, 16, 1, open(T - MIN, 20), T)).toEqual({ state: "closed", reason: "target", switched: true });
    expect(hysteresisStep(19.8, 21, 1, closed(T - MIN, 20), T)).toEqual({ state: "open", reason: "target", switched: true });
  });

  it("consigne envoyée : ouvert = voulue + 4 °C (bornée, au pas de la tête), fermé = minimum de la tête", () => {
    expect(hysteresisSetpoint("open", 20, SPIRIT)).toBe(24);
    expect(hysteresisSetpoint("open", 19.3, SPIRIT)).toBe(23.5);
    expect(hysteresisSetpoint("open", 26, SPIRIT)).toBe(28);
    expect(hysteresisSetpoint("closed", 20, SPIRIT)).toBe(8);
    expect(hysteresisSetpoint("closed", 20, FIBARO)).toBe(10);
  });

  it("phrase du fil d'activité", () => {
    expect(hysteresisWhy(19.4, 20, 1, "open")).toBe("régulation par sonde : pièce 19,4 °C, sous 19,5 °C → radiateur ouvert");
    expect(hysteresisWhy(20.6, 20, 1, "closed")).toBe("régulation par sonde : pièce 20,6 °C, au-dessus de 20,5 °C → radiateur fermé");
    expect(hysteresisWhy(19.8, 20, 1, "open")).toBe("régulation par sonde : pièce 19,8 °C, sous les 20 °C voulus → radiateur ouvert");
    expect(hysteresisWhy(20.2, 20, 1, "closed")).toBe("régulation par sonde : pièce 20,2 °C, déjà à la consigne (20 °C) → radiateur fermé");
    expect(originWhy("planning Salon · Confort | régulation par sonde : pièce 19,4 °C, sous 19,5 °C → radiateur ouvert")).toBe(
      "Planning « Salon » : Confort — Régulation par sonde : pièce 19,4 °C, sous 19,5 °C → radiateur ouvert",
    );
    expect(originWhy("fin de régulation par sonde · 20.5")).toBe("Fin de la régulation par sonde (plus de planning ni de réglage temporaire) : la tête reprend 20,5 °C et se règle seule");
  });

  it("vanne qui ne ferme pas : la consigne demandée est la consigne voulue en tout ou rien", () => {
    const closedHead = { state: { known: true, off: false, setpoint: 8 }, frostMin: 8 };
    expect(stuckRequested([closedHead], 8, null)).toBe(8);
    expect(stuckRequested([closedHead], 8, 20)).toBe(20);
    expect(stuckValveMessage("Salon", { temperature: 24.5, requested: 20, rise: 1.6, burnerMinutes: 60 }, true)).toMatch(/^Salon : le radiateur semble chauffer alors que la sonde l'a fermé \(24,5 °C pour 20 °C demandés\)/);
  });
});

/* ---------- Dans le planning ---------- */

const every = (slots: Program["days"][1]): Program["days"] => ({ 1: slots, 2: slots, 3: slots, 4: slots, 5: slots, 6: slots, 7: slots });
// Confort (20 °C) de 7 h à 22 h, Nuit (16 °C) ensuite.
const DAYS = every([{ at: "07:00", preset: "comfort" }, { at: "22:00", preset: "night" }]);
const dev = (id: string, kind: Device["kind"], model: string, integration: Device["integration"] = "zwave"): Device => ({ id, name: id, kind, room: "salon", integration, externalId: null, nodeId: null, model }) as unknown as Device;
const flush = () => new Promise((r) => setTimeout(r, 0));
const REF = { deviceId: "s1", key: "temperature" };

/** Service de test ; le premier envoi du planning (sans sonde) est fait et oublié. */
async function setup(now: { t: number }, devices: Device[] = [dev("v1", "trv", "Spirit"), dev("v2", "trv", "Eurotronic Spirit"), dev("f1", "trv", "Fibaro FGT-001"), dev("s1", "sensor", "SNZB-02D", "zigbee")], program = true) {
  const store = new Store(":memory:");
  const sent: Array<{ origin: string; plan: PlanItem[] }> = [];
  const notes: Notification[] = [];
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
  if (program) svc.assign("salon", svc.createProgram({ name: "Test", days: DAYS }).id);
  const temp = (id: string, v: number, at = now.t) => store.upsertReading(id, "temperature", v, at, "test");
  /** Les têtes disent être en chauffe (mode Z-Wave 1). */
  const heatMode = (at = now.t) => ["v1", "v2"].forEach((id) => store.upsertReading(id, "mode", 1, at, "test"));
  await flush();
  return { svc, sent, store, notes, temp, heatMode };
}

/** Ce qu'a reçu chaque tête (dernier ordre). */
const received = (sent: Array<{ plan: PlanItem[] }>) => Object.fromEntries(sent.flatMap((s) => s.plan.map((p) => [p.device.id, p.frost ? "hors-gel" : p.setpoint])));
const items = (sent: Array<{ plan: PlanItem[] }>) => sent.flatMap((s) => s.plan);

describe("planning réglé en tout ou rien par la sonde", () => {
  it("ouvre sous 19,5 °C, ferme au-dessus de 20,5 °C, un seul ordre par bascule, rien entre les deux", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 18, 0) };
    const { svc, sent, temp, heatMode } = await setup(now);
    const T0 = now.t;
    temp("s1", 19.4, T0 - 40 * MIN);
    sent.length = 0;
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis", windowDetection: false });
    await flush();
    await svc.tick();
    // Spirit : ouvertes (24 °C, mode chauffe car la tête n'a encore rien dit) ; la Fibaro mesure elle-même et garde ses 20 °C.
    expect(received(sent)).toEqual({ v1: 24, v2: 24 });
    expect(items(sent).find((p) => p.device.id === "v1")).toMatchObject({ mode: "heat", setpoint: 24 });
    const why = sent.find((s) => s.plan.some((p) => p.device.id === "v1"))!.origin;
    expect(originWhy(why)).toBe("Planning « Test » : Confort — Régulation par sonde : pièce 19,4 °C, sous 19,5 °C → radiateur ouvert");
    let cal = svc.view("salon").calibration;
    expect(cal).toMatchObject({ regulation: "hysteresis", hysteresis: 1, correction: true, band: { low: 19.5, high: 20.5 }, wanted: 20 });
    expect(cal.valves.find((v) => v.deviceId === "v1")).toMatchObject({ state: "open", open: true, closed: false, lastSwitchAt: T0, corrected: true });
    expect(cal.valves.find((v) => v.deviceId === "f1")).toMatchObject({ state: null, corrected: false, skipped: "external" });
    // La pièce affiche la consigne voulue, pas les 24 °C envoyés.
    expect(svc.wantedSetpoint("salon")).toBe(20);
    heatMode(T0 + 30e3);
    sent.length = 0;

    now.t = T0 + MIN;
    await svc.tick();
    expect(sent).toHaveLength(0);

    temp("s1", 20.2, T0 + 5 * MIN); // dans l'écart : on continue de chauffer
    now.t = T0 + 40 * MIN;
    await svc.tick();
    expect(sent).toHaveLength(0);

    temp("s1", 20.6, T0 + 45 * MIN);
    now.t = T0 + 80 * MIN;
    await svc.tick();
    // Fermées : 8 °C, une seule commande par tête (déjà en chauffe : pas de mode), la Fibaro n'est pas réveillée.
    expect(items(sent)).toEqual([
      { device: expect.objectContaining({ id: "v1" }), setpoint: 8 },
      { device: expect.objectContaining({ id: "v2" }), setpoint: 8 },
    ]);
    expect(originWhy(sent[0]!.origin)).toBe("Planning « Test » : Confort — Régulation par sonde : pièce 20,6 °C, au-dessus de 20,5 °C → radiateur fermé");
    cal = svc.view("salon").calibration;
    expect(cal.valves.find((v) => v.deviceId === "v2")).toMatchObject({ state: "closed", closed: true, lastSwitchAt: T0 + 80 * MIN, sent: 8 });
    expect(svc.room("salon").applied?.key).toBe("heat:20|f1=20,v1=closed:8,v2=closed:8");
    sent.length = 0;

    // Chute brutale juste après : la pièce passe sous 19,5 °C mais la bascule attend 10 min.
    temp("s1", 14, T0 + 81 * MIN);
    now.t = T0 + 89 * MIN;
    await svc.tick();
    expect(sent).toHaveLength(0);
    expect(svc.view("salon").calibration.valves.find((v) => v.deviceId === "v1")?.state).toBe("closed");
    now.t = T0 + 91 * MIN;
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 24, v2: 24 });
    sent.length = 0;

    // Consigne voulue changée une minute après : nouvel état tout de suite (17 °C, la sonde affiche 14 °C → ouvert, 17 + 4 °C).
    now.t = T0 + 92 * MIN;
    svc.setOverride("salon", { setpoint: 17, until: 60 });
    await flush();
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 21, v2: 21, f1: 17 });
    expect(svc.view("salon").calibration.band).toEqual({ low: 16.5, high: 17.5 });
  });

  it("décide sur la dernière valeur de la sonde, pas sur la moyenne : 19,5 °C affichés → les deux radiateurs s'ouvrent", async () => {
    const now = { t: parisToUtc(2026, 10, 31, 18, 0) };
    const { svc, sent, temp, heatMode } = await setup(now);
    const T0 = now.t;
    temp("s1", 20.6, T0 - 5 * MIN);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis", windowDetection: false });
    await flush();
    await svc.tick();
    expect(svc.view("salon").calibration.valves.find((v) => v.deviceId === "v1")?.state).toBe("closed");
    heatMode(T0 + 30e3);
    sent.length = 0;
    // La pièce refroidit doucement : la moyenne sur 30 min est encore à ~19,8 °C, la sonde affiche 19,5 °C.
    temp("s1", 20.1, T0 + 10 * MIN);
    temp("s1", 19.8, T0 + 20 * MIN);
    temp("s1", 19.5, T0 + 29 * MIN);
    now.t = T0 + 30 * MIN;
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 24, v2: 24 });
    expect(originWhy(sent[0]!.origin)).toContain("pièce 19,5 °C");
  });

  it("sonde muette : une seule alerte, puis « de retour » quand elle revient", async () => {
    const now = { t: parisToUtc(2026, 11, 1, 8, 0) };
    const { svc, notes, temp } = await setup(now);
    const T0 = now.t;
    temp("s1", 19.8, T0);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis", windowDetection: false });
    await flush();
    await svc.tick();
    expect(notes.filter((n) => /sonde/.test(n.title))).toHaveLength(0);
    // 50 min sans rien : normal pour une sonde qui n'envoie qu'aux changements, pas d'alerte.
    now.t = T0 + 50 * MIN;
    await svc.tick();
    expect(notes.filter((n) => /ne répond plus/.test(n.title))).toHaveLength(0);
    // Plus rien depuis 2 h 10 (Zigbee2MQTT arrêté) : alerte, une seule fois.
    now.t = T0 + 130 * MIN;
    await svc.tick();
    now.t = T0 + 150 * MIN;
    await svc.tick();
    const silent = notes.filter((n) => /ne répond plus/.test(n.title));
    expect(silent).toHaveLength(1);
    expect(silent[0]).toMatchObject({ title: "Salon : la sonde ne répond plus", level: "warning" });
    expect(silent[0]!.message).toMatch(/^La sonde n'a rien envoyé depuis/);
    // Elle revient.
    temp("s1", 19.6, T0 + 151 * MIN);
    now.t = T0 + 152 * MIN;
    await svc.tick();
    expect(notes.filter((n) => /de retour/.test(n.title))).toHaveLength(1);
  });

  it("sonde muette : consigne voulue normale, et la pièce dit pourquoi ; reprise tout de suite au retour de la sonde", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 18, 0) };
    const { svc, sent, temp } = await setup(now);
    const T0 = now.t;
    temp("s1", 19.0, T0 - 40 * MIN);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis" });
    await flush();
    expect(received(sent)).toMatchObject({ v1: 24, v2: 24 });
    sent.length = 0;
    now.t = T0 + 90 * MIN; // plus rien de la sonde depuis 2 h 10
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 20, v2: 20 });
    expect(originWhy(sent[0]!.origin)).toBe("Planning « Test » : Confort — Sans régulation par sonde : la sonde n'a rien envoyé depuis 2 h 10");
    const cal = svc.view("salon").calibration;
    expect(cal.fallback).toBe("la sonde n'a rien envoyé depuis 2 h 10");
    expect(cal.valves.find((v) => v.deviceId === "v1")).toMatchObject({ state: null, lastSwitchAt: null });
    sent.length = 0;
    temp("s1", 19.0);
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 24, v2: 24 });
  });

  it("hors-gel de la maison : hors-gel partout, puis reprise immédiate selon la pièce", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 18, 0) };
    const { svc, sent, temp } = await setup(now);
    temp("s1", 20.8, now.t - 40 * MIN);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis", windowDetection: false });
    await flush();
    await svc.tick();
    expect(received(sent)).toMatchObject({ v1: 8, v2: 8 }); // 20,8 °C : fermé
    sent.length = 0;
    now.t += MIN;
    svc.setMode({ mode: "frost" });
    await flush();
    await svc.tick();
    expect(received(sent)).toEqual({ v1: "hors-gel", v2: "hors-gel", f1: "hors-gel" });
    expect(svc.view("salon").calibration.valves.find((v) => v.deviceId === "v1")?.state).toBeNull();
    sent.length = 0;
    temp("s1", 18, now.t - 35 * MIN);
    now.t += 2 * MIN; // moins de 10 min après la dernière bascule : la reprise n'attend pas
    svc.setMode({ mode: "home" });
    await flush();
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 24, v2: 24, f1: 20 });
  });

  it("réglage arrêté : les têtes reprennent la consigne voulue", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 18, 0) };
    const { svc, sent, temp } = await setup(now);
    temp("s1", 19, now.t - 40 * MIN);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis" });
    await flush();
    await svc.tick();
    sent.length = 0;
    svc.setSensor("salon", { referenceSensor: REF, regulation: "none" });
    await flush();
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 20, v2: 20 });
    expect(originWhy(sent[0]!.origin)).toBe("Planning « Test » : Confort — Régulation par sonde arrêtée : la tête se règle seule");
    expect(svc.view("salon").calibration).toMatchObject({ regulation: "none", correction: false, band: null });
  });

  it("pièce sans programme : la dérogation finie rend la consigne de la pièce ; sans consigne, les têtes ne restent pas à 24 °C", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 18, 0) };
    const { svc, sent, temp } = await setup(now, undefined, false);
    temp("s1", 19, now.t - 40 * MIN);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis" });
    expect(svc.view("salon").manualSetpoint).toBe(20); // têtes muettes : Confort
    svc.setOverride("salon", { setpoint: 20.5, until: 60 });
    await flush();
    await svc.tick();
    expect(received(sent)).toMatchObject({ v1: 24.5, v2: 24.5, f1: 20.5 });
    sent.length = 0;
    now.t += 61 * MIN;
    temp("s1", 19.2);
    await svc.tick();
    // Retour à la consigne de la pièce (20 °C) : la sonde continue de piloter.
    expect(received(sent)).toEqual({ v1: 24, v2: 24, f1: 20 });
    expect(svc.view("salon").target).toMatchObject({ source: "manual", setpoint: 20 });
    sent.length = 0;
    // Consigne de la pièce retirée : plus rien à tenir, les têtes reprennent la dernière consigne voulue.
    svc.setManualSetpoint("salon", null);
    await flush();
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 20, v2: 20 });
    expect(originWhy(sent[0]!.origin)).toBe("Fin de la régulation par sonde (plus de planning ni de réglage temporaire) : la tête reprend 20 °C et se règle seule");
    sent.length = 0;
    now.t += 5 * MIN;
    await svc.tick();
    expect(sent).toHaveLength(0);
  });

  it("ancien réglage « correction: true » : correction douce, comme avant", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent, store, temp } = await setup(now);
    temp("s1", 19.0, now.t - 40 * MIN);
    temp("v1", 20.5, now.t - 40 * MIN);
    temp("v2", 21.0, now.t - 40 * MIN);
    store.setSetting("heating.sensors", { salon: { referenceSensor: REF, correction: true, windowDetection: true } });
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 21.5, v2: 22, f1: 20 });
    expect(svc.view("salon").calibration).toMatchObject({ regulation: "offset", correction: true, band: null });
    expect(svc.sensorSettings("salon")).toMatchObject({ regulation: "offset", hysteresis: 1, correction: true });
  });

  it("sonde présente sans régulation (« correction: false ») : rien n'est changé dans les consignes", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent, store, temp } = await setup(now);
    temp("s1", 19.0, now.t - 40 * MIN);
    store.setSetting("heating.sensors", { salon: { referenceSensor: REF, correction: false, windowDetection: true } });
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 20, v2: 20, f1: 20 });
    expect(svc.view("salon").calibration).toMatchObject({ regulation: "none", correction: false });
    expect(svc.wantedSetpoint("salon")).toBeNull();
  });

  it("l'alerte « ne chauffe pas » suit la consigne voulue, pas les 24 °C envoyés", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 9, 0) };
    const { svc, notes, temp } = await setup(now);
    temp("s1", 17.1);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis", windowDetection: false });
    await flush();
    const T0 = now.t;
    for (let m = 0; m <= 3 * 60; m += 10) {
      now.t = T0 + m * MIN;
      temp("s1", 17.1);
      await svc.tick();
    }
    expect(notes).toHaveLength(1);
    expect(notes[0]!.message).toBe("Le salon ne chauffe pas : 17,1 °C depuis 2 h pour 20 °C demandés. Vanne, piles ou chaudière à vérifier.");
  });

  describe("vanne qui ne ferme pas", () => {
    // 23 h : Nuit, 16 °C voulus. Têtes fermées par la sonde (8 °C) depuis 5 h, brûleur allumé 1 h.
    const night = parisToUtc(2026, 10, 28, 23, 0);
    async function scene(from: number, to: number) {
      const now = { t: night };
      const ctx = await setup(now, [dev("v1", "trv", "Spirit"), dev("s1", "sensor", "SNZB-02D", "zigbee")]);
      const { store } = ctx;
      store.upsertReading("v1", "mode", 1, night - 5 * H, "test");
      store.upsertReading("v1", "setpoint", 8, night - 5 * H, "test");
      store.upsertReading("boiler", "burnerOn", false, night - 4 * H, "neohome");
      store.upsertReading("boiler", "burnerOn", true, night - 110 * MIN, "neohome");
      store.upsertReading("boiler", "burnerOn", false, night - 50 * MIN, "neohome");
      for (let i = 0; i <= 12; i++) ctx.temp("s1", from + ((to - from) * i) / 12, night - 3 * H + i * 15 * MIN);
      ctx.svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis", windowDetection: false });
      return ctx;
    }

    it("une pièce fermée par la sonde qui reste un peu chaude n'est pas une vanne bloquée", async () => {
      // 16 → 19 °C en 3 h (+1,9 °C en 2 h) : au-dessus de 8 + 4 (l'ancienne règle aurait alerté), mais sous 16 + 4.
      const { svc, notes } = await scene(16, 19);
      await flush();
      await svc.tick();
      expect(svc.view("salon").calibration.valves[0]).toMatchObject({ state: "closed" });
      expect(notes).toHaveLength(0);
    });

    it("mais elle alerte si la pièce dépasse vraiment (≥ voulue + 4 °C et monte, la nuit, brûleur allumé)", async () => {
      const { svc, notes } = await scene(18, 21.6);
      await flush();
      await svc.tick();
      expect(notes).toHaveLength(1);
      expect(notes[0]!.message).toMatch(/^Salon : le radiateur semble chauffer alors que la sonde l'a fermé \(21,\d °C pour 16 °C demandés\)/);
    });
  });
});
