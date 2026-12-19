import { describe, expect, it } from "vitest";
import type { PlanItem } from "../src/automation/scenes.js";
import type { Device } from "../src/devices.js";
import { CONFIRM_MS, HOLD_MS, RELEASE_MS, RELIEF_IDLE, RETRY_MS, ReliefGuard, SILENT_MS, headOpening, pickRelief, reliefStep, type ReliefHead, type ReliefState } from "../src/heating/relief.js";
import { HeatingService, parisToUtc } from "../src/heating/schedule.js";
import { LinkWatch } from "../src/health/watch.js";
import { Store } from "../src/store/db.js";

const MIN = 60e3;
const T0 = parisToUtc(2026, 12, 2, 22, 0);

const head = (id: string, over: Partial<ReliefHead> = {}): ReliefHead => ({ id, name: id, candidate: true, opening: "closed", responsive: true, battery: 80, setpoint: 8, frost: true, max: 28, ...over });

/** Enchaîne des passages d'une minute et renvoie les ordres donnés. */
function run(heads: () => ReliefHead[], opts: { configured?: string | null; boilerOn?: () => boolean | null; minutes: number; state?: ReliefState; from?: number }) {
  let state = opts.state ?? RELIEF_IDLE;
  const actions: Array<{ at: number } & ReturnType<typeof reliefStep>["actions"][number]> = [];
  const from = opts.from ?? T0;
  for (let m = 0; m <= opts.minutes; m++) {
    const now = from + m * MIN;
    const r = reliefStep({ now, configured: opts.configured === undefined ? "douche" : opts.configured, boilerOn: opts.boilerOn ? opts.boilerOn() : true, heads: heads(), state });
    state = r.state;
    for (const a of r.actions) actions.push({ at: m, ...a });
  }
  return { state, actions };
}

describe("ouverture d'une tête d'après ses lectures", () => {
  const r = (key: string, value: unknown, time = T0) => ({ key, value, time });
  it("croit la vanne quand la tête la dit", () => {
    expect(headOpening([r("valvePosition", 0), r("setpoint", 20), r("temperature", 17)], T0).opening).toBe("closed");
    expect(headOpening([r("valvePosition", 35)], T0).opening).toBe("open");
  });
  it("sinon compare la consigne à la température", () => {
    expect(headOpening([r("setpoint", 20), r("temperature", 17), r("mode", 1)], T0).opening).toBe("open");
    expect(headOpening([r("setpoint", 8), r("temperature", 15), r("mode", 1)], T0).opening).toBe("closed");
    expect(headOpening([r("setpoint", 20), r("temperature", 17), r("mode", 0)], T0).opening).toBe("closed");
    expect(headOpening([r("setpoint", 20)], T0).opening).toBe("unknown");
  });
  it("ne sait plus rien d'une tête muette", () => {
    expect(headOpening([r("valvePosition", 0, T0 - SILENT_MS - MIN)], T0)).toEqual({ opening: "unknown", responsive: false });
    expect(headOpening([], T0).responsive).toBe(false);
  });
});

