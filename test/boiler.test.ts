import { describe, expect, it } from "vitest";
import { analyze, calibrate, cycles, timeline } from "../src/energy/boiler.js";

const MIN = 60_000;
const NOW = Date.UTC(2026, 9, 28, 7, 30);

/** Cycles relevés sur la vraie prise : allumage ~1 min, flamme ~3 min, veille ~3 min. */
function realCycles(hours: number, end = NOW): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  let t = end - hours * 3600e3;
  while (t < end) {
    pts.push([t, 410 + Math.round(Math.random() * 150)]);
    pts.push([t + 1 * MIN, 205]);
    pts.push([t + 4 * MIN, 63]);
    t += 7 * MIN;
  }
  return pts;
}

describe("chaudière : déduire le brûleur de la puissance", () => {
  it("retrouve les trois niveaux (veille, flamme, allumage)", () => {
    const t = calibrate(realCycles(24));
    expect(t.calibrated).toBe(true);
    expect(t.levels.standby).toBeGreaterThan(55);
    expect(t.levels.standby).toBeLessThan(75);
    expect(t.levels.burn).toBeGreaterThan(180);
    expect(t.levels.burn).toBeLessThan(260);
    expect(t.burnMin).toBeGreaterThan(t.levels.standby);
    expect(t.burnMin).toBeLessThan(t.levels.burn);
  });

  it("compte les cycles et voit les cycles courts", () => {
    const pts = realCycles(6);
    const r = analyze({ points: pts, plugOn: true, demand: true, now: NOW + 30_000 });
    expect(r.lastHour.cycles).toBeGreaterThanOrEqual(8);
    expect(r.today.avgCycleMinutes).toBeCloseTo(4, 0);
    expect(r.health).toBe("short-cycling");
    expect(r.detail).toMatch(/Cycles courts/);
  });

  it("brûleur en marche / en veille selon la dernière mesure", () => {
    const pts: Array<[number, number]> = [...realCycles(2, NOW - 10 * MIN), [NOW - 2 * MIN, 205]];
    expect(analyze({ points: pts, plugOn: true, demand: true, now: NOW }).burnerOn).toBe(true);
    pts.push([NOW - MIN, 63]);
    const r = analyze({ points: pts, plugOn: true, demand: false, now: NOW });
    expect(r.burnerOn).toBe(false);
    expect(r.headline).toBe("Brûleur en veille");
  });

  it("signale un brûleur qui ne démarre plus alors que la maison a froid", () => {
    const pts: Array<[number, number]> = [...realCycles(3, NOW - 2 * 3600e3), [NOW - 2 * 3600e3, 63]];
    const r = analyze({ points: pts, plugOn: true, demand: true, now: NOW });
    expect(r.health).toBe("no-heat");
    expect(r.detail).toMatch(/n'a pas tourné depuis 2 h/);
    // Sans demande de chaleur, une chaudière au repos est normale.
    expect(analyze({ points: pts, plugOn: true, demand: false, now: NOW }).health).toBe("ok");
  });

  it("repère les allumages ratés (pointe sans flamme)", () => {
    const pts: Array<[number, number]> = [...realCycles(5, NOW - 3600e3)];
    for (let i = 0; i < 4; i++) {
      const t = NOW - 50 * MIN + i * 12 * MIN;
      pts.push([t, 450], [t + MIN, 63]);
    }
    const r = analyze({ points: pts, plugOn: true, demand: true, now: NOW });
    expect(r.health).toBe("ignition-failures");
    const segs = timeline(pts, NOW - 3600e3, NOW, r.thresholds);
    expect(cycles(segs).failedIgnitions.length).toBe(4);
  });

  it("prise coupée", () => {
    const r = analyze({ points: [[NOW - MIN, 0]], plugOn: false, demand: true, now: NOW });
    expect(r).toMatchObject({ phase: "off", health: "off", headline: "Prise coupée" });
  });
});
