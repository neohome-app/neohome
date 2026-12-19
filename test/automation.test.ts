import { describe, expect, it } from "vitest";
import { AutomationEngine, COVER_CHECK_MS, COVER_GAP_MS, COVER_RETRY_GAP_MS, COVER_TRIES, COVER_WAITS, type Notification } from "../src/automation/engine.js";
import { planScene, SceneRepo } from "../src/automation/scenes.js";
import type { CommandService } from "../src/commands/service.js";
import type { Device } from "../src/devices.js";
import { Store } from "../src/store/db.js";

const dev = (id: string, room: string, kind: Device["kind"] = "trv", model = "Eurotronic Spirit"): Device =>
  ({ id, name: id, kind, room, integration: "zwave", externalId: "1", nodeId: 1, model, critical: false }) as Device;

const devices = [dev("trv-salon", "salon"), dev("trv-cuisine", "cuisine"), dev("trv-lucas", "chambre-lucas", "trv", "Fibaro Heat Controller"), dev("plug-chaudiere", "technique", "boiler-plug")];
const rooms = [
  { id: "salon", name: "Salon", floor: "RDC", sort: 0 },
  { id: "cuisine", name: "Cuisine", floor: "RDC", sort: 1 },
  { id: "chambre-lucas", name: "Chambre Lucas", floor: "Étage", sort: 2 },
  { id: "technique", name: "Technique", floor: null, sort: 3 },
];

describe("scènes", () => {
  it("les lignes suivantes précisent les précédentes (tout à 10 °C, l'étage en hors-gel)", () => {
    const plan = planScene(
      [
        { target: { type: "all" }, heat: { mode: "heat", setpoint: 10 } },
        { target: { type: "floor", id: "étage" }, heat: { preset: "frost" } },
      ],
      devices,
      rooms,
    );
    const by = Object.fromEntries(plan.map((p) => [p.device.id, p]));
    expect(by["trv-salon"]).toMatchObject({ mode: "heat", setpoint: 10 });
    expect(by["trv-lucas"]).toMatchObject({ frost: true });
    expect(by["plug-chaudiere"]).toBeUndefined(); // une consigne ne touche pas la prise
  });

  it("scènes de départ : Confort, Éco, Absence, Hors-gel", () => {
    const repo = new SceneRepo(new Store(":memory:"));
    expect(repo.list().map((s) => s.id)).toEqual(["confort", "eco", "absence", "horsgel"]);
    const s = repo.create({ name: "Soirée cinéma", actions: [{ target: { type: "room", id: "salon" }, heat: { setpoint: 21 } }] });
    expect(s.id).toMatch(/^soiree-cinema-/);
    expect(() => repo.create({ name: "", actions: [] })).toThrow();
  });
});