describe("règle de décharge", () => {
  it("ne fait rien sans tête désignée ni quand la chaudière est coupée", () => {
    const heads = () => [head("douche"), head("salon")];
    expect(run(heads, { configured: null, minutes: 30 }).actions).toEqual([]);
    expect(run(heads, { boilerOn: () => false, minutes: 30 }).actions).toEqual([]);
    expect(run(heads, { boilerOn: () => null, minutes: 30 }).actions).toEqual([]);
  });

  it("ne fait rien tant qu'une vanne est ouverte", () => {
    const r = run(() => [head("douche"), head("salon", { opening: "open" })], { minutes: 60 });
    expect(r.actions).toEqual([]);
    expect(r.state.phase).toBe("idle");
  });

  it("ouvre la tête désignée quand tout est fermé depuis deux minutes, puis la rend quand une autre s'ouvre pour de bon", () => {
    let douche = head("douche");
    let salon = head("salon");
    let state = RELIEF_IDLE;
    const step = (m: number) => {
      const r = reliefStep({ now: T0 + m * MIN, configured: "douche", boilerOn: true, heads: [douche, salon], state });
      state = r.state;
      return r.actions;
    };
    expect(step(0)).toEqual([]);
    expect(step(1)).toEqual([]);
    expect(step(2)).toEqual([{ type: "open", deviceId: "douche", setpoint: 28 }]);
    expect(state).toMatchObject({ phase: "opening", deviceId: "douche", prev: { setpoint: 8, frost: true } });
    // La tête confirme : consigne haute relue, puis vanne ouverte.
    douche = head("douche", { setpoint: 28, frost: false });
    expect(step(3)).toEqual([]);
    expect(state.phase).toBe("open");
    douche = head("douche", { setpoint: 28, frost: false, opening: "open" });
    expect(step(60)).toEqual([]);
    // Le salon s'entrouvre trois minutes : pas assez pour refermer la décharge.
    salon = head("salon", { opening: "open" });
    expect(step(61)).toEqual([]);
    salon = head("salon");
    expect(step(64)).toEqual([]);
    expect(state.openSince).toBeNull();
    // Il s'ouvre pour de bon : la décharge est rendue au bout de cinq minutes.
    salon = head("salon", { opening: "open" });
    expect(step(70)).toEqual([]);
    expect(step(70 + RELEASE_MS / MIN - 1)).toEqual([]);
    expect(step(70 + RELEASE_MS / MIN)).toEqual([{ type: "restore", deviceId: "douche", prev: { setpoint: 8, frost: true } }]);
    expect(state).toMatchObject({ phase: "idle", deviceId: null });
  });

  it("rend la tête dès que la chaudière est coupée", () => {
    let on = true;
    const r1 = run(() => [head("douche"), head("salon")], { minutes: 2 });
    const r2 = run(() => [head("douche", { setpoint: 28 }), head("salon")], { state: r1.state, boilerOn: () => on, minutes: 3, from: T0 + 3 * MIN });
    expect(r2.state.phase).toBe("open");
    on = false;
    const r3 = run(() => [head("douche", { setpoint: 28 }), head("salon")], { state: r2.state, boilerOn: () => on, minutes: 0, from: T0 + 10 * MIN });
    expect(r3.actions).toEqual([{ at: 0, type: "restore", deviceId: "douche", prev: { setpoint: 8, frost: true } }]);
    expect(r3.state.phase).toBe("idle");
  });

  it("redonne l'ordre si la tête ouverte se referme", () => {
    const r1 = run(() => [head("douche"), head("salon")], { minutes: 2 });
    const r2 = run(() => [head("douche", { setpoint: 28 }), head("salon")], { state: r1.state, minutes: 0, from: T0 + 3 * MIN });
    expect(r2.state.phase).toBe("open");
    const r3 = run(() => [head("douche", { setpoint: 19 }), head("salon")], { state: r2.state, minutes: 0, from: T0 + 40 * MIN });
    expect(r3.actions).toEqual([{ at: 0, type: "open", deviceId: "douche", setpoint: 28 }]);
    expect(r3.state.phase).toBe("opening");
  });

  it("pile de la tête désignée à 10 % : elle reste en hors-gel et une autre prend le relais", () => {
    const heads = () => [head("douche", { battery: 10 }), head("salon", { battery: 40 }), head("cuisine", { battery: 75 })];
    const r = run(heads, { minutes: 3 });
    expect(r.actions.map((a) => a.type)).toEqual(["park", "notify", "open"]);
    expect(r.actions[0]).toMatchObject({ at: 0, deviceId: "douche" });
    expect(r.actions[1]).toMatchObject({ level: "warning", title: "Pile presque vide : douche (10 %)" });
    expect(r.actions[2]).toMatchObject({ at: 2, deviceId: "cuisine", setpoint: 28 });
    expect(r.state.parked).toBe("douche");
    // Pile remplacée : la tête reprend son réglage, sans nouvelle alerte.
    const back = run(() => [head("douche", { battery: 100 }), head("salon", { opening: "open" }), head("cuisine")], { state: { ...RELIEF_IDLE, parked: "douche" }, minutes: 0 });
    expect(back.actions).toEqual([{ at: 0, type: "unpark", deviceId: "douche" }]);
    expect(back.state.parked).toBeNull();
  });

  it("une pile à 12 % qui remonte à 14 % ne fait pas reprendre son rôle à la tête", () => {
    const r = run(() => [head("douche", { battery: 14 }), head("salon", { opening: "open" })], { state: { ...RELIEF_IDLE, parked: "douche" }, minutes: 5 });
    expect(r.actions).toEqual([]);
    expect(r.state.parked).toBe("douche");
  });

  it("choisit la désignée d'abord, sinon la meilleure pile parmi celles qui répondent", () => {
    const heads = [head("douche"), head("salon", { battery: 95 }), head("muette", { battery: 100, responsive: false }), head("mural", { battery: 100, candidate: false })];
    expect(pickRelief(heads, "douche", RELIEF_IDLE)?.id).toBe("douche");
    expect(pickRelief(heads, "douche", { ...RELIEF_IDLE, tried: ["douche"] })?.id).toBe("salon");
    expect(pickRelief(heads, "douche", { ...RELIEF_IDLE, tried: ["douche", "salon"] })).toBeNull();
  });

  it("tête désignée muette à l'ordre : avertissement, essai de la suivante, puis coupure de la chaudière en dernier recours", () => {
    // Aucune tête ne confirme jamais (consigne et vanne inchangées).
    const heads = () => [head("douche"), head("salon", { battery: 60 })];
    const r = run(heads, { minutes: 2 + 2 * (CONFIRM_MS / MIN) });
    expect(r.actions.map((a) => `${a.at} ${a.type}${"deviceId" in a ? ` ${a.deviceId}` : ""}`)).toEqual([
      "2 open douche",
      "12 notify",
      "12 restore douche",
      "12 open salon",
      "22 restore salon",
      "22 cut",
      "22 notify",
    ]);
    expect(r.actions[1]).toMatchObject({ level: "warning", title: "douche ne répond pas" });
    expect(r.actions[6]).toMatchObject({ level: "alert", title: "Chaudière coupée par sécurité" });
    expect(r.state).toMatchObject({ phase: "blocked", deviceId: null });
    // Chaudière toujours allumée (la coupure n'a pas pris) : pas de rafale, un nouvel essai au bout de 30 min.
    const later = run(heads, { state: r.state, minutes: RETRY_MS / MIN, from: T0 + 23 * MIN });
    expect(later.actions.filter((a) => a.type === "cut")).toHaveLength(0);
    expect(later.actions.map((a) => a.type)).toEqual(["open"]);
  });

  it("ne coupe pas la chaudière s'il reste une tête dont on ne sait rien", () => {
    const heads = () => [head("douche"), head("etage", { opening: "unknown", responsive: false })];
    const r = run(heads, { minutes: 40 });
    expect(r.actions.filter((a) => a.type === "cut")).toEqual([]);
    expect(r.actions.at(-1)).toMatchObject({ type: "notify", level: "warning", title: "Passage d'eau non vérifié" });
    expect(r.state.phase).toBe("blocked");
  });

  it("une vanne inconnue ne compte pas comme ouverte : la décharge s'ouvre quand même", () => {
    const r = run(() => [head("douche"), head("etage", { opening: "unknown", responsive: false })], { minutes: 2 });
    expect(r.actions).toEqual([{ at: 2, type: "open", deviceId: "douche", setpoint: 28 }]);
  });
});

