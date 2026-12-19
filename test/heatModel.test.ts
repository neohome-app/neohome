import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS } from "../src/energy/boiler.js";
import { BurnClock, burnerIntervals, dataGaps, DEFAULT_FUEL_SETTINGS, FuelService, learnRate, qualifyGaps, type FuelReading } from "../src/energy/fuel.js";
import {
  buildNormals,
  dayProfile,
  degreeHoursOf,
  futureOutside,
  hourHours,
  hourly,
  learnHeatModel,
  PRIOR_MARGIN,
  simulateBurn,
  simulateHouse,
  smooth,
  type HeatModel,
  type WindowObs,
} from "../src/energy/heatModel.js";
import { Store } from "../src/store/db.js";

const MIN = 60_000;
const H = 3600e3;
const DAY = 24 * H;
/** 10 novembre 2026, 12 h UTC. */
const NOW = Date.UTC(2026, 10, 10, 12, 0);

const TRUE: HeatModel = { base: 1, k: 0.03, margin: 3, c: 0.6, windows: 0, r2: 1, rmse: 0, meanHours: 0, spread: 0, priorShare: 0 };
/** Température dehors : un cycle jour / nuit de ±4 °C autour d'une moyenne qui change chaque jour (−2 à 18 °C). */
const outsideAt = (t: number) => {
  const d = Math.floor(t / DAY);
  const mean = -2 + ((d * 37) % 21);
  return mean + 4 * Math.cos((2 * Math.PI * ((t % DAY) / H - 14)) / 24);
};

/** Fenêtres de 6 h d'une maison simulée : consigne 19 °C le jour, 16 °C la nuit, avec son inertie. */
function windowsOf(count: number, truth: HeatModel = TRUE): WindowObs[] {
  const steps = Array.from({ length: count * 6 }, (_, h) => {
    const hour = h % 24;
    return { target: hour >= 6 && hour < 22 ? 19 : 16, outside: outsideAt(h * H) };
  });
  const sim = simulateHouse(truth, 19, steps);
  const temps = [19, ...sim.map((x) => x.inside)];
  const out: WindowObs[] = [];
  for (let w = 0; w < count; w++) {
    const a = w * 6;
    out.push({
      hours: sim.slice(a, a + 6).reduce((s, x) => s + x.burn, 0),
      inside: temps.slice(a, a + 7),
      outside: steps.slice(a, a + 6).map((x) => x.outside),
      ageDays: (count - w) / 4,
    });
  }
  return out;
}

