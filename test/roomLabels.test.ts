import { describe, expect, it } from "vitest";
import { roomLabels } from "../src/registry/roomLabels.js";

describe("noms de pièces distincts", () => {
  it("deux pièces au même nom sur deux étages : l'étage les distingue", () => {
    const l = roomLabels([
      { id: "salle-de-bains", name: "Salle de bains", floor: "Rez-de-chaussée" },
      { id: "salle-de-bains-2", name: "Salle de bains", floor: "1er étage" },
      { id: "salon", name: "Salon", floor: "Rez-de-chaussée" },
    ]);
    expect(l.get("salle-de-bains")).toBe("Salle de bains · Rez-de-chaussée");
    expect(l.get("salle-de-bains-2")).toBe("Salle de bains · 1er étage");
    expect(l.get("salon")).toBe("Salon");
  });

  it("même étage ou sans étage : un numéro", () => {
    const l = roomLabels([
      { id: "sdb", name: "Salle de bains", floor: null, sort: 1 },
      { id: "sdb-2", name: "salle de bains", floor: null, sort: 2 },
    ]);
    expect([l.get("sdb"), l.get("sdb-2")]).toEqual(["Salle de bains", "salle de bains 2"]);
  });
});