describe("scénarios", () => {
  function setup(values: Record<string, unknown>) {
    const store = new Store(":memory:");
    const sent: string[] = [];
    const notes: Notification[] = [];
    let now = Date.UTC(2026, 9, 28, 5, 30); // 6 h 30 à Paris
    const commands = {
      send: async (id: string, a: { action: string; value: unknown }) => void sent.push(`${id}:${a.action}=${String(a.value)}`),
      applyPlan: async (plan: Array<{ device: Device; setpoint?: number; frost?: boolean }>) => {
        for (const p of plan) sent.push(`${p.device.id}:${p.frost ? "frost" : p.setpoint}`);
        return { applied: plan.map((p) => ({ device: p.device.id, name: p.device.name, what: "ok" })), skipped: [], failed: [] };
      },
    } as unknown as CommandService;
    const engine = new AutomationEngine({
      store,
      scenes: new SceneRepo(store),
      commands,
      devices: () => devices,
      rooms: () => rooms,
      read: (d, k) => values[`${d}.${k}`],
      notify: (n) => void notes.push(n),
      now: () => now,
    });
    return { engine, sent, notes, values, tick: (ms: number) => (now += ms) };
  }

  it("gel dehors : rallume la chaudière au passage sous 5 °C, une seule fois", async () => {
    const t = setup({ "outside.temperature": 7, "plug-chaudiere.on": false });
    t.engine.setEnabled("gel-chaudiere", true);
    t.engine.onReading("outside", "temperature", 6);
    expect(t.sent).toEqual([]);
    t.engine.onReading("outside", "temperature", 4.5);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.sent).toEqual(["plug-chaudiere:power=true"]);
    expect(t.notes[0]?.message).toBe("Il fait 4,5 °C dehors : prise de la chaudière rallumée.");
    // Reste sous le seuil : pas de nouveau déclenchement.
    t.engine.onReading("outside", "temperature", 3);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.sent).toHaveLength(1);
    expect(t.engine.runs("gel-chaudiere")[0]).toMatchObject({ status: "ok" });
  });

  it("condition non remplie : prise déjà allumée, rien n'est fait", async () => {
    const t = setup({ "outside.temperature": 7, "plug-chaudiere.on": true });
    t.engine.setEnabled("gel-chaudiere", true);
    t.engine.onReading("outside", "temperature", 4);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.sent).toEqual([]);
    expect(t.engine.runs("gel-chaudiere")[0]).toMatchObject({ status: "skipped" });
  });

  it("chaudière en défaut : alerte au changement d'état", async () => {
    const t = setup({ "boiler.headline": "Le brûleur ne démarre plus", "boiler.detail": "Défaut probable." });
    t.engine.onReading("boiler", "health", "ok");
    t.engine.onReading("boiler", "health", "ignition-failures");
    await new Promise((r) => setTimeout(r, 10));
    expect(t.notes[0]?.message).toBe("Chaudière : Le brûleur ne démarre plus. Défaut probable.");
  });

  it("heure fixe en semaine : scène Confort", async () => {
    const t = setup({});
    t.engine.setEnabled("confort-matin", true);
    t.engine.tick();
    t.engine.tick(); // pas deux fois la même minute
    await new Promise((r) => setTimeout(r, 10));
    expect(t.sent.filter((s) => s.endsWith(":19"))).toHaveLength(3);
  });

  it("création validée", () => {
    const t = setup({});
    const a = t.engine.create({ name: "Test", trigger: { type: "time", at: "07:00" }, actions: [{ type: "notify", message: "Bonjour" }] });
    expect(a).toMatchObject({ enabled: true, cooldownMinutes: 5, trigger: { days: [1, 2, 3, 4, 5, 6, 7] } });
    expect(() => t.engine.create({ name: "X", trigger: { type: "time", at: "7h" }, actions: [] })).toThrow();
  });
});

