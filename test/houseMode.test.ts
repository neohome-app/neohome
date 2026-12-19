import { describe, expect, it } from "vitest";
import type { Notification } from "../src/automation/engine.js";
import { applyScene, planScene, SceneRepo, type PlanItem } from "../src/automation/scenes.js";
import type { CommandService } from "../src/commands/service.js";
import type { Device } from "../src/devices.js";
import { followsHouseMode, HeatingService, parisToUtc, type Program } from "../src/heating/schedule.js";
import { burnerMinutes, frostLikeThroughout, STUCK, stuckValveCheck, stuckValveMessage, valveState } from "../src/heating/valveWatch.js";
import { authorize } from "../src/http/policy.js";
import { Store } from "../src/store/db.js";

const every = (slots: Program["days"][1]): Program["days"] => ({ 1: slots, 2: slots, 3: slots, 4: slots, 5: slots, 6: slots, 7: slots });
// Confort 7 h – 22 h, Nuit ensuite.
const DAYS = every([{ at: "07:00", preset: "comfort" }, { at: "22:00", preset: "night" }]);

const SPIRIT = "Eurotronic Spirit";
const FIBARO = "Fibaro Heat Controller";
const dev = (id: string, room: string, model = SPIRIT, kind: Device["kind"] = "trv"): Device =>
  ({ id, name: id, kind, room, integration: "zwave", externalId: null, nodeId: null, model }) as unknown as Device;

const ROOMS = [
  { id: "salon", name: "Salon", floor: "RDC", sort: 0 },
  { id: "cuisine", name: "Cuisine", floor: "RDC", sort: 1 },
  { id: "chambre-lea", name: "Chambre Léa", floor: "Étage", sort: 2 },
  { id: "bureau", name: "Bureau", floor: "Étage", sort: 3 },
];

function setup(now: { t: number }, devices: Device[] = [dev("v1", "salon"), dev("v3", "cuisine"), dev("fe", "chambre-lea", FIBARO), dev("plug", "salon", SPIRIT, "boiler-plug")]) {
  const store = new Store(":memory:");
  const sent: Array<{ origin: string; plan: PlanItem[] }> = [];
  const notes: Notification[] = [];
  const svc = new HeatingService({
    store,
    devices: () => devices,
    rooms: () => ROOMS,
    apply: async (plan, origin) => {
      sent.push({ origin, plan });
      return { applied: plan, skipped: [], failed: [] };
    },
    enabled: () => true,
    now: () => now.t,
    notify: (n) => void notes.push(n),
  });
  const test = svc.createProgram({ name: "Test", days: DAYS });
  return { svc, sent, store, notes, programId: test.id };
}

