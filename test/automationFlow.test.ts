import { describe, expect, it } from "vitest";
import { flow, itemOk, liveText, passes, shortName, sourceLabel, type Automation, type Catalog, type Live } from "../web/src/lib/automation.js";

/** Vue « Quand → Si → Alors » du site : regroupements et état du moment. */
const temp = { key: "temperature", label: "Température", unit: "°C", type: "number" };
const source = (deviceId: string, name: string, keys: Catalog["sources"][number]["keys"] = [temp]) => ({ deviceId, name, room: "x", kind: "trv", keys, actions: {} });
const cat: Catalog = {
  sources: [
    source("sonde-salon", "Sonde t° Salon"),
    source("trv-cuisine", "Radiateur cuisine"),
    source("trv-lucas", "Radiateur chambre Lucas"),
    source("outside", "Météo extérieure", [{ key: "temperature", label: "Température extérieure", unit: "°C", type: "number" }]),
    source("plug-chaudiere", "Prise chaudière", [{ key: "on", label: "Allumée", type: "boolean" }]),
    source("boiler", "Chaudière (brûleur)", [{ key: "health", label: "État", type: "state", states: { "ignition-failures": "Allumages ratés" } }]),
  ],
  scenes: [{ id: "confort", name: "Confort", color: "#f60", icon: "sun" }],
  rooms: [],
};
const base = { extraTriggers: [], conditions: [], match: "all" as const, elseActions: [] };
/** Texte sans espaces insécables, pour comparer. */
const plain = (s: string) => s.replace(/\u00a0/g, " ");
const below = (deviceId: string, value = 7) => ({ type: "threshold" as const, deviceId, key: "temperature", op: "below" as const, value, hysteresis: 1 });

