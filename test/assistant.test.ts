import { describe, expect, it } from "vitest";
import { norm, respond, type AssistantContext } from "../src/assistant/assistant.js";
import type { Device } from "../src/devices.js";

const dev = (id: string, name: string, room: string, kind: Device["kind"] = "trv"): Device => ({ id, name, kind, room, integration: "zwave", externalId: "1", nodeId: 1, critical: kind === "boiler-plug", model: "Eurotronic Spirit" }) as Device;
const devices = [dev("trv-salon", "Radiateur salon", "salon"), dev("trv-cuisine", "Radiateur cuisine", "cuisine"), dev("trv-entree", "Radiateur entrée", "entree"), dev("trv-chrdc", "Radiateur chambre RDC", "chambre-rdc"), dev("plug-chaudiere", "Prise chaudière", "technique", "boiler-plug")];
const rooms = [
  { id: "salon", name: "Salon", floor: "Rez-de-chaussée", sort: 0 },
  { id: "cuisine", name: "Cuisine", floor: "Rez-de-chaussée", sort: 1 },
  { id: "entree", name: "Entrée", floor: "Rez-de-chaussée", sort: 2 },
  { id: "chambre-rdc", name: "Chambre RDC", floor: "Rez-de-chaussée", sort: 3 },
  { id: "technique", name: "Technique", floor: null, sort: 4 },
];
const values: Record<string, unknown> = { "trv-salon.temperature": 19.5, "trv-salon.setpoint": 20, "outside.temperature": 6.2, "trv-salon.battery": 15, "trv-cuisine.battery": 80 };
const ctx: AssistantContext = {
  devices,
  rooms,
  read: (d, k) => (values[`${d}.${k}`] === undefined ? undefined : { value: values[`${d}.${k}`], time: Date.now() - 120_000 }),
  boiler: { verdict: "Elle fonctionne : 8 allumages dans la dernière heure.", burnerOn: false, watts: 63, powered: true, today: { cycles: 40, burnMinutes: 150, avgCycleMinutes: 3.5, failedIgnitions: 0 }, health: "short-cycling" } as never,
  boilerAlert: { enabled: false, hours: 2, onlyWhenDemand: true, noPower: true },
  scenes: [{ id: "confort", name: "Confort" }, { id: "absence", name: "Absence" }, { id: "horsgel", name: "Hors-gel" }],
};