/** État d'une tête : mode (0 = arrêt, 1 = chauffe) et consigne. */
const valve = (store: Store, id: string, mode: number, setpoint: number, t: number) => {
  store.upsertReading(id, "mode", mode, t, "test");
  store.upsertReading(id, "setpoint", setpoint, t, "test");
};
/** Ce qu'a reçu chaque tête (dernier ordre). */
const received = (sent: Array<{ plan: PlanItem[] }>) => {
  const out: Record<string, number | "frost"> = {};
  for (const s of sent) for (const p of s.plan) out[p.device.id] = p.frost ? "frost" : p.setpoint!;
  return out;
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Absent ne fait que baisser", () => {
  it("pièce en hors-gel, pièce en Nuit à 16 °C, pièce sans programme à l'arrêt : rien ne monte", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 23, 0) }; // mercredi 23 h : Nuit (16 °C) dans le programme
    const { svc, sent, store, programId } = setup(now);
    svc.assign("salon", programId);
    svc.assign("chambre-lea", "maison-vide"); // hors-gel permanent
    valve(store, "v3", 0, 21, now.t - 60e3); // cuisine sans programme, tête à l'arrêt
    await flush();
    await svc.tick();
    sent.length = 0;

    svc.setMode({ mode: "away" });
    await flush();
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 16, fe: "frost" });
    expect(svc.view("salon").target).toMatchObject({ source: "program", preset: "night", setpoint: 16 });
    expect(svc.view("salon").target!.next).toMatchObject({ preset: "eco", setpoint: 17 }); // plafonné à Éco
    expect(svc.view("chambre-lea").target!.frost).toBe(true);
    expect(svc.view("cuisine").target).toBeNull();

    // Le lendemain à 7 h, le programme repasserait en Confort : Absent le garde en Éco.
    now.t = parisToUtc(2026, 10, 29, 7, 1);
    await svc.tick();
    expect(received(sent)).toEqual({ v1: 17, fe: "frost" });
    expect(sent.flatMap((s) => s.plan).every((p) => p.frost || p.setpoint! <= 17)).toBe(true);
  });

  it("pièce sans programme : seules les têtes réglées plus haut qu'Éco passent en Éco", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 15, 0) };
    const { svc, sent, store } = setup(now, [dev("v3", "cuisine"), dev("v4", "cuisine")]);
    valve(store, "v3", 1, 21, now.t - 60e3);
    valve(store, "v4", 0, 21, now.t - 60e3); // en hors-gel : ne doit pas être réveillée
    svc.setMode({ mode: "away" });
    await flush();
    await svc.tick();
    expect(sent.flatMap((s) => s.plan).map((p) => [p.device.id, p.setpoint])).toEqual([["v3", 17]]);
    expect(sent[0]!.origin).toContain("Absent");
    // La tête a pris 17 °C : plus rien à baisser, plus rien n'est envoyé.
    valve(store, "v3", 1, 17, now.t + 60e3);
    now.t += 5 * 60e3;
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(svc.view("cuisine").target).toBeNull();
  });

  it("Hors-gel : inchangé, hors-gel partout où l'on suit les modes", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 15, 0) };
    const { svc, sent } = setup(now);
    svc.setMode({ mode: "frost" });
    await flush();
    await svc.tick();
    expect(received(sent)).toEqual({ v1: "frost", v3: "frost", fe: "frost" });
  });
});

describe("« Suit les modes de la maison »", () => {
  it("une pièce qui ne suit pas les modes n'est touchée ni par Hors-gel, ni par Absent, ni par l'arrivée", async () => {
    const now = { t: parisToUtc(2026, 10, 30, 10, 0) };
    const { svc, sent, store } = setup(now);
    valve(store, "fe", 1, 20, now.t - 60e3); // elle chauffe : les modes auraient de quoi la changer
    expect(svc.setFollowHouseMode("chambre-lea", false).followHouseMode).toBe(false);
    expect(svc.view("chambre-lea").followHouseMode).toBe(false);
    expect(svc.view("salon").followHouseMode).toBe(true);
    await flush();

    svc.setMode({ mode: "frost" });
    await flush();
    await svc.tick();
    svc.setMode({ mode: "away" });
    await flush();
    await svc.tick();
    svc.setMode({ mode: "frost", arrival: parisToUtc(2026, 10, 30, 18, 0), preheatMinutes: 240 });
    await flush();
    await svc.tick();
    now.t = parisToUtc(2026, 10, 30, 14, 1);
    await svc.tick();
    expect(svc.mode().mode).toBe("home");
    expect(sent.flatMap((s) => s.plan).some((p) => p.device.id === "fe")).toBe(false);
    expect(svc.view("chambre-lea").target).toBeNull();
  });

  it("avec un programme, une pièce qui ne suit pas les modes garde son programme en Hors-gel", async () => {
    const now = { t: parisToUtc(2026, 10, 28, 20, 0) };
    const { svc, sent, programId } = setup(now);
    svc.assign("salon", programId);
    svc.setFollowHouseMode("salon", false);
    await flush();
    await svc.tick();
    sent.length = 0;
    svc.setMode({ mode: "frost" });
    await flush();
    await svc.tick();
    expect(received(sent)).toEqual({ v3: "frost", fe: "frost" }); // le salon n'est pas réveillé
    expect(svc.view("salon").target).toMatchObject({ source: "program", setpoint: 20 });
  });

  it("arrivée prévue : une pièce sans programme qui ne chauffait pas au départ reste comme elle est", async () => {
    const now = { t: parisToUtc(2026, 10, 30, 10, 0) };
    const { svc, sent, store, programId } = setup(now);
    svc.assign("salon", programId);
    valve(store, "v3", 0, 21, now.t - 60e3); // cuisine à l'arrêt au départ
    valve(store, "fe", 1, 20, now.t - 60e3); // chambre qui chauffait au départ
    svc.setMode({ mode: "away", arrival: parisToUtc(2026, 10, 30, 18, 0), preheatMinutes: 240 });
    expect(svc.mode().heatedRooms).toEqual(["chambre-lea"]);
    await flush();
    await svc.tick();
    sent.length = 0;
    now.t = parisToUtc(2026, 10, 30, 14, 1);
    await svc.tick();
    expect(svc.mode().mode).toBe("home");
    const got = received(sent);
    expect(got.v1).toBe(20); // programme
    expect(got.fe).toBe(20); // Confort pour l'arrivée
    expect(got.v3).toBeUndefined(); // pas touchée
    expect(svc.view("cuisine").target).toBeNull();
  });

  it("route : la famille peut changer le réglage, pas un invité", () => {
    const g = { id: "g", name: "G", email: null, role: "guest" as const, scope: "guest" as const, rooms: ["salon"], bounds: { min: 17, max: 21 }, validFrom: null, validTo: null, session: null };
    expect(authorize(g, "PUT", "/api/heating/rooms/:room", { room: "salon" }).ok).toBe(false);
    expect(authorize({ ...g, role: "member", scope: "member" }, "PUT", "/api/heating/rooms/:room", { room: "salon" }).ok).toBe(true);
  });
});

