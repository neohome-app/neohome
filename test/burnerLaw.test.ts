import { describe, expect, it } from "vitest";
import { burnerHours, learnBurnerLaw } from "../src/energy/burnerLaw.js";

const H = 3600e3;
// Minuit à Paris le 20/11/2026 (UTC+1).
const T0 = Date.parse("2026-11-19T23:00:00Z");

/** Maison simulée : la nuit vannes fermées (veille), le jour maintien à 20 °C. */
function house(days: number, opts: { standby: number; perDegree: number; outside: (hour: number) => number; flame?: number }) {
  const flame = opts.flame ?? 2.8;
  const burner: Array<[number, number]> = [];
  const outside: Array<[number, number]> = [];
  const inside: Array<[number, number]> = [];
  for (let k = 0; k < days * 24; k++) {
    const t = T0 + k * H;
    const local = k % 24;
    const o = opts.outside(k);
    outside.push([t, o], [t + 30 * 60e3, o]);
    const night = local < 6;
    // La nuit la pièce baisse de 0,3 °C par heure, le jour elle reste à 20.
    inside.push([t + 10 * 60e3, night ? 20 - 0.3 * local : 20], [t + 50 * 60e3, night ? 20 - 0.3 * local - 0.2 : 20]);
    const minutes = night ? opts.standby : opts.standby + opts.perDegree * (20 - o);
    const n = Math.max(1, Math.round(minutes / flame));
    for (let i = 0; i < n; i++) {
      const s = t + (i * 60 * 60e3) / n;
      burner.push([s, 1], [s + (minutes / n) * 60e3, 0]);
    }
  }
  return { burner, outside, inside };
}

describe("loi du brûleur", () => {
  it("compte minutes et allumages heure par heure, à cheval sur deux heures", () => {
    const { minutes, ignitions } = burnerHours([[T0 + 55 * 60e3, 1], [T0 + 65 * 60e3, 0], [T0 + 2 * H, 1], [T0 + 2 * H + 3 * 60e3, 0]], T0, T0 + 3 * H);
    expect(minutes.map((m) => Math.round(m))).toEqual([5, 5, 3]);
    expect(ignitions).toEqual([1, 0, 1]);
  });

  it("retrouve la veille et la pente sur une maison simulée", () => {
    // Dehors entre 3 et 9 °C selon l'heure.
    const h = house(3, { standby: 5.7, perDegree: 0.77, outside: (k) => 6 + 3 * Math.sin((k / 24) * 2 * Math.PI) });
    const law = learnBurnerLaw({ ...h, from: T0, to: T0 + 3 * 24 * H, comfort: 20 })!;
    expect(law).not.toBeNull();
    expect(law.standby.measured).toBe(true);
    expect(law.standby.minPerHour).toBeCloseTo(5.7, 0);
    expect(law.perDegree).toBeGreaterThan(0.6);
    expect(law.perDegree).toBeLessThan(0.95);
    expect(law.flameMin).toBeGreaterThan(2);
    expect(law.flameMin).toBeLessThan(3.5);
    const at5 = law.table.find((r) => r.outside === 5)!;
    expect(at5.minPerHour).toBeGreaterThan(14);
    expect(at5.minPerHour).toBeLessThan(20);
    expect(Math.abs(at5.ignitionsPerHour - at5.minPerHour / law.flameMin)).toBeLessThan(0.2);
    // -5 °C n'a jamais été vu : extrapolé.
    expect(law.table.find((r) => r.outside === -5)!.extrapolated).toBe(true);
    expect(at5.extrapolated).toBe(false);
  });

  it("jamais sous la veille, même par temps doux", () => {
    const h = house(2, { standby: 6, perDegree: 0, outside: () => 12 });
    const law = learnBurnerLaw({ ...h, from: T0, to: T0 + 2 * 24 * H, comfort: 20 })!;
    expect(law.perDegree).toBe(0);
    expect(law.table.every((r) => r.minPerHour >= 5.9)).toBe(true);
  });

  it("trop peu de mesures : pas de loi", () => {
    const h = house(1, { standby: 5, perDegree: 1, outside: () => 5 });
    expect(learnBurnerLaw({ ...h, from: T0, to: T0 + 20 * H, comfort: 20 })).toBeNull();
  });
});