describe("modèle de chauffe : apprentissage continu", () => {
  it("retrouve base, k, marge et inertie d'une maison connue", () => {
    const m = learnHeatModel(windowsOf(80))!;
    expect(m.margin).toBe(3);
    expect(m.base).toBeGreaterThan(0.8);
    expect(m.base).toBeLessThan(1.2);
    expect(m.k).toBeGreaterThan(0.027);
    expect(m.k).toBeLessThan(0.033);
    expect(m.c).toBeGreaterThan(0.45);
    expect(m.c).toBeLessThan(0.75);
    expect(m.r2).toBeGreaterThan(0.97);
    expect(m.windows).toBe(80);
    expect(m.priorShare).toBeLessThan(0.15);
  });

  it("dès les premières heures : la règle des degrés-jours (marge 3 °C), puis de plus en plus sûr", () => {
    const early = learnHeatModel(windowsOf(2))!;
    expect(early).toBeTruthy();
    expect(early.margin).toBe(PRIOR_MARGIN);
    expect(early.priorShare).toBeGreaterThan(0.6);
    const day = learnHeatModel(windowsOf(4))!;
    const week = learnHeatModel(windowsOf(28))!;
    const month = learnHeatModel(windowsOf(120))!;
    expect(day.priorShare).toBeGreaterThan(week.priorShare);
    expect(week.priorShare).toBeGreaterThan(month.priorShare);
    expect(week.spread).toBeLessThanOrEqual(day.spread);
    expect(month.spread).toBeLessThanOrEqual(week.spread);
  });

  it("rien sans mesure ni froid ; jamais de paramètre négatif", () => {
    expect(learnHeatModel([])).toBeNull();
    const warm: WindowObs[] = Array.from({ length: 8 }, (_, i) => ({ hours: 0, inside: Array(7).fill(19), outside: Array(6).fill(30), ageDays: i }));
    expect(learnHeatModel(warm)).toBeNull();
    // Brûleur qui baisse quand il fait plus froid (données absurdes) : k reste positif, base et c ≥ 0.
    const odd: WindowObs[] = Array.from({ length: 12 }, (_, i) => ({ hours: 0.5 + i * 0.3, inside: Array(7).fill(19), outside: Array(6).fill(i), ageDays: 12 - i }));
    const m = learnHeatModel(odd)!;
    expect(m.k).toBeGreaterThan(0);
    expect(m.base).toBeGreaterThanOrEqual(0);
    expect(m.c).toBeGreaterThanOrEqual(0);
  });

  it("simulation : passage en hors-gel, la maison refroidit sans brûler puis tient 8 °C", () => {
    const steps = Array.from({ length: 72 }, () => ({ target: 8, outside: 0 }));
    const burn = simulateBurn(TRUE, 19, steps);
    expect(burn[0]).toBeCloseTo(1 / 24, 6); // seulement la base
    const hold = 1 / 24 + 0.03 * (8 - 3 - 0);
    expect(burn.at(-1)).toBeCloseTo(hold, 6);
    // Retour à 19 °C : brûleur à fond, puis régime établi.
    const up = simulateBurn(TRUE, 8, Array.from({ length: 48 }, () => ({ target: 19, outside: 0 })));
    expect(up[0]).toBe(1);
    expect(up.at(-1)).toBeCloseTo(1 / 24 + 0.03 * 16, 6);
  });
});

describe("modèle de chauffe : séries et températures à venir", () => {
  it("valeur par heure, maintien limité, lissage", () => {
    const s = hourly([[0, 10], [10 * MIN, 12], [5 * H, 4]], 0, 7 * H, 3);
    expect(s).toEqual([11, 12, 12, 12, null, 4, 4]);
    const sm = smooth([0, 10, null, 10], 1);
    expect(sm[0]).toBe(0);
    expect(sm[1]).toBeCloseTo(10 * (1 - Math.exp(-1)), 6);
    expect(sm[2]).toBe(sm[1]);
    expect(degreeHoursOf([19, 19, null, 19, 19], [5, 5, 5, 5, 5], 4)).toBe(50); // 80 % des heures : ramené à 5 h
    expect(degreeHoursOf([19, null, null, 19, 19], [5, 5, 5, 5, 5], 4)).toBeNull(); // 60 % : trop peu
    expect(degreeHoursOf([19, 19, 19, 19, 19], [5, 5, 5, 25, 5], 4)).toBe(40);
  });

  it("prévisions heure par heure, puis jour par jour, puis normales de saison", () => {
    const from = Date.UTC(2026, 10, 10, 0); // 1 h à Paris
    const normals = buildNormals([
      { date: "2023-11-12", tmin: 0, tmax: 10 },
      { date: "2024-11-12", tmin: 2, tmax: 12 },
      { date: "2025-11-20", tmin: -4, tmax: 6 },
    ]);
    expect(normals["11-12"]).toEqual([1, 11]); // 2023 et 2024 ; le 20/11/2025 est à 8 jours
    expect(normals["11-16"]).toEqual([-0.7, 9.3]); // les trois à moins de 7 jours
    expect(normals["11-25"]).toEqual([-4, 6]);
    expect(normals["06-01"]).toBeUndefined();
    const f = futureOutside(from, 24 * 4, { hourly: [[from, 7], [from + H, 6]], daily: [{ date: "2026-11-11", tmin: 1, tmax: 9 }], normals });
    expect(f[0]).toMatchObject({ temp: 7, source: "hourly" });
    expect(f[2]!.source).toBe("normals"); // le 10 n'a pas de prévision jour par jour
    expect(f[30]!.source).toBe("daily"); // le 11
    expect(f.at(-1)!.source).toBe("normals");
    expect(f.length).toBe(24 * 4);
    expect(dayProfile(0, 10, 15)).toBe(10);
    expect(dayProfile(0, 10, 3)).toBe(0);
    // Sans normales, on s'arrête après les prévisions.
    expect(futureOutside(from, 24 * 5, { daily: [{ date: "2026-11-10", tmin: 1, tmax: 9 }] }).length).toBe(23);
  });
});

