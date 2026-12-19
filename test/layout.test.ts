import { describe, expect, it } from "vitest";
import { litSummary } from "../web/src/lib/glance.js";
import { arranged, balancedColumns, furnished, levelIdeas, levels } from "../web/src/lib/layout.js";
import { crossed, moved } from "../web/src/lib/sortable.js";
import type { Glance } from "../web/src/lib/types.js";

const room = (id: string, floor: string | null, devices = 1) => ({ id, floor, devices });

describe("niveaux et pièces à l'écran", () => {
  const rooms = [room("salon", "RDC"), room("cave", "Sous-sol"), room("cuisine", "RDC", 0), room("abri", null), room("grenier", "Combles", 0)];

  it("range les pièces par niveau, dans l'ordre des niveaux, les pièces sans niveau à la fin", () => {
    const l = levels(rooms, ["Sous-sol", "RDC", "Combles", "Étage"]);
    expect(l.map((x) => `${x.name}:${x.rooms.map((r) => r.id)}`)).toEqual(["Sous-sol:cave", "RDC:salon,cuisine", "Combles:grenier", "Étage:", ":abri"]);
  });

  it("retrouve les niveaux sur les pièces quand le serveur ne les donne pas", () => {
    expect(levels(rooms, undefined).map((x) => x.name)).toEqual(["RDC", "Sous-sol", "Combles", ""]);
  });

  it("ne montre à l'accueil ni les pièces sans appareil, ni les niveaux alors vides", () => {
    const shown = furnished(levels(rooms, ["Sous-sol", "RDC", "Combles", "Étage"]));
    expect(shown.map((x) => `${x.name}:${x.rooms.map((r) => r.id)}`)).toEqual(["Sous-sol:cave", "RDC:salon", ":abri"]);
  });

  it("ne déplace que ce qu'on a rangé : le reste garde sa place", () => {
    const names = ["Sous-sol", "RDC", "Vide", "Étage"];
    // « Vide » n'est pas à l'écran : on échange Sous-sol et Étage, il ne bouge pas.
    expect(arranged(names, ["Étage", "RDC", "Sous-sol"], (n) => n)).toEqual(["Étage", "RDC", "Vide", "Sous-sol"]);
    expect(arranged(names, null, (n) => n)).toBe(names);
    expect(arranged(names, ["Inconnu", "RDC"], (n) => n)).toEqual(names);
  });

  it("propose des noms de niveaux, sans ceux déjà pris", () => {
    expect(levelIdeas(["sous-sol", "COMBLES"])).toEqual(["Rez-de-chaussée", "1er étage", "2e étage", "Extérieur"]);
  });
});

describe("des blocs qui forment un rectangle", () => {
  it("équilibre les lignes plutôt que de laisser un bloc seul en bas", () => {
    // Page à 3 colonnes possibles (970 px, blocs de 290 px au moins)
    expect(balancedColumns(3, 970, 290, 14)).toBe(3);
    expect(balancedColumns(4, 970, 290, 14)).toBe(2); // 2 + 2, pas 3 + 1
    expect(balancedColumns(5, 970, 290, 14)).toBe(3); // 3 + 2
    expect(balancedColumns(7, 1400, 290, 14)).toBe(4); // 4 + 3
  });

  it("une seule colonne sur un téléphone, et jamais zéro", () => {
    expect(balancedColumns(4, 358, 290, 14)).toBe(1);
    expect(balancedColumns(0, 970, 290, 14)).toBe(1);
    expect(balancedColumns(3, 0, 290, 14)).toBe(1);
  });
});

describe("glisser pour ranger", () => {
  it("met l'élément à la place de la cible", () => {
    expect(moved(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moved(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(moved(["a", "b"], "a", "x")).toEqual(["a", "b"]);
  });

  it("échange deux cartes de même taille dès qu'on est dessus", () => {
    const card = (left: number, top: number) => ({ left, top, width: 200, height: 150 });
    expect(crossed(card(0, 0), card(212, 0), true, 215, 10)).toBe(true);
  });

  it("attend le milieu d'un grand niveau avant de passer dessous, et ne revient pas en arrière", () => {
    const small = { left: 0, top: 0, width: 600, height: 200 };
    const big = { left: 0, top: 220, width: 600, height: 800 };
    expect(crossed(small, big, true, 50, 300)).toBe(false);
    expect(crossed(small, big, true, 50, 640)).toBe(true);
    // Après l'échange, le grand est au-dessus : le doigt, resté plus bas que son milieu, ne le fait pas redescendre.
    expect(crossed({ ...small, top: 820 }, { ...big, top: 0 }, false, 50, 640)).toBe(false);
  });
});

describe("ce qui est allumé dans une pièce", () => {
  const g = (icon: Glance["icon"], on: boolean | null, more: Partial<Glance> = {}): Glance => ({ id: icon + String(on), name: "x", icon, on, offline: false, toggle: true, text: "", ...more });

  it("compte les lumières et les prises", () => {
    expect(litSummary([g("light", true), g("plug", true), g("plug", false)])).toBe("1 lumière et 1 prise allumées");
    expect(litSummary([g("light", true)])).toBe("1 lumière allumée");
    expect(litSummary([g("light", false), g("plug", false)])).toBe("Tout est éteint");
  });

  it("ne compte ni la prise de la chaudière, ni ce qui ne répond plus", () => {
    expect(litSummary([g("plug", true, { steady: true }), g("camera", true)])).toBeNull();
    expect(litSummary([g("light", true, { offline: true }), g("plug", false)])).toBe("Tout est éteint");
  });
});

describe("axe du temps des courbes", () => {
  it("couvre toute la période choisie, même avec dix minutes de relevés", async () => {
    const { timeWindow, startsLate, RANGE_MS } = await import("../web/src/lib/range.js");
    const now = Date.UTC(2026, 11, 9, 18, 6);
    expect(timeWindow("24h", now)).toEqual({ min: now - 24 * 3_600_000, max: now });
    expect(timeWindow("7d", now)).toEqual({ min: now - 7 * 86_400_000, max: now });
    expect(timeWindow("30d", now)).toEqual({ min: now - 30 * 86_400_000, max: now });
    expect(timeWindow("inconnue", now)).toEqual({});
    expect(Object.keys(RANGE_MS)).toEqual(["6h", "24h", "7d", "30d"]);
    // Relevés depuis six minutes : on le dit, quelle que soit la période.
    const recent: Array<[number, number]> = [[now - 6 * 60_000, 45.7], [now, 50.1]];
    for (const r of ["24h", "7d", "30d"]) expect(startsLate(recent, r, now)).toBe(now - 6 * 60_000);
    // Relevés qui couvrent la période : rien à dire.
    expect(startsLate([[now - 23 * 3_600_000, 1], [now, 2]], "24h", now)).toBeNull();
    expect(startsLate([[now - 23 * 3_600_000, 1], [now, 2]], "7d", now)).toBe(now - 23 * 3_600_000);
    expect(startsLate([], "24h", now)).toBeNull();
  });
});