describe("reprise : les pièces en hors-gel sans programme ne suivent plus les modes", () => {
  it("une seule fois, avec une trace dans le fil d'activité", () => {
    const now = { t: parisToUtc(2026, 10, 30, 10, 0) };
    const { svc, store } = setup(now, [dev("v1", "salon"), dev("v3", "cuisine"), dev("fe", "chambre-lea", FIBARO), dev("vb", "bureau")]);
    valve(store, "v1", 1, 20, now.t - 60e3);
    valve(store, "v3", 1, 10, now.t - 60e3); // consigne à 10 °C : hors-gel
    valve(store, "fe", 0, 21, now.t - 60e3); // Fibaro en mode arrêt (hors-gel)
    // Le bureau n'a encore rien dit : revu plus tard.
    expect(svc.migrateFollowHouseMode().sort()).toEqual(["Chambre Léa", "Cuisine"]);
    expect(followsHouseMode(store, "chambre-lea")).toBe(false);
    expect(followsHouseMode(store, "cuisine")).toBe(false);
    expect(followsHouseMode(store, "salon")).toBe(true);
    expect(store.setting<{ followHouseMode?: { doneAt: number | null } }>("heating.migrations", {}).followHouseMode?.doneAt).toBeNull();
    const events = store.setting<Array<{ title: string; why: string }>>("heating.events", []);
    expect(events.map((e) => e.title)).toContain("Chambre Léa : ne suit plus les modes de la maison");

    valve(store, "vb", 0, 8, now.t);
    expect(svc.migrateFollowHouseMode()).toEqual(["Bureau"]);
    expect(store.setting<{ followHouseMode?: { doneAt: number | null } }>("heating.migrations", {}).followHouseMode?.doneAt).toBe(now.t);

    // Fait : on ne revient plus dessus, même si l'utilisateur change d'avis ou qu'une tête passe en hors-gel.
    svc.setFollowHouseMode("chambre-lea", true);
    valve(store, "v1", 0, 20, now.t + 1000);
    expect(svc.migrateFollowHouseMode()).toEqual([]);
    expect(followsHouseMode(store, "chambre-lea")).toBe(true);
    expect(followsHouseMode(store, "salon")).toBe(true);
  });

  it("une pièce avec programme n'est pas concernée", () => {
    const now = { t: parisToUtc(2026, 10, 30, 10, 0) };
    const { svc, store } = setup(now, [dev("fe", "chambre-lea", FIBARO)]);
    svc.assign("chambre-lea", "maison-vide");
    valve(store, "fe", 0, 21, now.t - 60e3);
    expect(svc.migrateFollowHouseMode()).toEqual([]);
    expect(svc.view("chambre-lea").followHouseMode).toBe(true);
  });
});

