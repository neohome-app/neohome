import { describe, expect, it } from "vitest";
import { originWhy } from "../src/activity.js";
import type { PlanItem } from "../src/automation/scenes.js";
import type { Principal } from "../src/auth.js";
import type { Device } from "../src/devices.js";
import { HeatingService, parisToUtc, type Program } from "../src/heating/schedule.js";
import { authorize } from "../src/http/policy.js";
import { Store } from "../src/store/db.js";

/**
 * Consigne de la pièce (« Manuel ») : sur la maison réelle, aucune pièce n'a de programme. La
 * régulation par sonde a besoin d'une température voulue : la pièce garde la sienne.
 */

const MIN = 60e3;
const REF = { deviceId: "s1", key: "temperature" };
const dev = (id: string, kind: Device["kind"], model: string, integration: Device["integration"] = "zwave"): Device => ({ id, name: id, kind, room: "salon", integration, externalId: null, nodeId: null, model }) as unknown as Device;
const flush = () => new Promise((r) => setTimeout(r, 0));
const every = (slots: Program["days"][1]): Program["days"] => ({ 1: slots, 2: slots, 3: slots, 4: slots, 5: slots, 6: slots, 7: slots });

async function setup(now: { t: number }) {
  const store = new Store(":memory:");
  const sent: Array<{ origin: string; plan: PlanItem[] }> = [];
  const devices = [dev("v1", "trv", "Spirit"), dev("v2", "trv", "Eurotronic Spirit"), dev("f1", "trv", "Fibaro FGT-001"), dev("s1", "sensor", "SNZB-02D", "zigbee")];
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
  });
  /** État d'une tête : mode (0 = arrêt, 1 = chauffe) et consigne. */
  const head = (id: string, mode: number, setpoint: number) => {
    store.upsertReading(id, "mode", mode, now.t - 60 * MIN, "test");
    store.upsertReading(id, "setpoint", setpoint, now.t - 60 * MIN, "test");
  };
  const temp = (id: string, v: number, at = now.t) => store.upsertReading(id, "temperature", v, at, "test");
  await flush();
  return { svc, sent, store, head, temp };
}
const received = (sent: Array<{ plan: PlanItem[] }>) => Object.fromEntries(sent.flatMap((s) => s.plan.map((p) => [p.device.id, p.frost ? "hors-gel" : p.setpoint])));