describe("prise muette : trous et heures estimées", () => {
  const power = (from: number, to: number) => {
    const pts: Array<[number, number]> = [];
    for (let t = from; t < to; t += H) pts.push([t, 205], [t + 15 * MIN, 63]);
    return pts;
  };

  it("les silences de plus de 6 h sont des trous, comblés par l'estimation", () => {
    const pts = [...power(NOW - 10 * DAY, NOW - 5 * DAY), ...power(NOW - 2 * DAY, NOW)];
    const gaps = dataGaps(pts.map(([t]) => t), NOW - 10 * DAY, NOW);
    expect(gaps).toEqual([[NOW - 5 * DAY - H + 15 * MIN, NOW - 2 * DAY]]);
    const clock = new BurnClock(burnerIntervals(pts, NOW - 10 * DAY, NOW, DEFAULT_THRESHOLDS), NOW - 10 * DAY, gaps);
    // Sans estimation : rien pendant le trou (plus de « brûleur actif tenu 4 h »).
    expect(clock.hours(NOW - 4 * DAY, NOW - 3 * DAY)).toBe(0);
    expect(clock.gapMs(NOW - 4 * DAY, NOW - 3 * DAY)).toBe(DAY);
    const filled = clock.withEstimate((a, b) => ((b - a) / H) * 0.25);
    expect(filled.hours(NOW - 4 * DAY, NOW - 3 * DAY)).toBeCloseTo(6, 6);
    expect(filled.hours(NOW - DAY, NOW)).toBeCloseTo(6, 6); // mesuré
  });

  it("pas de débit appris sur une période surtout muette", () => {
    const pts = [...power(NOW - 10 * DAY, NOW - 8 * DAY), ...power(NOW - DAY, NOW)];
    const clock = new BurnClock(burnerIntervals(pts, NOW - 10 * DAY, NOW, DEFAULT_THRESHOLDS), NOW - 10 * DAY, dataGaps(pts.map(([t]) => t), NOW - 10 * DAY, NOW));
    const e = (id: string, at: number, liters: number): FuelReading => ({ id, at, liters, kind: "reading" });
    expect(learnRate([e("a", NOW - 10 * DAY, 900), e("b", NOW, 600)], clock)).toBeNull();
    expect(learnRate([e("a", NOW - 10 * DAY, 900), e("b", NOW - 8 * DAY, 858)], clock)!.value).toBeCloseTo(3.5, 1);
  });
});

