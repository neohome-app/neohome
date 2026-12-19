import { describe, expect, it } from "vitest";
import { countdown, localParts, when } from "../web/src/lib/heating.js";

const H = 3600e3;

describe("compte à rebours de l'arrivée", () => {
  it("s'écrit en jours, heures ou minutes selon ce qui reste", () => {
    expect(countdown(47 * H)).toBe("1 j 23 h");
    expect(countdown(48 * H)).toBe("2 j");
    expect(countdown(5 * H + 12 * 60e3)).toBe("5 h 12 min");
    expect(countdown(5 * H + 5 * 60e3)).toBe("5 h 05 min");
    expect(countdown(3 * H)).toBe("3 h");
    expect(countdown(12 * 60e3)).toBe("12 min");
    expect(countdown(20e3)).toBe("moins d'une minute");
    expect(countdown(-5000)).toBe("moins d'une minute");
  });

  it("rouvre le formulaire sur le jour et l'heure locaux de l'arrivée programmée", () => {
    const at = new Date(2026, 10, 20, 20, 0).getTime();
    expect(localParts(at)).toEqual({ date: "2026-11-20", time: "20:00" });
    // 23 h 30 : le jour local, pas celui de Greenwich.
    expect(localParts(new Date(2026, 10, 20, 23, 30).getTime()).date).toBe("2026-11-20");
    expect(localParts(new Date(2026, 10, 20, 0, 15).getTime()).date).toBe("2026-11-20");
  });

  it("nomme le jour, et donne la date quand l'arrivée est à plus de six jours", () => {
    const now = new Date(2026, 10, 18, 20, 46).getTime();
    expect(when(new Date(2026, 10, 18, 22, 0).getTime(), now)).toMatch(/^à 22:00$/);
    expect(when(new Date(2026, 10, 19, 20, 0).getTime(), now)).toMatch(/^demain à 20:00$/);
    expect(when(new Date(2026, 10, 20, 20, 0).getTime(), now)).toMatch(/^vendredi à 20:00$/);
    expect(when(new Date(2026, 10, 28, 20, 0).getTime(), now)).toMatch(/^le 28 novembre à 20:00$/);
  });
});