describe("scénarios : vue en un coup d'œil", () => {
  it("noms courts", () => {
    expect(shortName("Sonde t° Salon")).toBe("Salon");
    expect(shortName("Radiateur chambre Lucas")).toBe("Chambre Lucas");
    expect(shortName("Prise chaudière")).toBe("Prise chaudière");
    expect(shortName("Radiateur")).toBe("Radiateur");
  });

  it("plusieurs pièces sous le même seuil : un seul déclencheur, une pastille par pièce", () => {
    const f = flow({ ...base, trigger: below("sonde-salon"), extraTriggers: [below("trv-cuisine"), below("trv-lucas")], conditions: [{ type: "value", deviceId: "plug-chaudiere", key: "on", op: "=", value: false }], actions: [{ type: "power", deviceId: "plug-chaudiere", value: true }, { type: "notify", message: "Pièce à {value} °C" }] }, cat);
    expect(f.when).toHaveLength(1);
    expect(plain(f.when[0]!.text)).toBe("Une pièce passe sous 7 °C");
    expect(f.when[0]!.chips.map((c) => c.label)).toEqual(["Salon", "Cuisine", "Chambre Lucas"]);
    expect(f.ifs.map((i) => i.text)).toEqual(["Chaudière coupée"]);
    expect(f.thens.map((t) => t.text)).toEqual(["Rallumer la chaudière", "M'alerter"]);
    expect(f.thens[1]!.title).toBe("Pièce à {value} °C");
  });

  it("bloc « si » au milieu des actions : « Si … », puis alors et sinon en retrait", () => {
    const f = flow({ ...base, trigger: { type: "time", at: "20:00", days: [1, 2, 3, 4, 5, 6, 7] }, actions: [
      { type: "scene", sceneId: "confort" },
      { type: "if", match: "all", conditions: [{ type: "mode", is: ["home"] }, { type: "sun", when: "night" }], then: [{ type: "power", deviceId: "plug-chaudiere", value: true }], else: [{ type: "notify", message: "x" }] },
    ] }, cat);
    expect(f.thens.map((t) => [t.depth, t.icon, t.text])).toEqual([
      [0, "scene", "Scène Confort"],
      [0, "if", "Si maison en Présent et il fait nuit"],
      [1, "power", "Rallumer la chaudière"],
      [0, "else", "Sinon"],
      [1, "bell", "M'alerter"],
    ]);
  });

  it("heures régulières : « toutes les 4 h », sinon la liste des heures", () => {
    const at = (h: string) => ({ type: "time" as const, at: h, days: [1, 2, 3, 4, 5, 6, 7] });
    const f = flow({ ...base, trigger: at("02:00"), extraTriggers: ["06:00", "10:00", "14:00", "18:00", "22:00"].map(at), actions: [{ type: "power", deviceId: "plug-chaudiere", value: false }] }, cat);
    expect(f.when).toHaveLength(1);
    expect(f.when[0]!.text).toBe("Toutes les 4 h");
    expect(f.when[0]!.chips.map((c) => c.label)).toEqual(["2 h", "6 h", "10 h", "14 h", "18 h", "22 h"]);
    expect(f.thens[0]!.text).toBe("Couper la chaudière");
    const g = flow({ ...base, trigger: { type: "time", at: "06:30", days: [1, 2, 3, 4, 5] }, extraTriggers: [{ type: "time", at: "18:00", days: [1, 2, 3, 4, 5] }], actions: [{ type: "scene", sceneId: "confort" }] }, cat);
    expect(g.when[0]!.text).toBe("En semaine");
    expect(g.when[0]!.chips.map((c) => c.label)).toEqual(["6 h 30", "18 h"]);
    expect(flow({ ...base, trigger: { type: "time", at: "06:30", days: [1, 2, 3, 4, 5] }, actions: [{ type: "scene", sceneId: "confort" }] }, cat).when[0]!.text).toBe("En semaine à 6 h 30");
    expect(g.thens[0]!.text).toBe("Scène Confort");
  });

  it("conditions regroupées par règle, état du moment", () => {
    const ge = (deviceId: string, value: number) => ({ type: "value" as const, deviceId, key: "temperature", op: ">=" as const, value });
    const a = { ...base, trigger: { type: "time" as const, at: "02:00", days: [1, 2, 3, 4, 5, 6, 7] }, conditions: [{ type: "mode" as const, is: ["frost" as const] }, ge("sonde-salon", 8), ge("trv-cuisine", 8), ge("trv-lucas", 9.5)], actions: [{ type: "power" as const, deviceId: "plug-chaudiere", value: false }] };
    const f = flow(a, cat);
    expect(f.ifs.map((i) => plain(i.text))).toEqual(["Maison en Hors-gel", "Température : au moins 8 °C partout", "Chambre Lucas : température au moins 9,5 °C"]);
    expect(f.ifs[1]!.chips.map((c) => c.label)).toEqual(["Salon", "Cuisine"]);
    const live: Live = { values: { "sonde-salon": { temperature: 17.3 }, "trv-cuisine": { temperature: 7.5 }, "trv-lucas": { temperature: 15.54 } }, mode: "frost" };
    expect(f.ifs.map((i) => itemOk(i, live))).toEqual([true, false, true]);
    expect(itemOk(f.ifs[1]!, { values: { "sonde-salon": { temperature: 17.3 } }, mode: "home" })).toBeNull(); // cuisine inconnue
    expect(itemOk(f.ifs[0]!, { values: {}, mode: "home" })).toBe(false);
    expect(itemOk(f.ifs[0]!, null)).toBeNull();
    expect(liveText(f.ifs[1]!.chips[0]!, live)).toBe("17,3°");
    expect(liveText(f.ifs[2]!.now!, live)).toBe("15,5°");
    expect(liveText(f.ifs[1]!.chips[1]!, { values: {} })).toBeNull();
  });

  it("dehors, état de la chaudière, radiateurs qui se suivent", () => {
    const f = flow({ ...base, trigger: below("outside", -3), actions: [{ type: "heat", deviceId: "trv-cuisine", setpoint: 17 }, { type: "heat", deviceId: "trv-lucas", setpoint: 17 }, { type: "wait", minutes: 5 }, { type: "heat", deviceId: "sonde-salon", setpoint: 17 }, { type: "mode", mode: "frost" }] }, cat);
    expect(plain(f.when[0]!.text)).toBe("Dehors, il fait moins de −3 °C");
    expect(f.when[0]!.now?.deviceId).toBe("outside");
    expect(f.thens.map((t) => plain(t.text))).toEqual(["2 radiateurs à 17 °C", "Attendre 5 min", "Salon à 17 °C", "Maison en Hors-gel"]);
    const g = flow({ ...base, trigger: { type: "state", deviceId: "boiler", key: "health", to: ["ignition-failures"] }, actions: [{ type: "notify", message: "x" }] }, cat);
    expect(g.when[0]).toMatchObject({ icon: "boiler", text: "Chaudière (brûleur) : état devient « allumages ratés »" });
  });

  it("tests de valeur", () => {
    expect(passes({ op: "<", value: 7 }, 6.9)).toBe(true);
    expect(passes({ op: ">=", value: 8 }, 8)).toBe(true);
    expect(passes({ op: "=", value: false }, false)).toBe(true);
    expect(passes({ op: "!=", value: "ok" }, "ko")).toBe(true);
    expect(passes({ op: "<", value: 7 }, undefined)).toBeNull();
    expect(passes({ op: "<", value: 7 }, "abc")).toBeNull();
  });
});