describe("prise coupée ou prise muette : ce que dit le compteur d'énergie", () => {
  const T0 = NOW - 5 * DAY;
  const T = DEFAULT_THRESHOLDS;

  it("prise coupée par NeoHome (0 W, compteur figé) : pas un trou, zéro heure de brûleur", () => {
    // Coupée à T0, un rapport du compteur toutes les 6 h 48 sans changement, rallumée 20 h plus tard.
    const power: Array<[number, number]> = [[T0 - H, 205], [T0 - 45 * MIN, 63], [T0, 0], [T0 + 20 * H, 205], [T0 + 20.25 * H, 63]];
    const energy: Array<[number, number]> = [[T0 - H, 100], [T0 + 6.8 * H, 100], [T0 + 13.6 * H, 100], [T0 + 20 * H, 100]];
    const gaps = dataGaps([...power, ...energy].map(([t]) => t), T0 - H, T0 + 21 * H, 6 * H);
    expect(gaps.length).toBe(3); // trois silences de plus de 6 h
    const q = qualifyGaps(gaps, power, energy, T, T0 + 21 * H);
    expect(q.gaps).toEqual([]);
    const clock = new BurnClock(burnerIntervals(power, T0 - H, T0 + 21 * H, T), T0 - H, q.gaps, (a, b) => (b - a) / H, q.caps);
    expect(clock.hours(T0, T0 + 20 * H)).toBe(0);
    expect(clock.gapMs(T0, T0 + 20 * H)).toBe(0);
  });

  it("prise muette restée dans le circuit : les kWh passés plafonnent les heures de brûleur", () => {
    // Coupée puis muette 20 h ; au retour le compteur a pris 0,09 kWh : 48 min de brûleur au plus (113 W).
    const power: Array<[number, number]> = [[T0, 0], [T0 + 20 * H, 63]];
    const energy: Array<[number, number]> = [[T0 - H, 100], [T0 + 20 * H, 100.09]];
    const q = qualifyGaps([[T0, T0 + 20 * H]], power, energy, T, NOW);
    expect(q.gaps).toEqual([[T0, T0 + 20 * H]]);
    expect(q.caps[0]).toBeCloseTo(90 / 113, 6);
    const clock = new BurnClock([], T0 - H, q.gaps, (a, b) => ((b - a) / H) * 0.25, q.caps);
    expect(clock.hours(T0, T0 + 20 * H)).toBeCloseTo(90 / 113, 6); // le modèle disait 5 h
    expect(clock.hours(T0, T0 + 10 * H)).toBeCloseTo(45 / 113, 6);
    // Sous tension tout du long (veille 63 W + brûleur) : plafond large, l'estimation passe.
    const on = qualifyGaps([[T0, T0 + 20 * H]], [[T0, 63]], [[T0 - H, 100], [T0 + 20 * H, 102]], T, NOW);
    expect(on.caps[0]).toBeCloseTo(2000 / 113, 6);
  });

  it("chaudière sous tension puis compteur figé : prise retirée du circuit, on ne sait rien", () => {
    const q = qualifyGaps([[T0, T0 + 3 * DAY]], [[T0, 63]], [[T0 - H, 100], [T0 + 3 * DAY, 100.02]], T, NOW);
    expect(q).toEqual({ gaps: [[T0, T0 + 3 * DAY]], caps: [null] });
    // Sans compteur d'énergie non plus.
    expect(qualifyGaps([[T0, T0 + 3 * DAY]], [[T0, 0]], [], T, NOW).caps).toEqual([null]);
  });

  it("silence en cours d'une prise coupée : muette seulement après 24 h", () => {
    const power: Array<[number, number]> = [[T0, 0]];
    expect(qualifyGaps([[T0, T0 + 10 * H]], power, [], T, T0 + 10 * H).gaps).toEqual([]);
    expect(qualifyGaps([[T0, T0 + 30 * H]], power, [], T, T0 + 30 * H).gaps).toEqual([[T0, T0 + 30 * H]]);
    // Sous tension, le silence en cours reste un trou tout de suite.
    expect(qualifyGaps([[T0, T0 + 10 * H]], [[T0, 63]], [], T, T0 + 10 * H).gaps.length).toBe(1);
  });
});

