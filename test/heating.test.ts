import { describe, expect, it } from "vitest";
import type { PlanItem } from "../src/automation/scenes.js";
import type { Device } from "../src/devices.js";
import { HeatingService, parisToUtc, programAt, type Program } from "../src/heating/schedule.js";
import { Store } from "../src/store/db.js";

const every = (slots: Program["days"][1]): Program["days"] => ({ 1: slots, 2: slots, 3: slots, 4: slots, 5: slots, 6: slots, 7: slots });
const prog: Program = {
  id: "p",
  name: "Test",
  days: { ...every([{ at: "07:00", preset: "comfort" }, { at: "22:00", preset: "night" }]), 6: [{ at: "09:00", preset: "comfort" }, { at: "23:00", preset: "night" }] },
};

describe("heure de Paris", () => {
  it("convertit une heure locale en hiver et en été", () => {
    expect(new Date(parisToUtc(2026, 10, 28, 7, 0)).toISOString()).toBe("2026-10-28T06:00:00.000Z");
    expect(new Date(parisToUtc(2026, 7, 1, 7, 0)).toISOString()).toBe("2026-07-01T05:00:00.000Z");
  });
});

describe("programme hebdomadaire", () => {
  it("préréglage en cours et prochain changement", () => {
    // Mercredi 28/10/2026 20:00 à Paris
    const t = parisToUtc(2026, 10, 28, 20, 0);
    const r = programAt(prog, t)!;
    expect(r.preset).toBe("comfort");
    expect(r.since).toBe(parisToUtc(2026, 10, 28, 7, 0));
    expect(r.next).toEqual({ at: parisToUtc(2026, 10, 28, 22, 0), preset: "night" });
  });

  it("avant le premier créneau du jour, on garde celui de la veille", () => {
    const t = parisToUtc(2026, 10, 29, 5, 0);
    const r = programAt(prog, t)!;
    expect(r.preset).toBe("night");
    expect(r.next!.at).toBe(parisToUtc(2026, 10, 29, 7, 0));
  });

  it("le samedi a son propre horaire", () => {
    const r = programAt(prog, parisToUtc(2026, 10, 31, 8, 0))!;
    expect(r.preset).toBe("night");
    expect(r.next!.at).toBe(parisToUtc(2026, 10, 31, 9, 0));
  });
});

const dev = (id: string, room: string, kind: Device["kind"] = "trv"): Device => ({ id, name: id, kind, room, integration: "zwave", externalId: null, nodeId: null, model: "Spirit" }) as unknown as Device;

function setup(now: { t: number }) {
  const store = new Store(":memory:");
  const sent: Array<{ origin: string; plan: PlanItem[] }> = [];
  const devices = [dev("v1", "salon"), dev("v2", "salon"), dev("v3", "cuisine"), dev("plug", "salon", "boiler-plug")];
  const svc = new HeatingService({
    store,
    devices: () => devices,
    rooms: () => [
      { id: "salon", name: "Salon", floor: null, sort: 0 },
      { id: "cuisine", name: "Cuisine", floor: null, sort: 1 },
    ],
    apply: async (plan, origin) => {
      sent.push({ origin, plan });
      return { applied: plan, skipped: [], failed: [] };
    },
    enabled: () => true,
    now: () => now.t,
  });
  svc.createProgram({ name: "Test", days: prog.days });
  return { svc, sent, store };
}

describe("service de planning", () => {
  it("n'envoie rien tant qu'aucune pièce n'a de programme", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent } = setup(now);
    await svc.tick();
    expect(sent).toHaveLength(0);
  });

  it("applique le programme aux vannes de la pièce, une seule fois par changement", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent } = setup(now);
    const id = svc.programs().find((p) => p.name === "Test")!.id;
    svc.assign("salon", id);
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.plan.map((p) => [p.device.id, p.setpoint])).toEqual([
      ["v1", 20],
      ["v2", 20],
    ]);
    now.t += 10 * 60e3;
    await svc.tick();
    expect(sent).toHaveLength(1);
    now.t = parisToUtc(2026, 10, 28, 22, 1);
    await svc.tick();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.plan[0]!.setpoint).toBe(16);
    expect(sent[1]!.origin).toContain("Nuit");
  });

  it("une dérogation passe devant jusqu'au prochain créneau, puis le programme reprend", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent } = setup(now);
    svc.assign("salon", svc.programs().find((p) => p.name === "Test")!.id);
    await svc.tick();
    const v = svc.setOverride("salon", { setpoint: 22, until: "next" });
    expect(v.target!.source).toBe("override");
    expect(v.override!.until).toBe(parisToUtc(2026, 10, 28, 22, 0));
    await svc.tick();
    expect(sent.at(-1)!.plan[0]!.setpoint).toBe(22);
    now.t = parisToUtc(2026, 10, 28, 22, 0) + 1000;
    await svc.tick();
    expect(sent.at(-1)!.plan[0]!.setpoint).toBe(16);
    expect(svc.view("salon").override).toBeNull();
  });

  it("hors-gel envoyé comme hors-gel (le modèle choisit 8 °C ou son mode arrêt)", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent } = setup(now);
    svc.assign("cuisine", "maison-vide");
    await svc.tick();
    expect(sent[0]!.plan).toEqual([{ device: expect.objectContaining({ id: "v3" }), frost: true }]);
  });

  it("refuse de supprimer un programme utilisé", () => {
    const now = { t: Date.now() };
    const { svc } = setup(now);
    svc.assign("salon", "chambre");
    expect(() => svc.removeProgram("chambre")).toThrow(/Salon/);
  });

  it("réessaie 10 min après un échec", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const store = new Store(":memory:");
    let calls = 0;
    const svc = new HeatingService({
      store,
      devices: () => [dev("v1", "salon")],
      rooms: () => [{ id: "salon", name: "Salon", floor: null, sort: 0 }],
      apply: async () => {
        calls++;
        return { applied: [], skipped: [], failed: [{ name: "v1", error: "ne répond pas" }] };
      },
      enabled: () => true,
      now: () => now.t,
    });
    svc.assign("salon", "chambre");
    await svc.tick();
    now.t += 5 * 60e3;
    await svc.tick();
    expect(calls).toBe(1);
    now.t += 6 * 60e3;
    await svc.tick();
    expect(calls).toBe(2);
    expect(svc.view("salon").lastError).toContain("ne répond pas");
  });
});