/* ---------- Service ---------- */

const dev = (id: string, room: string, kind: Device["kind"] = "trv"): Device => ({ id, name: id, kind, room, integration: "zwave", externalId: null, nodeId: null, model: "Spirit" }) as unknown as Device;

function service(opts: { planFor?: (id: string) => PlanItem | null; refuse?: string[] } = {}) {
  const store = new Store(":memory:");
  const clock = { t: T0 };
  const devices = [dev("douche", "sdd"), dev("salon", "salon"), dev("cuisine", "cuisine"), dev("plug", "technique", "boiler-plug")];
  const sent: Array<{ origin: string; plan: PlanItem[] }> = [];
  const notes: Array<{ title: string; level: string }> = [];
  const read = (id: string, values: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(values)) store.upsertReading(id, k, v, clock.t, "test");
  };
  const guard = new ReliefGuard({
    store,
    devices: () => devices,
    rooms: () => [{ id: "sdd", name: "Salle de douche", floor: null, sort: 0 }] as never,
    boilerPlug: () => devices.find((d) => d.kind === "boiler-plug"),
    apply: async (plan, origin) => {
      sent.push({ origin, plan });
      const refused = plan.filter((p) => opts.refuse?.includes(p.device.id));
      return { applied: plan.filter((p) => !refused.includes(p)), skipped: refused.map(() => ({ reason: "ne répond pas" })), failed: [] };
    },
    planFor: opts.planFor ?? (() => null),
    enabled: () => true,
    now: () => clock.t,
    notify: (n) => void notes.push({ title: n.title, level: n.level }),
  });
  for (const id of ["douche", "salon", "cuisine"]) read(id, { valvePosition: 0, setpoint: 8, temperature: 15, mode: 1, battery: 80 });
  read("plug", { on: true });
  const minutes = async (n: number, each?: () => void) => {
    for (let i = 0; i < n; i++) {
      clock.t += MIN;
      // Les têtes donnent des nouvelles régulièrement.
      for (const id of ["douche", "salon", "cuisine"]) read(id, { temperature: 15 });
      each?.();
      await guard.tick();
    }
  };
  return { guard, store, sent, notes, read, minutes, clock };
}