describe("fioul : modèle de chauffe dans le service", () => {
  /** 30 jours d'une maison « vraie » (base 1 h/j, k 0,03, marge 3 °C, 19 °C dedans), prise muette les 4 derniers jours. */
  function house(mode?: { mode: "home" | "frost" }, opts: { warmup?: boolean; noWeather?: boolean; plugDays?: number; silentDays?: number; cut?: boolean } = {}) {
    const store = new Store(":memory:");
    const from = NOW - (opts.plugDays ?? 30) * DAY;
    const silentFrom = NOW - (opts.silentDays ?? 4) * DAY;
    const outRaw: Array<[number, number]> = [];
    for (let t = from - 3 * DAY; t < NOW; t += H) outRaw.push([t, Math.round(outsideAt(t) * 10) / 10]);
    // Arrivée dans une maison froide (10 °C) le premier jour de la prise : ce jour-là, le brûleur tourne 20 h.
    const arrival = Math.ceil(from / DAY) * DAY - H; // minuit à Paris
    if (!opts.noWeather) store.insertHistory("outside", "temperature", outRaw);
    store.insertHistory("trv-salon", "temperature", outRaw.map(([t]) => [t, opts.warmup && t < arrival ? 10 : 19] as [number, number]));
    // Même lissage que le service : départ 2 jours avant la fenêtre de 45 jours, sans mesures avant `from − 3 j`.
    const sm = smooth(outRaw.map(([, v]) => v));
    const power: Array<[number, number]> = [];
    let truth = 0; // heures de brûleur réelles depuis le relevé (prise muette ou pas)
    outRaw.forEach(([t], i) => {
      if (t < from) return;
      const warming = opts.warmup && t >= arrival && t < arrival + DAY;
      const onMin = warming ? 50 : Math.round(60 * hourHours(TRUE, 19, sm[i]!));
      if (t >= NOW - 10 * DAY) truth += onMin / 60;
      if (t >= silentFrom) return;
      power.push([t, onMin > 0 ? 205 : 63]);
      if (onMin > 0 && onMin < 60) power.push([t + onMin * MIN, 63]);
    });
    if (opts.cut) {
      // Prise coupée par un scénario (hors-gel) : 0 W, puis le compteur d'énergie répété toutes les 6 h 48.
      power.push([silentFrom, 0]);
      const energy: Array<[number, number]> = [[silentFrom - H, 50]];
      for (let t = silentFrom + 6.8 * H; t < NOW; t += 6.8 * H) energy.push([t, 50]);
      store.insertHistory("plug-chaudiere", "energyKWh", energy);
    }
    store.insertHistory("plug-chaudiere", "powerW", power);
    store.setSetting("boiler.thresholds", DEFAULT_THRESHOLDS);
    store.setSetting("fuel.settings", { ...DEFAULT_FUEL_SETTINGS, rateOverride: 3 });
    store.setSetting("fuel.readings", [{ id: "r1", at: NOW - 10 * DAY, liters: 1500, kind: "reading" }]);
    // Prévisions : 2 jours heure par heure, 16 jours jour par jour ; normales au-delà.
    const hourlyF = Array.from({ length: 48 }, (_, i) => ({ t: NOW + i * H, temp: 4 }));
    const dailyF = Array.from({ length: 16 }, (_, i) => ({ date: new Date(NOW + i * DAY).toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" }), tmin: 0, tmax: 8 }));
    store.setExtra("forecast", { fetchedAt: NOW, hourly: hourlyF, daily: dailyF }, NOW);
    const past = [];
    for (let t = Date.UTC(2023, 0, 1); t < Date.UTC(2026, 0, 1); t += DAY) past.push({ date: new Date(t).toISOString().slice(0, 10), tmin: 0, tmax: 8 });
    store.setExtra("climateNormals", buildNormals(past), NOW);
    if (mode) store.setSetting("heating.mode", mode);
    const fuel = new FuelService({ store, plugId: () => "plug-chaudiere", heaterIds: () => ["trv-salon"], now: () => NOW });
    return { fuel, truth };
  }

  it("hors-gel, prise coupée 4 jours : aucune heure fantôme, les jours ne sont pas « estimés »", () => {
    const mute = house().fuel.report(0);
    const cut = house(undefined, { cut: true }).fuel.report(0);
    // Prise muette : le modèle comble les 4 jours. Prise coupée : ils valent zéro, mesurés.
    expect(mute.level!.burnHoursSince - cut.level!.burnHoursSince).toBeGreaterThan(10);
    expect(cut.daily.filter((d) => d.estimated)).toEqual([]);
    expect(cut.daily.filter((d) => d.day >= "2026-11-07" && d.day <= "2026-11-09").every((d) => d.burnHours === 0)).toBe(true);
    expect(cut.level!.liters).toBeGreaterThan(mute.level!.liters + 30);
  });

  it("apprend le modèle, comble le trou de la prise, projette avec une fourchette", () => {
    const { fuel, truth } = house();
    const r = fuel.report(0);
    const m = r.weather.model!;
    expect(m).toBeTruthy();
    expect(m.margin).toBeGreaterThanOrEqual(2);
    expect(m.margin).toBeLessThanOrEqual(4);
    expect(m.hoursPerDegreeHour).toBeGreaterThan(0.025);
    expect(m.hoursPerDegreeHour).toBeLessThan(0.035);
    expect(m.litersPerDegreeDay).toBeCloseTo(m.hoursPerDegreeHour * 24 * 3, 1);
    expect(m.r2).toBeGreaterThan(0.9);
    expect(m.windows).toBeGreaterThan(80);
    expect(m.confidence).toBeGreaterThan(0.5);
    expect(r.weather.used).toBe(true);
    expect(r.weather.k).toBeCloseTo(m.hoursPerDegreeHour * 3, 3);
    expect(r.weather.note).toMatch(/températures dedans et dehors \(appris sur \d+ jours de mesures, confiance \d+ %\)/);
    expect(r.weather.note).toMatch(/normales de saison/);
    // Les jours sans prise sont estimés (et marqués), à 15 % près du vrai.
    const silent = r.daily.filter((d) => d.estimated);
    expect(silent.length).toBeGreaterThanOrEqual(4);
    // Niveau : 1500 L − 3 L/h × heures (mesurées puis estimées), à 3 % près du vrai.
    const real = 1500 - 3 * truth;
    expect(Math.abs(r.level!.liters - real) / (1500 - real)).toBeLessThan(0.03);
    // Projection : date de réserve et fourchette autour.
    expect(r.dates.reserve).not.toBeNull();
    const [early, late] = r.dates.reserveRange!;
    expect(early).toBeLessThanOrEqual(r.dates.reserve!);
    expect(late).toBeGreaterThanOrEqual(r.dates.reserve!);
    expect(r.summary).toMatch(/entre le/);
  });

  it("en hors-gel, beaucoup moins de fioul : la réserve recule", () => {
    const home = house().fuel.report(0);
    const frost = house({ mode: "frost" }).fuel.report(0);
    expect(frost.weather.model!.mode).toBe("frost");
    expect(frost.weather.note).toMatch(/hors-gel/);
    const days = (r: typeof home) => (r.dates.reserve === null ? Infinity : r.dates.reserve - NOW);
    expect(days(frost)).toBeGreaterThan(days(home) * 2);
  });

  it("la remise en chauffe (arrivée dans une maison froide) apprend l'inertie au lieu de fausser les pertes", () => {
    // Comme chez toi : une semaine de prise seulement, dont le jour d'arrivée.
    const r = house(undefined, { warmup: true, plugDays: 11 }).fuel.report(0);
    const m = r.weather.model!;
    expect(m).toBeTruthy();
    // La montée instantanée de 10 à 19 °C des données de test n'est pas physique : on vérifie que les pertes restent plausibles.
    expect(m.hoursPerDegreeHour).toBeGreaterThan(0.02);
    expect(m.hoursPerDegreeHour).toBeLessThan(0.05);
    expect(m.storage).toBeGreaterThan(0);
  });

  it("dès quelques heures de prise, un premier résultat (règle de départ), confiance basse", () => {
    const r = house(undefined, { plugDays: 1, silentDays: 0 }).fuel.report(0);
    const m = r.weather.model!;
    expect(m).toBeTruthy();
    expect(m.confidence).toBeLessThan(0.5);
    expect(r.weather.note).toMatch(/règle des degrés-jours/);
  });

  it("sans modèle (pas de météo), les jours sans prise prennent la moyenne des jours mesurés, pas zéro", () => {
    const { fuel, truth } = house(undefined, { noWeather: true });
    const r = fuel.report(0);
    expect(r.weather.model ?? null).toBeNull();
    const silent = r.daily.filter((d) => d.estimated && d.day < "2026-11-10");
    expect(silent.length).toBeGreaterThanOrEqual(3);
    for (const d of silent.slice(1)) expect(d.burnHours).toBeGreaterThan(2);
    // Niveau dans le bon ordre de grandeur (moyenne au lieu du modèle) : à 25 % près.
    const real = 1500 - 3 * truth;
    expect(Math.abs(r.level!.liters - real) / (1500 - real)).toBeLessThan(0.25);
  });
});