describe("assistant (sans IA)", () => {
  it("normalise accents et degrés", () => {
    expect(norm("Mets l'Entrée à 20°C")).toBe("mets l entree a 20 deg");
  });

  it("la phrase d'un utilisateur : demande les pièces, puis propose le scénario", () => {
    const first = respond("J'aimerais que tous les matins à 7 h, la chaudière soit rallumée et que les radiateurs passent de 18 à 20 degrés dans 3 pièces", ctx);
    expect(first.pending).toBeTruthy();
    expect(first.text).toMatch(/Quelles sont les 3 pièces/);
    const second = respond("salon, cuisine et entrée", ctx, first.pending);
    const card = second.cards?.[0];
    expect(card?.type).toBe("automation");
    if (card?.type !== "automation") return;
    expect(card.draft.trigger).toEqual({ type: "time", at: "07:00", days: [1, 2, 3, 4, 5, 6, 7] });
    expect(card.draft.actions).toEqual([
      { type: "power", deviceId: "plug-chaudiere", value: true },
      { type: "heat", deviceId: "trv-salon", mode: "heat", setpoint: 20 },
      { type: "heat", deviceId: "trv-cuisine", mode: "heat", setpoint: 20 },
      { type: "heat", deviceId: "trv-entree", mode: "heat", setpoint: 20 },
    ]);
    expect(second.text).toMatch(/tous les jours à 7 h, rallumer la chaudière, puis Salon, Cuisine et Entrée à 20 °C/i);
  });

  it("en semaine à 6h30, scène Confort", () => {
    const r = respond("en semaine à 6h30 lance la scène confort", ctx);
    const c = r.cards![0]!;
    expect(c.type === "automation" && c.draft.trigger).toEqual({ type: "time", at: "06:30", days: [1, 2, 3, 4, 5] });
    expect(c.type === "automation" && c.draft.actions).toEqual([{ type: "scene", sceneId: "confort" }]);
  });

  it("seuil extérieur : rallumer la chaudière si elle est coupée", () => {
    const r = respond("Quand il fait moins de 3 degrés dehors, allume la chaudière", ctx);
    const c = r.cards![0]!;
    expect(c.type).toBe("automation");
    if (c.type !== "automation") return;
    expect(c.draft.trigger).toMatchObject({ type: "threshold", deviceId: "outside", op: "below", value: 3 });
    expect(c.draft.conditions).toEqual([{ type: "value", deviceId: "plug-chaudiere", key: "on", op: "=", value: false }]);
  });

  it("ordre immédiat, avec validation ; couper la chaudière demande une confirmation appuyée", () => {
    const r = respond("mets la cuisine à 21 degrés", ctx);
    expect(r.cards?.[0]).toMatchObject({ type: "actions", actions: [{ type: "heat", deviceId: "trv-cuisine", setpoint: 21 }] });
    const off = respond("coupe la chaudière", ctx);
    expect(off.cards?.[0]).toMatchObject({ type: "actions", danger: true });
    expect(respond("mets toute la maison en hors gel", ctx).cards?.[0]).toMatchObject({ type: "actions" });
  });

  it("questions : température, dehors, chaudière, piles", () => {
    expect(respond("Quelle température dans le salon ?", ctx).text).toMatch(/Salon : 19,5 °C \(consigne 20 °C\)/);
    expect(respond("il fait combien dehors", ctx).text).toMatch(/6,2 °C dehors/);
    expect(respond("la chaudière fonctionne ?", ctx).text).toMatch(/Elle fonctionne : 8 allumages/);
    expect(respond("les piles ?", ctx).text).toMatch(/Radiateur salon \(15 %\)/);
  });

  it("alerte brûleur réglable", () => {
    const r = respond("Préviens-moi si le brûleur n'a pas démarré depuis 3 h", ctx);
    expect(r.cards?.[0]).toMatchObject({ type: "boiler-alert", alert: { enabled: true, hours: 3 } });
    // « 3 h » ici est une durée, pas une heure de programmation.
    expect(r.cards?.[0]?.type).not.toBe("automation");
  });

  it("confort ressenti : « il fait froid dans le salon » propose +1 °C, la question donne la température", () => {
    const r = respond("il fait froid dans le salon", ctx);
    expect(r.cards?.[0]).toMatchObject({ type: "actions", actions: [{ type: "heat", deviceId: "trv-salon", mode: "heat", setpoint: 21 }] });
    expect(r.text).toMatch(/au lieu de 20 °C/);
    expect(respond("il fait froid dans le salon ?", ctx).text).toMatch(/Salon : 19,5 °C/);
    expect(respond("il fait froid dehors", ctx).cards?.[0]?.type).not.toBe("actions");
    expect(respond("baisse le chauffage du salon", ctx).cards?.[0]).toMatchObject({ actions: [{ deviceId: "trv-salon", setpoint: 19 }] });
    // Consigne inconnue : on demande la valeur plutôt que d'inventer.
    expect(respond("monte le chauffage de la cuisine", ctx).text).toMatch(/À combien de degrés/);
    // Une température donnée reste prioritaire.
    expect(respond("monte le chauffage du salon à 22 degrés", ctx).cards?.[0]).toMatchObject({ actions: [{ deviceId: "trv-salon", setpoint: 22 }] });
  });

  it("« j'ai froid » sans pièce : demande où, puis propose", () => {
    const first = respond("j'ai froid", ctx);
    expect(first.pending).toBeTruthy();
    const second = respond("le salon", ctx, first.pending);
    expect(second.cards?.[0]).toMatchObject({ type: "actions", actions: [{ deviceId: "trv-salon", setpoint: 21 }] });
  });

  it("un mot du nom de la pièce suffit s'il est sans ambiguïté (« salon » → « Salon-cuisine »)", () => {
    const c2: AssistantContext = { ...ctx, rooms: ctx.rooms.map((r) => (r.id === "salon" ? { ...r, name: "Salon-cuisine" } : r)) };
    expect(respond("on se les gèle au salon", c2).cards?.[0]).toMatchObject({ actions: [{ deviceId: "trv-salon", setpoint: 21 }] });
    // « chambre » seul reste ambigu s'il y a plusieurs chambres : on demande.
    const c3: AssistantContext = { ...ctx, rooms: [...ctx.rooms, { id: "chambre-haut", name: "Chambre haut", floor: "Étage", sort: 9 }] };
    expect(respond("j'ai froid dans la chambre", c3).pending).toBeTruthy();
  });

  it("une nouvelle demande pendant une question en suspens repart de zéro", () => {
    const first = respond("j'ai froid", ctx);
    expect(first.pending).toBeTruthy();
    expect(respond("quelle température il fait dans le salon", ctx, first.pending).text).toMatch(/Salon : 19,5 °C/);
    // Les vraies réponses gardent le fil.
    expect(respond("le salon", ctx, first.pending).cards?.[0]).toMatchObject({ actions: [{ deviceId: "trv-salon", setpoint: 21 }] });
    expect(respond("Toutes les pièces", ctx, first.pending).cards?.[0]?.type).toBe("actions");
    const temp = respond("mets à 20 degrés", ctx);
    expect(respond("salon, cuisine et entrée", ctx, temp.pending).cards?.[0]).toMatchObject({ type: "actions" });
  });

  it("mode de la maison : absent / présent", () => {
    expect(respond("passe la maison en mode absent", ctx).cards?.[0]).toMatchObject({ type: "actions", actions: [{ type: "mode", mode: "away" }] });
    expect(respond("on est rentrés", ctx).cards?.[0]).toMatchObject({ actions: [{ type: "mode", mode: "home" }] });
    expect(respond("lance la scène absence", ctx).cards?.[0]).toMatchObject({ actions: [{ type: "scene", sceneId: "absence" }] });
  });

  it("ne comprend pas : propose des exemples", () => {
    expect(respond("blablabla", ctx).suggestions?.length).toBeGreaterThan(3);
  });
});