describe("service de décharge", () => {
  it("reste inactif tant qu'aucune tête n'est désignée", async () => {
    const s = service();
    await s.guard.tick();
    await s.minutes(10);
    expect(s.sent).toEqual([]);
    expect(s.guard.view()).toMatchObject({ deviceId: null, phase: "idle", text: "Aucun radiateur désigné." });
    expect(s.guard.view().candidates.map((c) => c.id)).toEqual(["douche", "salon", "cuisine"]);
    expect(s.guard.view().candidates[0]).toMatchObject({ room: "Salle de douche", battery: 80 });
  });

  it("refuse de désigner autre chose qu'une tête", () => {
    const s = service();
    expect(() => s.guard.setConfigured({ deviceId: "plug" })).toThrow(/n'existe pas/);
    expect(() => s.guard.setConfigured({ deviceId: "inconnue" })).toThrow(/n'existe pas/);
  });

  it("ouvre la tête, la tient hors du planning, puis lui rend le réglage du planning", async () => {
    const s = service({ planFor: (id) => ({ device: dev(id, "sdd"), mode: "heat", setpoint: 17 }) });
    s.guard.setConfigured({ deviceId: "douche" });
    await s.minutes(3);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.origin).toContain("radiateur de décharge");
    expect(s.sent[0]!.plan).toMatchObject([{ device: { id: "douche" }, mode: "heat", setpoint: 28 }]);
    expect(s.guard.held()).toEqual(["douche"]);
    expect(s.guard.forced()).toBe("douche");
    s.read("douche", { setpoint: 28, valvePosition: 100 });
    await s.minutes(1);
    expect(s.guard.view()).toMatchObject({ phase: "open", active: "douche" });
    expect(s.guard.view().text).toMatch(/^douche ouvert depuis \d\d:\d\d : toutes les autres vannes sont fermées\.$/);
    // Le salon chauffe : au bout de cinq minutes, la douche revient à 17 °C.
    s.read("salon", { valvePosition: 60 });
    await s.minutes(RELEASE_MS / MIN + 1);
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1]!.plan).toMatchObject([{ device: { id: "douche" }, mode: "heat", setpoint: 17 }]);
    expect(s.guard.held()).toEqual([]);
    expect(s.guard.view().text).toBe("En veille : une vanne est ouverte.");
  });

  it("sans planning pour la pièce, rend à la tête le réglage qu'elle avait", async () => {
    const s = service();
    s.read("douche", { setpoint: 21 });
    s.read("douche", { temperature: 22 });
    s.guard.setConfigured({ deviceId: "douche" });
    await s.minutes(3);
    s.read("douche", { setpoint: 28 });
    s.read("plug", { on: false });
    await s.minutes(1);
    expect(s.sent.at(-1)!.plan).toMatchObject([{ device: { id: "douche" }, mode: "heat", setpoint: 21 }]);
    expect(s.guard.view().text).toBe("Chaudière coupée : rien à surveiller.");
  });

  it("ordre refusé par la tête désignée : la suivante est essayée dès la minute d'après", async () => {
    const s = service({ refuse: ["douche"] });
    s.read("cuisine", { battery: 95 });
    s.guard.setConfigured({ deviceId: "douche" });
    await s.minutes(4);
    expect(s.sent.map((x) => x.plan[0]!.device.id)).toEqual(["douche", "cuisine"]);
    expect(s.guard.forced()).toBe("cuisine");
  });

  it("aucune tête ne confirme : la prise de la chaudière est coupée, avec une alerte", async () => {
    const s = service();
    s.guard.setConfigured({ deviceId: "douche" });
    await s.minutes(3 + 3 * (CONFIRM_MS / MIN) + 1);
    const cut = s.sent.find((x) => x.plan[0]!.power === false);
    expect(cut?.plan).toMatchObject([{ device: { id: "plug" }, power: false }]);
    expect(s.notes.at(-1)).toEqual({ title: "Chaudière coupée par sécurité", level: "alert" });
  });

  it("pile de la tête désignée presque vide : hors-gel, alerte, et elle reste hors du planning", async () => {
    const s = service();
    s.read("douche", { battery: 9 });
    s.guard.setConfigured({ deviceId: "douche" });
    await s.minutes(1);
    expect(s.sent[0]!.plan).toMatchObject([{ device: { id: "douche" }, frost: true }]);
    expect(s.notes[0]).toEqual({ title: "Pile presque vide : douche (9 %)", level: "warning" });
    expect(s.guard.held()).toContain("douche");
    expect(s.guard.view().text).toContain("douche reste en hors-gel (pile à 9 %).");
  });
});