describe("scénarios : action « régler une lumière »", () => {
  const at = { type: "sun" as const, event: "sunset" as const, offset: 0, days: [1, 2, 3, 4, 5, 6, 7] };
  const acts = (actions: Automation["actions"]) => flow({ ...base, trigger: at, actions }, cat).thens.map((i) => [i.icon, plain(i.text), i.swatch]);
  it("couleur et luminosité, blanc, extinction, simple allumage", () => {
    expect(
      acts([
        { type: "light", deviceId: "lampadaire", brightness: 40, color: "#ff7a00" },
        { type: "light", deviceId: "lampadaire", brightness: 80, kelvin: 2700 },
        { type: "light", deviceId: "lampadaire", on: false },
        { type: "light", deviceId: "lampadaire" },
      ]),
    ).toEqual([
      ["light", "lampadaire : 40 % · orange", "#ff7a00"],
      ["light", "lampadaire : 80 % · blanc chaud", undefined],
      ["light", "Éteindre lampadaire", undefined],
      ["light", "lampadaire : allumer", undefined],
    ]);
  });
});

describe("scénarios : action « manœuvrer un volet »", () => {
  const at = { type: "sun" as const, event: "sunset" as const, offset: 0, days: [1, 2, 3, 4, 5, 6, 7] };
  it("fermer, ouvrir, mettre à une position (dite dans les deux sens)", () => {
    const thens = flow({ ...base, trigger: at, actions: [{ type: "cover", deviceId: "volet-salon", position: 0 }, { type: "cover", deviceId: "volet-salon", position: 100 }, { type: "cover", deviceId: "volet-salon", position: 30 }] }, cat).thens;
    expect(thens.map((i) => [i.icon, plain(i.text)])).toEqual([["cover", "Fermer volet-salon"], ["cover", "Ouvrir volet-salon"], ["cover", "Ouvrir volet-salon à 30 % (fermé à 70 %)"]]);
  });

  it("plusieurs volets d'un coup, ou tous", () => {
    const thens = flow({ ...base, trigger: at, actions: [{ type: "cover", deviceIds: ["volet-salon", "volet-cuisine", "volet-salon"], position: 0 }, { type: "cover", all: true, position: 100 }] }, cat).thens;
    expect(thens.map((i) => [i.icon, plain(i.text)])).toEqual([["cover", "Fermer 2 volets"], ["cover", "Ouvrir tous les volets"]]);
    expect(thens[0]!.chips).toHaveLength(2);
    expect(thens[1]!.chips).toEqual([]);
    const part = flow({ ...base, trigger: at, actions: [{ type: "cover", all: true, position: 20 }] }, cat).thens;
    expect(plain(part[0]!.text)).toBe("Ouvrir tous les volets à 20 % (fermés à 80 %)");
  });

  it("la pièce à côté du nom dans les listes d'appareils", () => {
    expect(sourceLabel({ name: "Volet roulant", room: "Cuisine" })).toBe("Volet roulant · Cuisine");
    expect(sourceLabel({ name: "Salon", room: "Salon" })).toBe("Salon");
  });
});
