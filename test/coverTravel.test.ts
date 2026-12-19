import { describe, expect, it } from "vitest";
import { coverMotion, coverShape, coverSizes, coverTravel, SHAPE_HEIGHT } from "../src/covers/travel.js";

const S = 1000;
const T0 = Date.UTC(2026, 11, 13, 11, 0);

describe("course d'un volet, d'après ce qu'il a dit", () => {
  it("temps de course mesuré entre l'ordre et l'arrivée, ramené à une course complète", () => {
    // Porte-fenêtre : 0 → 100 en 44 s, 100 → 0 en 46 s, puis 0 → 50 en 23 s (46 s pour une course complète).
    const target: Array<[number, number]> = [
      [T0, 100],
      [T0 + 100 * S, 0],
      [T0 + 200 * S, 50],
    ];
    const position: Array<[number, number]> = [
      [T0 - 60 * S, 0],
      [T0 + 44 * S, 100],
      [T0 + 146 * S, 0],
      [T0 + 223 * S, 50],
    ];
    expect(coverTravel(position, target)).toEqual({ travelS: 46, live: false });
  });

  it("ordre et arrivée annoncés d'un coup (télécommande) : pas un temps de course", () => {
    expect(coverTravel([[T0 - S, 100], [T0, 0]], [[T0, 0]])).toEqual({ travelS: null, live: false });
  });

  it("positions de passage reçues : le volet est suivi en direct", () => {
    const target: Array<[number, number]> = [[T0, 0]];
    const position: Array<[number, number]> = [
      [T0 - S, 100],
      [T0 + 2 * S, 92],
      [T0 + 4 * S, 84],
      [T0 + 6 * S, 76],
      [T0 + 25 * S, 0],
    ];
    expect(coverTravel(position, target)).toEqual({ travelS: 25, live: true });
  });

  it("forme : choisie, sinon devinée d'après le nom et la pièce", () => {
    expect(coverShape("Volet Porte-fenêtre", "cuisine")).toBe("door");
    expect(coverShape("Volet baie vitrée", "salon")).toBe("door");
    expect(coverShape("Volet roulant", "wc")).toBe("small");
    expect(coverShape("Volet des toilettes", "rez-de-chaussee")).toBe("small");
    expect(coverShape("Volet fenêtre évier", "cuisine")).toBe("window");
    expect(coverShape("Volet roulant", "chambre", "door")).toBe("door");
  });

  it("en mouvement : ce que le volet annonce, sinon un ordre récent pas encore atteint", () => {
    const now = T0 + 10 * S;
    expect(coverMotion({ moving: "closing", position: 80, positionTarget: 0 }, {}, now)).toBe("closing");
    expect(coverMotion({ moving: "stopped", position: 80, positionTarget: 0 }, { positionTarget: T0 }, now)).toBe("closing");
    expect(coverMotion({ moving: "stopped", position: 20, positionTarget: 100 }, { positionTarget: T0 }, now)).toBe("opening");
    // Ordre vieux de plus de 2 minutes et jamais atteint : il ne bouge plus.
    expect(coverMotion({ moving: "stopped", position: 80, positionTarget: 0 }, { positionTarget: T0 }, T0 + 200 * S)).toBeNull();
    expect(coverMotion({ moving: "stopped", position: 0, positionTarget: 0 }, { positionTarget: T0 }, now)).toBeNull();
  });
});

describe("hauteur de chaque volet, d'après son temps de course", () => {
  const base = { opening: undefined, coverLike: undefined };
  const covers = [
    { ...base, id: "pf", name: "Volet Porte-fenêtre", room: "cuisine", travelS: 45 },
    { ...base, id: "evier", name: "Volet fenêtre evier", room: "cuisine", travelS: 31 },
    { ...base, id: "jade", name: "Volet roulant", room: "chambre-jade", travelS: 30 },
    { ...base, id: "wc", name: "Volet roulant", room: "rez-de-chaussee", travelS: 12 },
    { ...base, id: "grand", name: "Volet roulant", room: "salon", travelS: 44 },
    // Moteur saccadé, à reprendre en SAV : dessiné comme celui de Jade.
    { ...base, id: "buanderie", name: "Volet roulant", room: "buanderie", travelS: 41, coverLike: "jade" },
    { ...base, id: "neuf", name: "Volet roulant", room: "bureau", travelS: null },
    { ...base, id: "choisi", name: "Volet roulant", room: "chambre", travelS: 30, opening: "small" as const },
  ];
  const s = coverSizes(covers);

  it("plus la course est longue, plus la fenêtre est haute", () => {
    expect(s.get("pf")).toEqual({ shape: "door", heightPct: 100, from: "name" });
    expect(s.get("grand")).toMatchObject({ shape: "door", heightPct: 98, from: "measured" });
    expect(s.get("evier")).toMatchObject({ shape: "window", heightPct: 69, from: "measured" });
    expect(s.get("wc")).toMatchObject({ shape: "small", heightPct: 27, from: "measured" });
  });

  it("un volet peut prendre la taille d'un autre, et ne compte pas dans la référence", () => {
    expect(s.get("buanderie")).toEqual({ ...s.get("jade")!, from: "like" });
  });

  it("forme choisie d'abord ; sans mesure, fenêtre", () => {
    expect(s.get("choisi")).toEqual({ shape: "small", heightPct: SHAPE_HEIGHT.small, from: "set" });
    expect(s.get("neuf")).toEqual({ shape: "window", heightPct: SHAPE_HEIGHT.window, from: "default" });
  });
});