describe("scénarios avancés", () => {
  function make(extra: Partial<ConstructorParameters<typeof AutomationEngine>[0]> = {}, values: Record<string, unknown> = {}) {
    const store = new Store(":memory:");
    const sent: string[] = [];
    const notes: Notification[] = [];
    const clock = { t: Date.UTC(2026, 9, 28, 19, 0) }; // 20 h à Paris
    const commands = {
      send: async (id: string, a: { action: string; value: unknown }) => void sent.push(`${id}:${a.action}=${String(a.value)}`),
      applyPlan: async () => ({ applied: [], skipped: [], failed: [] }),
    } as unknown as CommandService;
    const engine = new AutomationEngine({ store, scenes: new SceneRepo(store), commands, devices: () => devices, rooms: () => rooms, read: (d, k) => values[`${d}.${k}`], notify: (n) => void notes.push(n), now: () => clock.t, ...extra });
    return { engine, sent, notes, clock, values };
  }
  const wait = () => new Promise((r) => setTimeout(r, 0));

  it("Sinon : exécuté quand la condition n'est pas remplie", async () => {
    const { engine, notes } = make({}, { "outside.temperature": 8 });
    const a = engine.create({
      name: "test",
      trigger: { type: "time", at: "20:00" },
      conditions: [{ type: "value", deviceId: "outside", key: "temperature", op: "<", value: 3 }],
      actions: [{ type: "notify", message: "froid" }],
      elseActions: [{ type: "notify", message: "doux" }],
    });
    expect(await engine.fire(a, "test", {})).toBe("ok");
    expect(notes.map((n) => n.message)).toEqual(["doux"]);
    expect(engine.runs(a.id)[0]!.detail).toContain("sinon");
  });

  it("bloc « si » au milieu des actions : alors ou sinon, relu au moment où on y arrive", async () => {
    const { engine, notes, values } = make({ houseMode: () => "home" }, { "outside.temperature": 8, "cuisine.occupied": true });
    const a = engine.create({
      name: "coucher",
      trigger: { type: "time", at: "20:00" },
      actions: [
        { type: "notify", message: "tout fermé" },
        {
          type: "if",
          conditions: [{ type: "value", deviceId: "cuisine", key: "occupied", op: "=", value: true }],
          then: [{ type: "notify", message: "porte-fenêtre à 20 %" }],
          else: [{ type: "notify", message: "porte-fenêtre fermée" }],
        },
        { type: "notify", message: "fin" },
      ],
    });
    expect(a.actions[1]).toMatchObject({ type: "if", match: "all" });
    expect(await engine.fire(a, "t", {})).toBe("ok");
    expect(notes.map((n) => n.message)).toEqual(["tout fermé", "porte-fenêtre à 20 %", "fin"]);
    values["cuisine.occupied"] = false;
    notes.length = 0;
    expect(await engine.fire(a, "t", {}, { noCooldown: true })).toBe("ok");
    expect(notes.map((n) => n.message)).toEqual(["tout fermé", "porte-fenêtre fermée", "fin"]);
    expect(engine.runs(a.id)[0]!.detail).toContain("si : non");
  });

  it("blocs « si » imbriqués : trois niveaux au plus, expressions vérifiées dedans aussi", () => {
    const { engine } = make();
    const si = (inner: unknown[]) => ({ type: "if", conditions: [{ type: "mode", is: ["home"] }], then: inner });
    const ok = si([si([si([{ type: "notify", message: "x" }])])]);
    expect(() => engine.create({ name: "3", trigger: { type: "time", at: "20:00" }, actions: [ok] })).not.toThrow();
    expect(() => engine.create({ name: "4", trigger: { type: "time", at: "20:00" }, actions: [si([ok])] })).toThrow(/Au plus 3 blocs/);
    expect(() => engine.create({ name: "e", trigger: { type: "time", at: "20:00" }, actions: [{ type: "if", conditions: [{ type: "expr", expr: "1 +" }], then: [] }] })).toThrow();
    // Une action mal remplie : l'erreur dit laquelle, pas « aucune forme ne convient ».
    expect(() => engine.create({ name: "m", trigger: { type: "time", at: "20:00" }, actions: [{ type: "notify" }] })).toThrow(/message/);
  });

  it("OU : une seule condition suffit", async () => {
    const { engine, notes } = make({ houseMode: () => "away" }, { "outside.temperature": 8 });
    const a = engine.create({
      name: "ou",
      match: "any",
      trigger: { type: "time", at: "20:00" },
      conditions: [{ type: "value", deviceId: "outside", key: "temperature", op: "<", value: 3 }, { type: "mode", is: ["away"] }],
      actions: [{ type: "notify", message: "ok" }],
    });
    expect(await engine.fire(a, "t", {})).toBe("ok");
    expect(notes).toHaveLength(1);
  });

  it("coucher du soleil avec décalage et déclencheur supplémentaire", async () => {
    const sunset = Date.UTC(2026, 9, 28, 16, 30); // 17 h 30 à Paris
    const { engine, notes, clock } = make({ sun: () => ({ sunrise: Date.UTC(2026, 9, 28, 6, 40), sunset }) });
    engine.create({ name: "soir", trigger: { type: "time", at: "06:00" }, extraTriggers: [{ type: "sun", event: "sunset", offset: -30 }], actions: [{ type: "notify", message: "volets" }] });
    clock.t = sunset - 30 * 60e3 + 5000;
    engine.tick();
    engine.tick();
    await wait();
    expect(notes.map((n) => n.message)).toEqual(["volets"]);
  });

  it("Tempo : jour rouge demain annoncé à l'heure prévue", async () => {
    const { engine, notes, clock } = make({ tempo: (d) => (d === "2026-10-29" ? 3 : 1) });
    engine.create({ name: "rouge", trigger: { type: "tempo", colors: [3], at: "20:00" }, actions: [{ type: "notify", message: "Demain {value}" }] });
    clock.t = Date.UTC(2026, 9, 28, 19, 0, 10);
    engine.tick();
    await wait();
    expect(notes.map((n) => n.message)).toEqual(["Demain rouge"]);
  });

  it("appui sur un bouton sans fil : chaque appui compte, et l'appui attendu est respecté", async () => {
    const { engine, notes } = make();
    engine.create({ name: "garage", trigger: { type: "button", deviceId: "bouton-garage", action: "single" }, actions: [{ type: "notify", message: "porte" }] });
    engine.create({ name: "tout", trigger: { type: "button", deviceId: "bouton-garage" }, actions: [{ type: "notify", message: "appui" }] });
    engine.onButton("bouton-garage", "single");
    await wait();
    // Deuxième appui tout de suite : la pause minimale (5 min par défaut) ne le bloque pas.
    engine.onButton("bouton-garage", "single");
    await wait();
    engine.onButton("bouton-garage", "double");
    engine.onButton("autre-bouton", "single");
    await wait();
    expect(notes.map((n) => n.message).sort()).toEqual(["appui", "appui", "appui", "porte", "porte"]);
  });

  it("changement de mode de la maison et action « mode »", async () => {
    let mode: "home" | "away" | "frost" = "home";
    const { engine, notes } = make({ houseMode: () => mode, setHouseMode: (m) => void (mode = m) });
    engine.create({ name: "absent", trigger: { type: "mode", to: ["away"] }, actions: [{ type: "notify", message: "partis" }] });
    const b = engine.create({ name: "gel", trigger: { type: "time", at: "03:00" }, actions: [{ type: "mode", mode: "frost" }] });
    engine.onModeChange("away");
    await wait();
    expect(notes.map((n) => n.message)).toEqual(["partis"]);
    await engine.fire(b, "t", {}, { force: true });
    expect(mode).toBe("frost");
  });
});