describe("le planning laisse tranquilles les têtes tenues par la décharge", () => {
  it("n'envoie rien à la tête forcée, et sait quel réglage lui rendre", async () => {
    const store = new Store(":memory:");
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const sent: PlanItem[][] = [];
    const devices = [dev("v1", "salon"), dev("v2", "salon")];
    let held: string[] = ["v1"];
    const svc = new HeatingService({
      store,
      devices: () => devices,
      rooms: () => [{ id: "salon", name: "Salon", floor: null, sort: 0 }] as never,
      apply: async (plan) => {
        sent.push(plan);
        return { applied: plan, skipped: [], failed: [] };
      },
      enabled: () => true,
      now: () => now.t,
      held: () => held,
    });
    expect(svc.planFor("v1")).toBeNull();
    svc.setManualSetpoint("salon", 19);
    await new Promise((r) => setTimeout(r, 0));
    await svc.tick();
    expect(sent.flat().map((p) => p.device.id)).toEqual(["v2"]);
    expect(svc.planFor("v1")).toMatchObject({ device: { id: "v1" }, mode: "heat", setpoint: 19 });
    svc.setMode({ mode: "frost" });
    expect(svc.planFor("v1")).toMatchObject({ device: { id: "v1" }, frost: true });
    held = [];
  });
});

describe("alerte de pile des têtes", () => {
  function make(memory: string[] = []) {
    let t = T0;
    let battery: number | null = 80;
    const sent: Array<{ title: string; level: string; message: string }> = [];
    const saved: string[][] = [];
    const build = () =>
      new LinkWatch({
        now: () => t,
        startedAt: t,
        devices: () => [{ id: "trv-douche", name: "Radiateur douche", kind: "trv", integration: "zwave" } as never],
        lastSeen: () => t,
        rooms: () => [],
        notify: (n) => sent.push(n),
        battery: () => battery,
        memory: { get: () => saved.at(-1) ?? memory, set: (ids) => void saved.push(ids) },
      });
    return { build, sent, saved, advance: (ms: number) => (t += ms), set: (v: number | null) => (battery = v) };
  }

  it("prévient une fois sous 20 %, et dit quand la pile est remplacée", () => {
    const m = make();
    const w = m.build();
    w.tick();
    m.set(19);
    w.tick();
    expect(m.sent).toEqual([]);
    m.advance(31 * MIN);
    w.tick();
    w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ title: "Pile faible : Radiateur douche", level: "alert" });
    expect(m.sent[0]!.message).toContain("il reste 19 % de pile");
    // 22 % : la pile oscille, l'alerte reste en place sans être renvoyée.
    m.set(22);
    w.tick();
    expect(m.sent).toHaveLength(1);
    m.set(100);
    w.tick();
    expect(m.sent[1]).toMatchObject({ title: "Pile faible : Radiateur douche : réglé", level: "info" });
    // La page Santé a déjà sa ligne « Batterie faible » : pas de doublon ici.
    expect(w.items()).toEqual([]);
  });

  it("ne renvoie pas l'alerte après un redémarrage", () => {
    const m = make();
    m.set(12);
    const w = m.build();
    w.tick();
    m.advance(31 * MIN);
    w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.saved.at(-1)).toEqual(["battery:trv-douche"]);
    const again = m.build();
    again.tick();
    m.advance(60 * MIN);
    again.tick();
    expect(m.sent).toHaveLength(1);
  });
});