describe("scènes « toute la maison »", () => {
  const devices = [dev("trv-salon", "salon"), dev("trv-lea", "chambre-lea", FIBARO), dev("lampe-lea", "chambre-lea", "", "light")];

  it("laissent de côté les radiateurs des pièces qui ne suivent pas les modes", () => {
    const store = new Store(":memory:");
    store.setSetting("heating.rooms", { "chambre-lea": { programId: null, override: null, applied: null, followHouseMode: false } });
    const follows = (room: string) => followsHouseMode(store, room);
    const plan = planScene([{ target: { type: "all" }, heat: { mode: "heat", setpoint: 19 } }, { target: { type: "all" }, power: false }], devices, ROOMS, follows);
    const by = Object.fromEntries(plan.map((p) => [p.device.id, p]));
    expect(by["trv-salon"]).toMatchObject({ setpoint: 19 });
    expect(by["trv-lea"]).toBeUndefined();
    expect(by["lampe-lea"]).toMatchObject({ power: false }); // seuls les radiateurs sont épargnés
    // Viser la pièce par son nom marche toujours.
    const named = planScene([{ target: { type: "room", id: "chambre-lea" }, heat: { preset: "frost" } }], devices, ROOMS, follows);
    expect(named.map((p) => p.device.id)).toEqual(["trv-lea"]);
  });

  it("la règle est dans l'exécution : les scènes déjà enregistrées en profitent", async () => {
    const store = new Store(":memory:");
    const repo = new SceneRepo(store);
    store.setSetting("heating.rooms", { "chambre-lea": { programId: null, override: null, applied: null, followHouseMode: false } });
    const got: string[] = [];
    const commands = {
      applyPlan: async (plan: PlanItem[]) => {
        got.push(...plan.map((p) => `${p.device.id}:${p.setpoint}`));
        return { applied: [], skipped: [], failed: [] };
      },
    } as unknown as CommandService;
    await applyScene(repo.get("confort")!, { devices, rooms: ROOMS, commands, followsHouseMode: (r) => followsHouseMode(store, r) });
    expect(got).toEqual(["trv-salon:19"]);
  });

  it("descriptions des scènes de départ : « pièces de vie », mises à jour si personne ne les a changées", () => {
    const store = new Store(":memory:");
    new SceneRepo(store);
    store.db.prepare("UPDATE scenes SET description = 'Toute la maison à 19 °C' WHERE id = 'confort'").run();
    store.db.prepare("UPDATE scenes SET description = 'Ma description' WHERE id = 'eco'").run();
    const repo = new SceneRepo(store);
    expect(repo.get("confort")!.description).toBe("Pièces de vie à 19 °C");
    expect(repo.get("eco")!.description).toBe("Ma description");
  });
});

