import { describe, expect, it } from "vitest";
import { LINKY_DEVICE } from "../src/energy/linky.js";
import { defaultSettings, inSlots, simulate, TariffService } from "../src/energy/tariffs.js";
import { Store } from "../src/store/db.js";

const DAY = 864e5;
const now = Date.parse("2026-10-28T10:00:00Z");
const noon = (d: number) => Date.parse(new Date(now - d * DAY).toISOString().slice(0, 10) + "T12:00:00Z");

/** 10 kWh/jour pendant n jours ; courbe : 1 kW constant (donc 1/3 de l'énergie entre 22 h et 6 h). */
function data(n: number) {
  const daily = Array.from({ length: n }, (_, i) => [noon(n - i), 10_000] as [number, number]);
  const curve: Array<[number, number]> = [];
  const start = Date.parse("2026-10-20T00:00:00Z");
  for (let k = 1; k <= 7 * 48; k++) curve.push([start + k * 1800e3, 1000]);
  return { daily, curve };
}

describe("simulation des contrats", () => {
  it("plages horaires qui passent minuit", () => {
    expect(inSlots(23 * 60, [["22:00", "06:00"]])).toBe(true);
    expect(inSlots(5 * 60 + 59, [["22:00", "06:00"]])).toBe(true);
    expect(inSlots(6 * 60, [["22:00", "06:00"]])).toBe(false);
    expect(inSlots(13 * 60, [["01:00", "07:00"], ["12:30", "14:30"]])).toBe(true);
  });

  it("Base / HP-HC / Tempo sur un an de données", () => {
    const { daily, curve } = data(365);
    const colors: Record<string, 1 | 2 | 3> = {};
    daily.forEach(([t], i) => (colors[new Date(t).toISOString().slice(0, 10)] = i < 22 ? 3 : i < 65 ? 2 : 1));
    const s = simulate({ daily, curve, colors, settings: defaultSettings(6), now });
    expect(s.ready).toBe(true);
    expect(s.basis).toMatchObject({ days: 365, kWh: 3650, annualized: false });
    expect(s.shares.hc).toBeCloseTo(1 / 3, 2);
    expect(s.tempoDays).toEqual({ 1: 300, 2: 43, 3: 22, unknown: 0 });
    // Base : 3650 kWh × 0,2001 + 190,35
    expect(s.now.base.total).toBeCloseTo(3650 * 0.2001 + 190.35, 1);
    // HP/HC : 1/3 à 0,1589, 2/3 à 0,2142
    expect(s.now.hc.energyCost).toBeCloseTo(3650 * (0.1589 / 3 + (0.2142 * 2) / 3), 0);
    expect(s.withEv).toBeNull();
  });

  it("avec la voiture, chargée la nuit", () => {
    const { daily, curve } = data(365);
    const st = defaultSettings(9);
    st.ev = { enabled: true, kmPerYear: 10000, kWhPer100: 18 };
    const s = simulate({ daily, curve, colors: {}, settings: st, now });
    expect(s.withEv!.kWh).toBe(1800);
    expect(s.withEv!.base.total - s.now.base.total).toBeCloseTo(1800 * 0.1985, 0);
    expect(s.withEv!.hc.total - s.now.hc.total).toBeCloseTo(1800 * 0.1589, 0);
  });

  it("moins d'un an : ramené à l'année et signalé ; trop peu de données : pas de verdict", () => {
    const { daily, curve } = data(73);
    const s = simulate({ daily, curve, colors: {}, settings: defaultSettings(), now });
    expect(s.basis).toMatchObject({ annualized: true, kWh: 3650 });
    expect(simulate({ daily: daily.slice(0, 3), curve, colors: {}, settings: defaultSettings(), now }).ready).toBe(false);
  });

  it("couleurs Tempo : saison en cours et précédente, mises en cache", async () => {
    const store = new Store(":memory:");
    const urls: string[] = [];
    const svc = new TariffService(store, async (u) => (urls.push(u), { ok: true, json: async () => [{ dateJour: "2026-01-15", codeJour: 3 }, { dateJour: "2026-01-16", codeJour: 9 }] }), () => now);
    expect(await svc.refreshColors()).toBe(1);
    expect(urls).toEqual(["https://www.api-couleur-tempo.fr/api/joursTempo?periode=2025-2026", "https://www.api-couleur-tempo.fr/api/joursTempo?periode=2026-2027"]);
    await svc.refreshColors();
    expect(urls).toHaveLength(2);
    store.upsertHistory(LINKY_DEVICE, "dailyWh", data(30).daily);
    expect(svc.simulate().basis.days).toBe(30);
  });
});

describe("heures creuses par saison", () => {
  const st = {
    hc: [["23:34", "04:34"], ["14:34", "17:34"]] as Array<[string, string]>,
    hcWinter: [["00:34", "06:34"], ["13:34", "15:34"]] as Array<[string, string]>,
  };
  // Heure de Paris : UTC+1 en hiver, UTC+2 en été
  it("saison haute (novembre → mars) : 0 h 34 - 6 h 34 et 13 h 34 - 15 h 34", async () => {
    const { isOffPeak, isHighSeason } = await import("../src/energy/tariffs.js");
    expect(isHighSeason(Date.parse("2026-11-01T10:00:00Z"))).toBe(true);
    expect(isHighSeason(Date.parse("2027-03-31T10:00:00Z"))).toBe(true);
    expect(isOffPeak(st, Date.parse("2026-12-10T05:00:00Z"))).toBe(true); // 6 h 00
    expect(isOffPeak(st, Date.parse("2026-12-10T05:40:00Z"))).toBe(false); // 6 h 40
    expect(isOffPeak(st, Date.parse("2026-12-10T13:00:00Z"))).toBe(true); // 14 h 00
    expect(isOffPeak(st, Date.parse("2026-12-10T22:40:00Z"))).toBe(false); // 23 h 40 : creuse en été seulement
  });
  it("saison basse (avril → octobre) : 23 h 34 - 4 h 34 et 14 h 34 - 17 h 34", async () => {
    const { isOffPeak, isHighSeason } = await import("../src/energy/tariffs.js");
    expect(isHighSeason(Date.parse("2027-04-01T10:00:00Z"))).toBe(false);
    expect(isOffPeak(st, Date.parse("2027-06-10T21:40:00Z"))).toBe(true); // 23 h 40
    expect(isOffPeak(st, Date.parse("2027-06-10T03:00:00Z"))).toBe(false); // 5 h 00
    expect(isOffPeak(st, Date.parse("2027-06-10T13:00:00Z"))).toBe(true); // 15 h 00
  });
  it("sans plages d'hiver, les mêmes plages toute l'année", async () => {
    const { isOffPeak } = await import("../src/energy/tariffs.js");
    expect(isOffPeak({ hc: [["22:00", "06:00"]] }, Date.parse("2026-12-10T22:30:00Z"))).toBe(true);
  });
});