describe("Action « volets » : plusieurs volets, ou tous, d'un coup", () => {
  const volets = [dev("volet-cuisine", "cuisine", "cover", "Bubendorff"), dev("volet-salon", "salon", "cover", "Bubendorff"), dev("volet-chambre", "chambre-lucas", "cover", "Bubendorff")];
  function make() {
    const store = new Store(":memory:");
    const sent: string[] = [];
    const commands = {
      send: async (id: string, a: { action: string; value: { position: number } }) => {
        if (id === "volet-salon") throw new Error("ne répond pas");
        sent.push(`${id}:${a.value.position}`);
        return { action: a };
      },
      applyPlan: async () => ({ applied: [], skipped: [], failed: [] }),
    } as unknown as CommandService;
    const all = [...devices, ...volets];
    const engine = new AutomationEngine({ store, scenes: new SceneRepo(store), commands, devices: () => all, rooms: () => rooms, read: () => undefined, notify: () => {}, coverGapMs: 0 });
    return { engine, sent };
  }

  it("ferme les volets cochés, l'un après l'autre ; celui qui ne répond pas n'empêche pas les autres", async () => {
    const { engine, sent } = make();
    const r = await engine.runNow([{ type: "cover", deviceIds: ["volet-cuisine", "volet-salon", "volet-chambre", "volet-cuisine"], position: 0 }]);
    expect(sent).toEqual(["volet-cuisine:0", "volet-chambre:0"]);
    expect(r.errors).toEqual([]);
    expect(r.done[0]).toMatch(/^2 volets : .*en échec : volet-salon \(ne répond pas\)/);
  });

  it("« tous les volets » : chaque volet de la maison, même ajouté après la création du scénario", async () => {
    const { engine, sent } = make();
    await engine.runNow([{ type: "cover", all: true, position: 100 }]);
    expect(sent).toEqual(["volet-cuisine:100", "volet-chambre:100"]);
  });

  it("un seul volet (anciens scénarios) : comme avant ; aucun volet choisi : erreur claire", async () => {
    const { engine, sent } = make();
    await engine.runNow([{ type: "cover", deviceId: "volet-cuisine", position: 30 }]);
    expect(sent).toEqual(["volet-cuisine:30"]);
    const r = await engine.runNow([{ type: "cover", deviceIds: [], position: 0 }]);
    expect(r.errors[0]).toMatch(/Aucun volet choisi/);
  });
});

