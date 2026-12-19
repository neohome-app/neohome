import { describe, expect, it } from "vitest";
import { describeDump } from "../src/homekit/model.js";
import type { HapAccessory } from "../src/homekit/client.js";

const C = (iid: number, type: string, extra: object = {}) => ({ iid, type: `000000${type}-0000-1000-8000-0026BB765291`, ...extra });

describe("diagnostic HomeKit : vue brute d'un accessoire", () => {
  it("aplatit services et caractéristiques avec leur rôle, droits et bornes", () => {
    const acc: HapAccessory = {
      aid: 3,
      services: [
        { iid: 1, type: "0000003E-0000-1000-8000-0026BB765291", characteristics: [C(2, "23", { value: "Volet cuisine", perms: ["pr"], format: "string" })] },
        {
          iid: 10,
          type: "0000008C-0000-1000-8000-0026BB765291",
          characteristics: [
            C(11, "6D", { value: 100, perms: ["pr", "ev"], format: "uint8", minValue: 0, maxValue: 100, minStep: 1 }),
            C(12, "7C", { value: 100, perms: ["pr", "pw", "ev"], format: "uint8" }),
            C(13, "6F", { value: 0, perms: ["pr", "pw"], format: "uint8" }), // HoldPosition (stop) — si le pont l'expose
          ],
        },
      ],
    };
    const d = describeDump(acc);
    expect(d.aid).toBe(3);
    const cover = d.services.find((s) => s.type === "8C")!;
    expect(cover.label).toBe("volet");
    const pos = cover.characteristics.find((c) => c.type === "6D")!;
    expect(pos).toMatchObject({ label: "position actuelle", perms: ["pr", "ev"], value: 100, min: 0, max: 100, step: 1 });
    // La caractéristique « stop » (6F) est repérée avec son rôle et ses droits d'écriture.
    const hold = cover.characteristics.find((c) => c.type === "6F")!;
    expect(hold).toMatchObject({ label: "maintien / stop", perms: ["pr", "pw"] });
  });

  it("marque d'un « ? » un type inconnu plutôt que de le cacher", () => {
    const acc: HapAccessory = { aid: 1, services: [{ iid: 1, type: "000000AB-0000-1000-8000-0026BB765291", characteristics: [C(2, "CD", { value: 1 })] }] };
    const d = describeDump(acc);
    expect(d.services[0]!.label).toBe("?");
    expect(d.services[0]!.characteristics[0]!.label).toBe("?");
  });
});