describe("vanne qui ne ferme pas", () => {
  const night = parisToUtc(2026, 10, 30, 23, 0);
  const day = parisToUtc(2026, 10, 30, 14, 0);
  const H = 3600e3;
  const burnerOn = (t: number) => [[t - 3 * H, 0], [t - 100 * 60e3, 1], [t - 40 * 60e3, 0]] as Array<[number, number]>;
  const base = { temperature: 18.4, before: 16.6, requested: 10, frostThroughout: true, lastAlertAt: null };

  it("la nuit, brûleur en marche, pièce en hors-gel qui monte : alerte", () => {
    const a = stuckValveCheck({ ...base, now: night, burner: burnerOn(night) });
    expect(a).toMatchObject({ temperature: 18.4, requested: 10, burnerMinutes: 60 });
    expect(stuckValveMessage("Chambre Léa", a!)).toBe(
      "Chambre Léa : le radiateur semble chauffer alors qu'il est en hors-gel (18,4 °C pour 10 °C demandés). Tête mal recalée ou pointeau de vanne bloqué : démonte la tête et vérifie que le pointeau bouge.",
    );
  });

  it("en journée (soleil), sans lien avec le brûleur : rien", () => {
    expect(stuckValveCheck({ ...base, now: day, burner: [[day - 3 * H, 0]] })).toBeNull();
    expect(stuckValveCheck({ ...base, now: day, burner: null })).toBeNull();
    // Même brûleur en marche : la journée n'est pas surveillée (soleil possible).
    expect(stuckValveCheck({ ...base, now: day, burner: burnerOn(day) })).toBeNull();
    // Fenêtre qui déborde sur la journée (19 h 30 – 21 h 30) ou sur le matin (7 h – 9 h).
    const evening = parisToUtc(2026, 10, 30, 21, 30);
    expect(stuckValveCheck({ ...base, now: evening, burner: burnerOn(evening) })).toBeNull();
    const morning = parisToUtc(2026, 10, 31, 9, 0);
    expect(stuckValveCheck({ ...base, now: morning, burner: burnerOn(morning) })).toBeNull();
  });

  it("la nuit sans brûleur (poêle, pièce voisine) : rien ; sans suivi de chaudière, la nuit suffit", () => {
    expect(stuckValveCheck({ ...base, now: night, burner: [[night - 3 * H, 0]] })).toBeNull();
    expect(stuckValveCheck({ ...base, now: night, burner: null })).not.toBeNull();
  });

  it("seuils : 4 °C au-dessus de la consigne, +1,5 °C en 2 h, têtes en hors-gel tout du long", () => {
    const b = burnerOn(night);
    expect(stuckValveCheck({ ...base, now: night, burner: b, temperature: 13.9, before: 12 })).toBeNull();
    expect(stuckValveCheck({ ...base, now: night, burner: b, before: 17.5 })).toBeNull();
    expect(stuckValveCheck({ ...base, now: night, burner: b, frostThroughout: false })).toBeNull();
    expect(stuckValveCheck({ ...base, now: night, burner: b, before: null })).toBeNull();
  });

  it("une alerte par 24 h au plus", () => {
    const b = burnerOn(night);
    expect(stuckValveCheck({ ...base, now: night, burner: b, lastAlertAt: night - 23 * H })).toBeNull();
    expect(stuckValveCheck({ ...base, now: night, burner: b, lastAlertAt: night - 25 * H })).not.toBeNull();
  });

  it("outils : minutes de brûleur, hors-gel tout du long, état d'une tête", () => {
    expect(burnerMinutes([[0, 1], [30 * 60e3, 0], [60 * 60e3, 1]], 15 * 60e3, 90 * 60e3)).toBe(45);
    expect(frostLikeThroughout([[0, 0]], [[0, 21]], 1000, 5000)).toBe(true); // arrêt
    expect(frostLikeThroughout([[0, 1]], [[0, 10]], 1000, 5000)).toBe(true); // 10 °C
    expect(frostLikeThroughout([[0, 0], [3000, 1]], [[0, 21]], 1000, 5000)).toBe(false); // remise en chauffe
    expect(frostLikeThroughout([], [], 1000, 5000)).toBe(false); // inconnu
    expect(valveState([{ key: "mode", value: 0 }, { key: "setpoint", value: 21 }])).toEqual({ known: true, off: true, setpoint: 21 });
    expect(valveState([])).toEqual({ known: false, off: false, setpoint: null });
  });

  it("dans le planning : une notification pour la chambre, puis plus rien pendant 24 h", async () => {
    const now = { t: night };
    const { svc, store, notes } = setup(now, [dev("fe", "chambre-lea", FIBARO), dev("v1", "salon")]);
    valve(store, "fe", 0, 21, night - 5 * H);
    store.upsertReading("boiler", "burnerOn", false, night - 4 * H, "neohome");
    store.upsertReading("boiler", "burnerOn", true, night - 110 * 60e3, "neohome");
    store.upsertReading("boiler", "burnerOn", false, night - 50 * 60e3, "neohome");
    // Sonde de la Fibaro : 15,5 °C il y a 3 h, puis +0,25 °C tous les quarts d'heure.
    for (let i = 0; i <= 12; i++) store.upsertReading("fe", "temperature", 15.5 + i * 0.25, night - 3 * H + i * 15 * 60e3, "test");
    await svc.tick();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toBe("Chambre Léa : vanne qui ne ferme pas ?");
    expect(notes[0]!.message).toMatch(/^Chambre Léa : le radiateur semble chauffer alors qu'il est en hors-gel \(18,\d °C pour 10 °C demandés\)/);
    expect(notes[0]!.level).toBe("warning");
    now.t += H;
    store.upsertReading("fe", "temperature", 18.9, now.t - 60e3, "test");
    await svc.tick();
    expect(notes).toHaveLength(1);
    expect(STUCK.repeatMs).toBe(24 * H);
  });
});