describe("consigne de la pièce sans programme", () => {
  it("au déploiement : aucune consigne, rien n'est envoyé (sonde présente sans régulation, ou pas de sonde)", async () => {
    const now = { t: parisToUtc(2026, 10, 31, 18, 0) };
    const { svc, sent, store, head, temp } = await setup(now);
    head("v1", 1, 19);
    head("v2", 1, 21);
    head("f1", 1, 20);
    temp("s1", 19.4, now.t - 10 * MIN);
    await svc.tick();
    expect(sent).toHaveLength(0);
    // Réglage tel qu'il est sur la maison : sonde choisie, « correction » arrêtée.
    store.setSetting("heating.sensors", { salon: { referenceSensor: REF, correction: false, windowDetection: false } });
    for (const m of [1, 30, 90]) {
      now.t += m * MIN;
      temp("s1", 19.4);
      await svc.tick();
    }
    expect(sent).toHaveLength(0);
    expect(svc.view("salon")).toMatchObject({ manualSetpoint: null, target: null, programId: null });
    expect(svc.overview().rooms[0]).toMatchObject({ manualSetpoint: null });
    // En Absent : comme avant, les têtes réglées plus haut qu'Éco passent en Éco (« ne fait que baisser »).
    svc.setMode({ mode: "away" });
    await flush();
    expect(received(sent)).toEqual({ v1: 17, v2: 17, f1: 17 });
    expect(svc.view("salon").manualSetpoint).toBeNull();
  });

  it("activer la régulation fixe la consigne d'après les têtes en chauffe (médiane), et le dit", async () => {
    const now = { t: parisToUtc(2026, 10, 31, 18, 0) };
    const { svc, sent, store, head, temp } = await setup(now);
    head("v1", 1, 19);
    head("v2", 1, 21);
    head("f1", 0, 24); // en arrêt : ne compte pas
    temp("s1", 19.4, now.t - 40 * MIN);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis" });
    await flush();
    expect(svc.view("salon")).toMatchObject({ manualSetpoint: 20, target: { source: "manual", setpoint: 20 } });
    const events = store.setting<Array<{ title: string; why: string }>>("heating.events", []);
    expect(events[0]!.title).toBe("Salon : consigne de la pièce fixée à 20 °C");
    // La sonde pilote : 19,4 °C ≤ 19,5 → ouvert ; la Fibaro reçoit la consigne de la pièce.
    expect(received(sent)).toEqual({ v1: 24, v2: 24, f1: 20 });
    expect(originWhy(sent.find((s) => s.plan.some((p) => p.device.id === "v1"))!.origin)).toBe(
      "Consigne de la pièce : 20 °C (manuel) — Régulation par sonde : pièce 19,4 °C, sous 19,5 °C → radiateur ouvert",
    );
    // Une consigne déjà là n'est pas écrasée en réactivant.
    svc.setManualSetpoint("salon", 21.5);
    svc.setSensor("salon", { referenceSensor: REF, regulation: "none" });
    svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis" });
    expect(svc.view("salon").manualSetpoint).toBe(21.5);
    expect(store.setting<unknown[]>("heating.events", [])).toHaveLength(1);
  });

  it("médiane au pas de 0,5 ; toutes les têtes en arrêt ou hors-gel : Confort ; pièce avec programme : rien", async () => {
    const now = { t: parisToUtc(2026, 10, 31, 18, 0) };
    const a = await setup(now);
    a.head("v1", 1, 19);
    a.head("v2", 1, 20);
    a.head("f1", 1, 22);
    expect(a.svc.initialManualSetpoint("salon")).toBe(20);
    a.head("f1", 1, 10); // hors-gel : ne compte pas → médiane de 19 et 20
    expect(a.svc.initialManualSetpoint("salon")).toBe(19.5);

    const b = await setup(now);
    b.svc.setTemps({ comfort: 21, eco: 17, night: 16, frost: 8 });
    b.head("v1", 0, 20);
    b.head("v2", 1, 8);
    b.head("f1", 0, 10);
    b.temp("s1", 19);
    b.svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis" });
    expect(b.svc.view("salon").manualSetpoint).toBe(21);

    const c = await setup(now);
    c.svc.assign("salon", c.svc.createProgram({ name: "Test", days: every([{ at: "07:00", preset: "comfort" }]) }).id);
    c.temp("s1", 19);
    c.svc.setSensor("salon", { referenceSensor: REF, regulation: "hysteresis" });
    expect(c.svc.view("salon").manualSetpoint).toBeNull();
  });

  it("priorité : dérogation > mode de la maison > programme > consigne de la pièce", async () => {
    const now = { t: parisToUtc(2026, 10, 31, 18, 0) };
    const { svc } = await setup(now);
    svc.setManualSetpoint("salon", 20);
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "manual", setpoint: 20, frost: false });
    // Absent ne fait que baisser : min(Éco, consigne).
    svc.setMode({ mode: "away" });
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "mode", preset: "eco", setpoint: 17 });
    svc.setManualSetpoint("salon", 16);
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "manual", setpoint: 16 });
    svc.setMode({ mode: "frost" });
    expect(svc.targetForRoom("salon")).toMatchObject({ frost: true });
    // Une pièce qui ne suit pas les modes garde sa consigne.
    svc.setFollowHouseMode("salon", false);
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "manual", setpoint: 16 });
    svc.setFollowHouseMode("salon", true);
    svc.setMode({ mode: "home" });
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "manual", setpoint: 16 });
    svc.setOverride("salon", { setpoint: 22, until: 60 });
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "override", setpoint: 22 });
    now.t += 61 * MIN;
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "manual", setpoint: 16 });
    svc.assign("salon", svc.createProgram({ name: "Test", days: every([{ at: "07:00", preset: "comfort" }]) }).id);
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "program", setpoint: 20 });
  });

  it("à l'arrivée prévue, une pièce avec consigne la reprend telle quelle (pas Confort)", async () => {
    const now = { t: parisToUtc(2026, 10, 31, 18, 0) };
    const { svc } = await setup(now);
    svc.setManualSetpoint("salon", 18.5);
    svc.setMode({ mode: "away", arrival: now.t + 2 * 3600e3, preheatMinutes: 60 });
    now.t += 90 * MIN;
    expect(svc.effectiveMode().arrivalComfort).toBe(true);
    expect(svc.targetForRoom("salon")).toMatchObject({ source: "manual", setpoint: 18.5 });
  });

  it("sans régulation : la consigne s'applique comme une cible normale, sans réveiller une tête déjà réglée", async () => {
    const now = { t: parisToUtc(2026, 10, 31, 18, 0) };
    const { svc, sent, head } = await setup(now);
    head("v1", 1, 20); // déjà à 20 °C en chauffe
    head("v2", 1, 19);
    head("f1", 0, 20); // en arrêt
    svc.setManualSetpoint("salon", 20);
    await flush();
    expect(received(sent)).toEqual({ v2: 20, f1: 20 });
    expect(originWhy(sent[0]!.origin)).toBe("Consigne de la pièce : 20 °C (manuel)");
    sent.length = 0;
    await svc.tick();
    expect(sent).toHaveLength(0);
    svc.setManualSetpoint("salon", 21);
    await flush();
    expect(received(sent)).toEqual({ v1: 21, v2: 21, f1: 21 });
  });

  it("− / + : arrondi au pas de 0,5, bornes de toutes les têtes (Spirit 8–28, Fibaro 10–30 → 10–28), remplace la dérogation", async () => {
    const now = { t: parisToUtc(2026, 10, 31, 18, 0) };
    const { svc } = await setup(now);
    expect(svc.setpointBounds("salon")).toEqual({ min: 10, max: 28, step: 0.5 });
    expect(svc.setManualSetpoint("salon", 20.3).manualSetpoint).toBe(20.5);
    expect(() => svc.setManualSetpoint("salon", 9.5)).toThrow(/entre 10 et 28/);
    expect(() => svc.setManualSetpoint("salon", 28.5)).toThrow(/entre 10 et 28/);
    svc.setOverride("salon", { setpoint: 23, until: 120 });
    const v = svc.setManualSetpoint("salon", 19);
    expect(v.override).toBeNull();
    expect(v.target).toMatchObject({ source: "manual", setpoint: 19 });
    expect(svc.setManualSetpoint("salon", null)).toMatchObject({ manualSetpoint: null, target: null });
  });

  it("phrase du fil d'activité, et droits : famille et admin, pas les invités", () => {
    expect(originWhy("consigne de la pièce · 20.5")).toBe("Consigne de la pièce : 20,5 °C (manuel)");
    const who = (scope: Principal["scope"]): Principal => ({ id: "u", name: "u", email: null, role: scope === "guest" ? "guest" : scope === "admin" ? "admin" : "member", scope, rooms: ["salon"], bounds: { min: 16, max: 22 }, validFrom: null, validTo: null, session: null }) as unknown as Principal;
    const url = "/api/heating/rooms/:room";
    expect(authorize(who("admin"), "PUT", url, { room: "salon" }).ok).toBe(true);
    expect(authorize(who("member"), "PUT", url, { room: "salon" }).ok).toBe(true);
    expect(authorize(who("guest"), "PUT", url, { room: "salon" }).ok).toBe(false);
  });
});