describe("assistant : prises nommées", () => {
  const pc = { ...dev("prise-pc", "Prise PC", "salon", "plug"), critical: false } as Device;
  const c2: AssistantContext = { ...ctx, devices: [...devices, pc], read: (d, k) => (d === "prise-pc" && k === "powerW" ? { value: 23.4, time: Date.now() - 60_000 } : d === "prise-pc" && k === "on" ? { value: true, time: Date.now() } : ctx.read(d, k)) };

  it("« met la prise du pc sur off » → couper la Prise PC, sans alerte chaudière", () => {
    const r = respond("met la prise du pc sur off", c2);
    const card = r.cards?.[0];
    expect(card?.type).toBe("actions");
    if (card?.type !== "actions") return;
    expect(card.actions).toEqual([{ type: "power", deviceId: "prise-pc", value: false }]);
    expect(card.danger).toBe(false);
    expect(r.text).not.toMatch(/chaudière/);
  });

  it("« rallume le pc » → allumer", () => {
    const card = respond("rallume le pc", c2).cards?.[0];
    expect(card?.type === "actions" && card.actions).toEqual([{ type: "power", deviceId: "prise-pc", value: true }]);
  });

  it("« combien consomme la prise du pc ? » → la puissance du moment", () => {
    expect(respond("combien consomme la prise du pc ?", c2).text).toMatch(/Prise PC est allumée, 23,4 W/);
  });

  it("la chaudière garde ses phrases", () => {
    const card = respond("coupe la chaudière", c2).cards?.[0];
    expect(card?.type === "actions" && card.danger).toBe(true);
  });
});