describe("modes de la maison", () => {
  it("Hors-gel s'applique à toutes les pièces chauffées, même sans programme", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent } = setup(now);
    svc.setMode({ mode: "frost" });
    await svc.tick();
    expect(sent).toHaveLength(2);
    expect(sent.every((s) => s.plan.every((p) => p.frost))).toBe(true);
    expect(sent[0]!.origin).toContain("Hors-gel");
  });

  it("arrivée prévue : hors-gel jusqu'au préchauffage, puis programme et confort pour les pièces manuelles qui chauffaient", async () => {
    const now = { t: parisToUtc(2026, 10, 30, 10, 0) };
    const { svc, sent, store } = setup(now);
    // La cuisine (sans programme) chauffait au départ : l'arrivée la remet en Confort.
    store.upsertReading("v3", "mode", 1, now.t - 60e3, "test");
    store.upsertReading("v3", "setpoint", 19, now.t - 60e3, "test");
    svc.assign("salon", svc.programs().find((p) => p.name === "Test")!.id);
    const arrival = parisToUtc(2026, 10, 30, 18, 0);
    await svc.tick();
    svc.setMode({ mode: "frost", arrival, preheatMinutes: 240 });
    await new Promise((r) => setTimeout(r, 0));
    await svc.tick();
    sent.splice(0, sent.length - 2);
    expect(sent.map((s) => s.plan[0]!.frost)).toEqual([true, true]);
    expect(svc.view("salon").target!.next!.at).toBe(parisToUtc(2026, 10, 30, 14, 0));
    now.t = parisToUtc(2026, 10, 30, 14, 1);
    await svc.tick();
    expect(svc.mode().mode).toBe("home");
    const last = sent.slice(2);
    expect(last).toHaveLength(2);
    const byRoom = Object.fromEntries(last.map((s) => [s.plan[0]!.device.room, s]));
    expect(byRoom.salon!.plan[0]!.setpoint).toBe(20); // programme : Confort depuis 7 h
    expect(byRoom.cuisine!.origin).toContain("arrivée");
    expect(byRoom.cuisine!.plan[0]!.setpoint).toBe(20);
  });

  it("refuse une arrivée déjà passée", () => {
    const now = { t: Date.now() };
    const { svc } = setup(now);
    expect(() => svc.setMode({ mode: "frost", arrival: now.t - 1000 })).toThrow(/passée/);
  });
});

describe("arrivée prévue : ce que l'écran en sait", () => {
  it("garde l'heure d'arrivée pendant le préchauffage, puis l'oublie", async () => {
    const now = { t: parisToUtc(2026, 10, 30, 10, 0) };
    const { svc } = setup(now);
    const arrival = parisToUtc(2026, 10, 30, 18, 0);
    svc.setMode({ mode: "frost", arrival, preheatMinutes: 240 });
    let m = svc.overview().mode;
    expect(m.arrival).toBe(arrival);
    expect(m.preheatAt).toBe(parisToUtc(2026, 10, 30, 14, 0));
    expect(m.arrivingAt).toBeNull();
    now.t = parisToUtc(2026, 10, 30, 15, 0); // préchauffage en cours
    m = svc.overview().mode;
    expect(m.mode).toBe("home");
    expect(m.arrival).toBeNull();
    expect(m.arrivingAt).toBe(arrival);
    now.t = parisToUtc(2026, 10, 30, 18, 1); // arrivé
    expect(svc.overview().mode.arrivingAt).toBeNull();
  });

  it("annuler l'arrivée laisse la maison dans son mode d'attente", () => {
    const now = { t: parisToUtc(2026, 10, 30, 10, 0) };
    const { svc } = setup(now);
    svc.setMode({ mode: "frost", arrival: parisToUtc(2026, 10, 30, 18, 0), preheatMinutes: 600 });
    svc.setMode({ mode: "frost", arrival: null, preheatMinutes: 600 });
    const m = svc.overview().mode;
    expect(m.mode).toBe("frost");
    expect(m.arrival).toBeNull();
    expect(m.preheatAt).toBeNull();
    expect(m.preheatMinutes).toBe(600);
  });
});