describe("Action « volets » : vérifier que chaque volet a obéi", () => {
  // Deux volets du même nom, comme les deux salles de bains du 21 : c'est la pièce qui les distingue.
  const volets = [
    { ...dev("volet-cuisine", "cuisine", "cover", "Bubendorff"), name: "Volet roulant" },
    { ...dev("volet-salon", "salon", "cover", "Bubendorff"), name: "Volet roulant" },
    dev("volet-chambre", "chambre-lucas", "cover", "Bubendorff"),
  ];
  /**
   * `deaf` : nombre d'ordres que chaque volet laisse passer sans bouger (la passerelle, elle, dit toujours oui).
   * Comme sur la maison d'essai, la position connue de NeoHome ne suit pas toute seule : il faut relire le volet (`refresh`)
   * pour savoir où il est vraiment. `opts.live` : la position connue suit en direct (pas de relecture possible).
   * `opts.slow` : passerelle façon iDiamant. Elle garde la position demandée comme cible tant que l'ordre est en
   * attente, ne donne la position qu'à l'arrivée (ici après ce nombre de relectures), et remet la cible à
   * l'ancienne position quand l'ordre est perdu.
   */
  function make(deaf: Record<string, number> = {}, opts: { start?: number; live?: boolean; moving?: string; blind?: string; slow?: Record<string, number> } = {}) {
    const slow = { ...opts.slow };
    const target = new Map<string, number>();
    const store = new Store(":memory:");
    const real = new Map<string, number>(volets.map((v) => [v.id, opts.start ?? 0]));
    const known = new Map<string, number | undefined>(real);
    const sent: string[] = [];
    const reread: string[] = [];
    const notes: Notification[] = [];
    const commands = {
      send: async (id: string, a: { action: string; value: { position: number } }) => {
        sent.push(`${id}:${a.value.position}`);
        if ((deaf[id] ?? 0) > 0) deaf[id]!--;
        else {
          real.set(id, a.value.position);
          if (opts.slow) target.set(id, a.value.position); // ordre gardé en attente par la passerelle
        }
        if (opts.live) known.set(id, real.get(id));
        return { action: a };
      },
      applyPlan: async () => ({ applied: [], skipped: [], failed: [] }),
    } as unknown as CommandService;
    const engine = new AutomationEngine({
      store,
      scenes: new SceneRepo(store),
      commands,
      devices: () => volets,
      rooms: () => rooms,
      read: (id, key) => (key === "position" ? known.get(id) : key === "moving" ? (opts.moving ?? "stopped") : key === "positionTarget" && opts.slow ? (target.get(id) ?? opts.start ?? 0) : undefined),
      ...(opts.live
        ? {}
        : {
            refresh: async (id: string) => {
              reread.push(id);
              if ((slow[id] ?? 0) > 0) return void slow[id]!--; // pas encore arrivé : la passerelle donne toujours l'ancienne position
              known.set(id, id === opts.blind ? undefined : real.get(id));
            },
          }),
      notify: (n) => void notes.push(n),
      coverGapMs: 0,
      coverRetryGapMs: 0,
      coverCheckMs: 5,
    });
    const scenario = engine.create({ name: "Ouverture volets", trigger: { type: "time", at: "08:00" }, actions: [{ type: "cover", deviceIds: volets.map((v) => v.id), position: 100 }] });
    const check = () => engine.runs(scenario.id, 10).filter((r) => r.trigger === "vérification");
    return { engine, scenario, sent, reread, notes, check };
  }
  const to = (sent: string[], id: string) => sent.filter((s) => s.startsWith(id)).length;

  it("tous ont bougé : aucune relance, aucune alerte, et chaque volet a été relu avant de juger", async () => {
    const { engine, scenario, sent, reread, notes, check } = make();
    expect(await engine.fire(scenario, "t", {}, { force: true })).toBe("ok");
    await engine.coverChecksDone();
    expect(sent).toHaveLength(3);
    expect(reread.sort()).toEqual(["volet-chambre", "volet-cuisine", "volet-salon"]);
    expect(notes).toEqual([]);
    expect(check()).toEqual([]);
  });

  it("seuls les volets restés sur place sont relancés ; les autres ne reçoivent rien de plus", async () => {
    const { engine, scenario, sent, notes, check } = make({ "volet-salon": 1 });
    expect(await engine.fire(scenario, "t", {}, { force: true })).toBe("ok");
    await engine.coverChecksDone();
    expect(sent).toEqual(["volet-cuisine:100", "volet-salon:100", "volet-chambre:100", "volet-salon:100"]);
    expect(notes).toEqual([]);
    expect(check()).toHaveLength(1);
    expect(check()[0]).toMatchObject({ status: "ok", detail: "a obéi après relance : Volet roulant (Salon, RDC)" });
  });

  it("un volet parti en retard n'est pas relancé : sa position connue datait, la relecture montre qu'il roule (buanderie du 21, 16/12)", async () => {
    // Aucun volet sourd : tous obéissent, mais NeoHome ne le sait qu'en les relisant.
    const { engine, scenario, sent, notes } = make();
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(sent).toHaveLength(3);
    expect(notes).toEqual([]);
  });

  it("la passerelle dit « en mouvement » mais la position ne change pas : le volet n'a PAS obéi (salle de bains du 21, 16/12)", async () => {
    const { engine, scenario, sent, notes, check } = make({ "volet-salon": 9 }, { moving: "opening" });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(to(sent, "volet-salon")).toBe(3);
    expect(notes).toHaveLength(1);
    expect(check().map((r) => r.detail)).toEqual(["⚠ n'a pas bougé après 3 essais : Volet roulant (Salon, RDC)"]);
  });

  it("deux ordres perdus, le troisième passe : trois envois, pas d'alerte", async () => {
    const { engine, scenario, sent, notes, check } = make({ "volet-salon": 2 });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(to(sent, "volet-salon")).toBe(3);
    expect(to(sent, "volet-cuisine")).toBe(1);
    expect(notes).toEqual([]);
    expect(check()[0]).toMatchObject({ status: "ok", detail: "a obéi après relance : Volet roulant (Salon, RDC)" });
  });

  it("un volet ne bouge pas malgré trois envois : noté dans le scénario, alerte avec la pièce et l'étage", async () => {
    const { engine, scenario, sent, notes, check } = make({ "volet-salon": 9 });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(to(sent, "volet-salon")).toBe(3); // l'ordre du scénario et deux relances, pas plus
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ level: "alert", title: "Ouverture volets" });
    expect(notes[0]!.message).toContain("n'a pas bougé après 3 essais : Volet roulant (Salon, RDC)");
    expect(check()[0]).toMatchObject({ status: "partial" });
    expect(engine.list().find((a) => a.id === scenario.id)!.lastStatus).toBe("partial");
  });

  it("un volet qui obéit à la relance et un autre qui n'obéit jamais : les deux sont dits", async () => {
    const { engine, scenario, notes, check } = make({ "volet-salon": 9, "volet-cuisine": 1 });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(check().map((r) => `${r.status} ${r.detail}`).sort()).toEqual(["partial a obéi après relance : Volet roulant (Cuisine, RDC)", "partial ⚠ n'a pas bougé après 3 essais : Volet roulant (Salon, RDC)"]);
    expect(notes).toHaveLength(1);
  });

  it("position devenue illisible : on ne peut pas dire qu'il a obéi, donc relance puis alerte", async () => {
    const { engine, scenario, sent, notes } = make({}, { blind: "volet-salon" });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(to(sent, "volet-salon")).toBe(3);
    expect(notes).toHaveLength(1);
  });

  it("volets déjà à la bonne position : rien à vérifier, aucun ordre en double", async () => {
    const { engine, scenario, sent, reread, notes } = make({ "volet-cuisine": 9, "volet-salon": 9, "volet-chambre": 9 }, { start: 100 });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(sent).toHaveLength(3);
    expect(reread).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("sans relecture possible (autre protocole) : la dernière position connue fait foi", async () => {
    const { engine, scenario, sent, notes } = make({ "volet-salon": 1 }, { live: true });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(to(sent, "volet-salon")).toBe(2);
    expect(to(sent, "volet-chambre")).toBe(1);
    expect(notes).toEqual([]);
  });

  it("un seul volet, depuis l'assistant : même contrôle, l'alerte part sans ligne de scénario", async () => {
    const { engine, sent, notes } = make({ "volet-chambre": 9 });
    await engine.runNow([{ type: "cover", deviceId: "volet-chambre", position: 100 }]);
    await engine.coverChecksDone();
    expect(sent).toEqual(["volet-chambre:100", "volet-chambre:100", "volet-chambre:100"]);
    expect(notes).toHaveLength(1);
    expect(engine.runs(undefined, 10).filter((r) => r.trigger === "vérification")).toEqual([]);
  });

  it("dernier de la file, arrivé après la première vérification : la passerelle garde l'ordre, on attend sans rien renvoyer (porte-fenêtre du 21, 16/12 au soir)", async () => {
    const { engine, scenario, sent, notes, check } = make({}, { slow: { "volet-chambre": 1 } });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(sent).toHaveLength(3);
    expect(notes).toEqual([]);
    expect(check()).toEqual([]); // pas de « a obéi après relance » : il a obéi au premier ordre, lentement
  });

  it("un ordre perdu (la passerelle a remis l'ancienne cible) est relancé tout de suite, même si un autre volet est encore en route", async () => {
    const { engine, scenario, sent, notes, check } = make({ "volet-salon": 1 }, { slow: { "volet-chambre": 1 } });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(to(sent, "volet-salon")).toBe(2);
    expect(to(sent, "volet-chambre")).toBe(1);
    expect(notes).toEqual([]);
    expect(check().map((r) => r.detail)).toEqual(["a obéi après relance : Volet roulant (Salon, RDC)"]);
  });

  it("la passerelle garde l'ordre mais le volet n'arrive jamais : on n'attend pas indéfiniment, relances puis alerte", async () => {
    const { engine, scenario, sent, reread, notes } = make({}, { slow: { "volet-chambre": 99 } });
    await engine.fire(scenario, "t", {}, { force: true });
    await engine.coverChecksDone();
    expect(to(sent, "volet-chambre")).toBe(COVER_TRIES);
    expect(reread.filter((id) => id === "volet-chambre")).toHaveLength(COVER_TRIES + COVER_WAITS); // deux attentes en tout, pas par envoi
    expect(notes).toHaveLength(1);
    expect(notes[0]!.message).toContain("n'a pas bougé après 3 essais : volet-chambre (Chambre Lucas, Étage)");
  });

  it("les délais par défaut : une minute avant de juger, pour relancer quand la radio est calme", () => {
    expect(COVER_GAP_MS).toBe(1_000);
    expect(COVER_CHECK_MS).toBe(60_000);
    expect(COVER_RETRY_GAP_MS).toBeGreaterThan(COVER_GAP_MS);
    expect(COVER_TRIES).toBe(3);
    expect(COVER_WAITS).toBe(2);
  });
});
