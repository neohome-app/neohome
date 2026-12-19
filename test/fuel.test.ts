import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Principal } from "../src/auth.js";
import { CommandService } from "../src/commands/service.js";
import { parseRegistry } from "../src/devices.js";
import { DEFAULT_THRESHOLDS } from "../src/energy/boiler.js";
import {
  BurnClock,
  burnerIntervals,
  DEFAULT_FUEL_SETTINGS,
  degreeHours,
  fitK,
  fuelAlerts,
  fuelReport,
  FuelService,
  intervalsFromOnOff,
  dataGaps,
  learnRate,
  project,
  type FuelReading,
  type FuelSettings,
} from "../src/energy/fuel.js";
import { healthReport } from "../src/health/report.js";
import { openHome } from "../src/home.js";
import { registerFuelApi } from "../src/http/fuelApi.js";
import { authorize } from "../src/http/policy.js";
import { buildServer } from "../src/http/server.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";

const MIN = 60_000;
const H = 3600e3;
const DAY = 24 * H;
/** 10 novembre 2026, 12 h UTC (13 h à Paris). */
const NOW = Date.UTC(2026, 10, 10, 12, 0);

/** Brûleur 15 min au début de chaque heure (6 h de brûleur par jour), d'après la prise : 205 W en marche, 63 W au repos. */
function power(from: number, to: number, onMin = 15): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let t = from; t < to; t += H) {
    pts.push([t, 205]);
    pts.push([t + onMin * MIN, 63]);
  }
  return pts;
}

const clockFor = (from = NOW - 20 * DAY, to = NOW) => new BurnClock(burnerIntervals(power(from, to), from, to, DEFAULT_THRESHOLDS), from);
const reading = (id: string, at: number, liters: number, kind: FuelReading["kind"] = "reading"): FuelReading => ({ id, at, liters, kind });
const settings = (s: Partial<FuelSettings> = {}): FuelSettings => ({ ...DEFAULT_FUEL_SETTINGS, ...s });

describe("fioul : heures de brûleur exactes", () => {
  it("compte les minutes de flamme entre deux instants quelconques", () => {
    const c = clockFor();
    const base = NOW - 5 * DAY; // pile au début d'une heure
    // 12:05 → 13:10 : 10 min de la première flamme + 10 min de la suivante
    expect(c.hours(base + 5 * MIN, base + H + 10 * MIN)).toBeCloseTo(20 / 60, 6);
    expect(c.hours(base, base + DAY)).toBeCloseTo(6, 6);
    expect(c.hours(base + 20 * MIN, base + 50 * MIN)).toBe(0);
    expect(c.hours(base + DAY, base)).toBe(0);
  });

  it("l'allumage compte avec la flamme, et l'historique on/off sert de repli", () => {
    const pts: Array<[number, number]> = [[0, 63], [10 * MIN, 450], [11 * MIN, 205], [20 * MIN, 63]];
    expect(burnerIntervals(pts, 0, H, DEFAULT_THRESHOLDS)).toEqual([[10 * MIN, 20 * MIN]]);
    expect(intervalsFromOnOff([[0, 0], [5 * MIN, 1], [8 * MIN, 0], [50 * MIN, 1]], H)).toEqual([[5 * MIN, 8 * MIN], [50 * MIN, H]]);
  });

  it("une prise muette sur « brûleur actif » ne compte pas des heures sans fin", () => {
    // Dernière mesure 205 W puis plus rien pendant 10 h (NeoHome arrêté) : au plus 4 h comptées.
    expect(burnerIntervals([[0, 63], [H, 205], [11 * H, 63]], 0, 12 * H, DEFAULT_THRESHOLDS)).toEqual([[H, 5 * H]]);
  });

  it("avant le début de l'historique, rien n'est appris", () => {
    const c = clockFor(NOW - 5 * DAY);
    expect(learnRate([reading("a", NOW - 10 * DAY, 1000), reading("b", NOW - 3 * DAY, 853)], c)).toBeNull();
  });
});

describe("fioul : débit appris", () => {
  it("litres consommés ÷ heures de brûleur entre deux relevés", () => {
    const r = learnRate([reading("a", NOW - 10 * DAY, 1000), reading("b", NOW - 3 * DAY, 853)], clockFor());
    expect(r).toMatchObject({ value: 3.5, liters: 147, hours: 42, from: NOW - 10 * DAY, to: NOW - 3 * DAY });
  });

  it("pente sur tous les relevés depuis la livraison (lisse les erreurs de lecture)", () => {
    const r = learnRate([reading("a", NOW - 12 * DAY, 1200), reading("b", NOW - 8 * DAY, 1080), reading("c", NOW - 4 * DAY, 984)], clockFor());
    // Points (0 h, 1200), (24 h, 1080), (48 h, 984) : pente des moindres carrés 4,5 L/h
    expect(r?.value).toBe(4.5);
    expect(r?.from).toBe(NOW - 12 * DAY);
  });

  it("un relevé rapproché mal lu ne fausse pas le débit", () => {
    // 3,5 L/h réels ; dernier relevé 4 h de brûleur après le précédent, lu 10 L trop bas
    const r = learnRate([reading("a", NOW - 10 * DAY, 1000), reading("b", NOW - 3 * DAY, 853), reading("c", NOW - 3 * DAY + 16 * H, 829)], clockFor());
    expect(r!.value).toBeGreaterThan(3.4);
    expect(r!.value).toBeLessThan(3.9);
  });

  it("une livraison sert de point de départ, jamais de passage", () => {
    const entries = [reading("a", NOW - 10 * DAY, 300), reading("p", NOW - 6 * DAY, 1500, "refill"), reading("b", NOW - 3 * DAY, 1437)];
    const r = learnRate(entries, clockFor());
    expect(r).toMatchObject({ value: 3.5, from: NOW - 6 * DAY, liters: 63, hours: 18 });
    // Un relevé juste après le plein (trop peu de recul) ne remonte pas avant la livraison.
    const short = learnRate([reading("a", NOW - 10 * DAY, 300), reading("p", NOW - 6 * DAY, 1500, "refill"), reading("b", NOW - 6 * DAY + 2 * H, 1498)], clockFor());
    expect(short).toBeNull();
  });

  it("prise muette au milieu : le débit s'apprend sur les suites mesurées, avant et après", () => {
    // 2 L/h réels, 6 h de brûleur par jour. Prise retirée du 10e au 5e jour avant aujourd'hui (80 L partis sans mesure).
    const pts = [...power(NOW - 12 * DAY, NOW - 10 * DAY), ...power(NOW - 5 * DAY, NOW)];
    const from = NOW - 12 * DAY;
    const clock = new BurnClock(burnerIntervals(pts, from, NOW, DEFAULT_THRESHOLDS), from, dataGaps(pts.map(([t]) => t), from, NOW));
    const entries = [reading("a", NOW - 12 * DAY, 1000), reading("b", NOW - 10 * DAY, 976), reading("c", NOW - 5 * DAY, 896), reading("d", NOW - DAY, 848)];
    expect(learnRate(entries, clock)).toMatchObject({ value: 2, liters: 72, hours: 36, from: NOW - 12 * DAY, to: NOW - DAY });
    // L'intervalle muet seul n'apprend rien.
    expect(learnRate([entries[1]!, entries[2]!], clock)).toBeNull();
  });

  it("les relevés d'avant une livraison comptent avec ceux d'après (même brûleur)", () => {
    // 3,5 L/h : 42 L en 12 h avant le plein, 63 L en 18 h après. Le relevé « b » est lu 8 L trop haut.
    const entries = [reading("a", NOW - 10 * DAY, 400), reading("b", NOW - 8 * DAY, 366), reading("p", NOW - 6 * DAY, 1500, "refill"), reading("c", NOW - 3 * DAY, 1437)];
    const r = learnRate(entries, clockFor())!;
    expect(r).toMatchObject({ from: NOW - 10 * DAY, to: NOW - 3 * DAY, liters: 97, hours: 30 });
    expect(r.value).toBeGreaterThan(3.2); // la seule suite d'avant donnerait 2,83
    expect(r.value).toBeLessThan(3.5);
  });

  it("trop peu de recul : on remonte au relevé d'avant", () => {
    const entries = [reading("a", NOW - 8 * DAY, 1000), reading("b", NOW - 4 * DAY, 916), reading("c", NOW - 4 * DAY + 3 * H, 914)];
    // c ← b : 2 L / 0,75 h, pas assez ; c ← a : 86 L en 24,75 h
    const r = learnRate(entries, clockFor());
    expect(r?.from).toBe(NOW - 8 * DAY);
    expect(r?.value).toBeCloseTo(86 / 24.75, 1);
  });
});

describe("fioul : niveau, consommation et jours restants", () => {
  const entries = [reading("a", NOW - 10 * DAY, 1000), reading("b", NOW - 3 * DAY, 853)];

  it("niveau = dernier relevé − débit × heures de brûleur depuis", () => {
    const r = fuelReport({ now: NOW, entries, settings: settings({ capacity: 2000 }), clock: clockFor() });
    expect(r.rate).toMatchObject({ value: 3.5, source: "learned" });
    expect(r.level).toMatchObject({ liters: 790, pct: 40, burnHoursSince: 18 });
    expect(r.perDay).toEqual({ d3: 21, d7: 21 });
    // (790 − 100) / 21 = 32,9 jours ; vide dans 37,6 jours
    expect(r.daysLeft).toEqual({ reserve: 32, empty: 37 });
    expect(r.dates.reserve! - NOW).toBeCloseTo((690 / 21) * DAY, -6);
    expect(r.status).toBe("ok");
    expect(r.summary).toMatch(/^Réserve atteinte vers le \d+ décembre \(32 jours\)\.$/);
    expect(r.series.estimate[0]).toEqual([NOW - 10 * DAY, 1000]);
    expect(r.series.estimate.at(-1)).toEqual([NOW, 790]);
    expect(r.series.projection[0]).toEqual([NOW, 790]);
    expect(r.series.projection.at(-1)![1]).toBe(0);
    expect(r.readings.map((x) => x.id)).toEqual(["b", "a"]);
    expect(r.daily.at(-2)).toMatchObject({ burnHours: 6, liters: 21 });
  });

  it("le débit manuel l'emporte sur le débit appris", () => {
    const r = fuelReport({ now: NOW, entries, settings: settings({ rateOverride: 3.22 }), clock: clockFor() });
    expect(r.rate).toMatchObject({ value: 3.22, source: "override" });
    expect(r.rate.learned?.value).toBe(3.5);
    expect(r.level!.liters).toBeCloseTo(853 - 3.22 * 18, 1);
  });

  it("un seul relevé : niveau connu, débit à apprendre", () => {
    const r = fuelReport({ now: NOW, entries: [entries[1]!], settings: settings(), clock: clockFor() });
    expect(r.status).toBe("no-rate");
    expect(r.level!.liters).toBe(853);
    expect(r.daysLeft).toEqual({ reserve: null, empty: null });
    expect(r.series.projection).toEqual([]);
  });

  it("aucun relevé", () => {
    const r = fuelReport({ now: NOW, entries: [], settings: settings(), clock: clockFor() });
    expect(r.status).toBe("empty");
    expect(r.level).toBeNull();
  });

  it("sous la réserve", () => {
    const r = fuelReport({ now: NOW, entries: [entries[0]!, reading("c", NOW - 2 * DAY, 130)], settings: settings({ rateOverride: 3.5 }), clock: clockFor() });
    expect(r.status).toBe("reserve");
    expect(r.level!.liters).toBe(88);
    expect(r.daysLeft.reserve).toBe(0);
    // Même sans débit connu, un relevé sous la réserve est une réserve atteinte.
    expect(fuelReport({ now: NOW, entries: [reading("c", NOW - 2 * DAY, 80)], settings: settings(), clock: clockFor() }).status).toBe("reserve");
  });
});

describe("fioul : météo", () => {
  it("degrés-heures et ajustement de k", () => {
    const temps: Array<[number, number]> = Array.from({ length: 24 }, (_, i) => [i * H, 4]);
    expect(degreeHours(temps, 0, DAY, 19)).toBeCloseTo(360, 6);
    expect(degreeHours(temps.slice(0, 6), 0, DAY, 19)).toBeNull(); // trop peu de mesures
    expect(fitK([{ liters: 20, dh: 400 }, { liters: 10, dh: 200 }, { liters: 15, dh: 300 }])).toBeNull();
    expect(fitK([{ liters: 20, dh: 400 }, { liters: 10, dh: 200 }, { liters: 15, dh: 300 }, { liters: 5, dh: 100 }])!.k).toBeCloseTo(0.05, 6);
  });

  it("projection jour par jour : prévisions d'abord, puis la moyenne", () => {
    const hourly: Array<[number, number]> = Array.from({ length: 72 }, (_, i) => [NOW + i * H, 4]);
    const p = project({ now: NOW, level: 500, reserve: 100, perDay: 21, weather: { k: 0.02, indoor: 19, hourly } });
    expect(p.weatherDays).toBeGreaterThanOrEqual(2);
    // Avec les prévisions (7,2 L/jour) la cuve descend moins vite qu'avec la seule moyenne.
    const flat = project({ now: NOW, level: 500, reserve: 100, perDay: 21 });
    expect(flat.weatherDays).toBe(0);
    expect(p.reserveAt!).toBeGreaterThan(flat.reserveAt!);
    expect(flat.reserveAt! - NOW).toBeCloseTo((400 / 21) * DAY, -6);
    // Ni prévisions ni consommation : pas de date.
    expect(project({ now: NOW, level: 500, reserve: 100, perDay: 0 })).toMatchObject({ reserveAt: null, emptyAt: null });
  });

  it("le rapport s'appuie sur la température dehors quand elle est là, et le dit sinon", () => {
    const entries = [reading("a", NOW - 10 * DAY, 1000), reading("b", NOW - 3 * DAY, 853)];
    const outside: Array<[number, number]> = [];
    for (let t = NOW - 9 * DAY; t <= NOW; t += H / 2) outside.push([t, 4]);
    const forecast: Array<[number, number]> = Array.from({ length: 7 * 24 }, (_, i) => [NOW + i * H, 9]);
    const withW = fuelReport({ now: NOW, entries, settings: settings(), clock: clockFor(), outside, forecast, indoorC: 19 });
    expect(withW.weather.used).toBe(true);
    expect(withW.weather.k).toBeCloseTo(21 / 360, 3);
    expect(withW.weather.forecastDays).toBeGreaterThanOrEqual(6);
    expect(withW.weather.note).toMatch(/prévisions météo/);
    const without = fuelReport({ now: NOW, entries, settings: settings(), clock: clockFor(), indoorC: 19 });
    expect(without.weather.used).toBe(false);
    expect(without.weather.note).toMatch(/moyenne des 7 derniers jours/);
    // Plus doux annoncé (9 °C au lieu de 4 °C) : la réserve arrive plus tard.
    expect(withW.dates.reserve!).toBeGreaterThan(without.dates.reserve!);
  });
});

describe("fioul : alertes", () => {
  const base = [reading("a", NOW - 10 * DAY, 1000), reading("b", NOW - 3 * DAY, 853)];

  it("une seule alerte quand la réserve approche, réarmée par une livraison", () => {
    const low = [...base, reading("c", NOW - DAY, 330)];
    const r1 = fuelReport({ now: NOW, entries: low, settings: settings(), clock: clockFor() });
    expect(r1.status).toBe("soon");
    const a1 = fuelAlerts(r1, low, {});
    expect(a1.notices).toHaveLength(1);
    expect(a1.notices[0]!.message).toMatch(/^Fioul : environ \d+ L, la réserve sera atteinte vers le \d+ novembre\. Pense à commander\.$/);
    // Pas de doublon
    expect(fuelAlerts(r1, low, a1.state).notices).toHaveLength(0);
    // Livraison : réarmée, plus d'alerte tant que la cuve est pleine
    const full = [...low, reading("p", NOW - H, 1800, "refill")];
    const r2 = fuelReport({ now: NOW, entries: full, settings: settings(), clock: clockFor() });
    const a2 = fuelAlerts(r2, full, a1.state);
    expect(a2.notices).toHaveLength(0);
    expect(a2.state.reserve).toBeUndefined();
    // Elle redescend : nouvelle alerte
    const again = [...full, reading("d", NOW, 300)];
    const r3 = fuelReport({ now: NOW + MIN, entries: again, settings: settings(), clock: clockFor() });
    expect(fuelAlerts(r3, again, a2.state).notices).toHaveLength(1);
  });

  it("sous la réserve, alerte même sans débit connu", () => {
    const one = [reading("c", NOW - 2 * DAY, 80)];
    const r = fuelReport({ now: NOW, entries: one, settings: settings(), clock: clockFor() });
    const a = fuelAlerts(r, one, {});
    expect(a.notices).toHaveLength(1);
    expect(a.notices[0]).toMatchObject({ level: "alert", title: "Fioul : réserve atteinte" });
    expect(a.notices[0]!.message).toMatch(/^Fioul : environ 80 L, la réserve est atteinte\./);
  });

  it("le seuil de jours se règle", () => {
    const r = fuelReport({ now: NOW, entries: base, settings: settings({ alertDays: 40 }), clock: clockFor() });
    expect(r.status).toBe("soon");
    expect(fuelAlerts(r, base, {}).notices).toHaveLength(1);
    const quiet = fuelReport({ now: NOW, entries: base, settings: settings({ alertDays: 15 }), clock: clockFor() });
    expect(fuelAlerts(quiet, base, {}).notices).toHaveLength(0);
  });

  it("rappel doux sans relevé depuis 30 jours, une fois", () => {
    const later = NOW + 31 * DAY;
    const old = [reading("a", NOW - 30 * DAY, 1500)];
    const r = fuelReport({ now: later, entries: old, settings: settings(), clock: clockFor(NOW - 40 * DAY, later) });
    expect(r.stale).toBe(true);
    const a = fuelAlerts(r, old, {});
    expect(a.notices.map((n) => n.level)).toEqual(["info"]);
    expect(a.notices[0]!.message).toMatch(/depuis 61 jours/);
    expect(fuelAlerts(r, old, a.state).notices).toHaveLength(0);
  });
});

describe("fioul : service, API et santé", () => {
  function setup() {
    const store = new Store(":memory:");
    const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
    const ingest = new Ingest(store, "zwave", home.devices);
    const commands = new CommandService(store, [], { enabled: false, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: () => null });
    store.insertHistory("plug-chaudiere", "powerW", power(NOW - 20 * DAY, NOW));
    store.setSetting("boiler.thresholds", DEFAULT_THRESHOLDS);
    const sent: string[] = [];
    let now = NOW;
    const fuel = new FuelService({ store, plugId: () => "plug-chaudiere", notify: (n) => sent.push(n.message), now: () => now });
    const app = buildServer({ registry: home, store, ingest, mqttConnected: () => true, writeEnabled: false, logLevel: "silent", repo: home.repo, commands, extend: (a) => registerFuelApi(a, fuel, () => now) });
    const json = (method: string, url: string, body?: unknown) =>
      app.inject({ method: method as "GET", url, headers: body !== undefined ? { "content-type": "application/json" } : {}, payload: body === undefined ? undefined : JSON.stringify(body) });
    return { store, fuel, app, json, sent, setNow: (t: number) => (now = t) };
  }

  it("relevés, livraison, réglages et suppression par l'API", async () => {
    const s = setup();
    expect((await s.json("GET", "/api/fuel")).json()).toMatchObject({ status: "empty", level: null, readings: [] });
    expect((await s.json("POST", "/api/fuel/readings", { liters: 1000, at: NOW - 10 * DAY })).statusCode).toBe(201);
    const res = await s.json("POST", "/api/fuel/readings", { liters: 853, at: NOW - 3 * DAY, note: "jauge" });
    const r = res.json();
    expect(r).toMatchObject({ status: "ok", rate: { value: 3.5, source: "learned" }, level: { liters: 790 }, perDay: { d7: 21 }, daysLeft: { reserve: 32 } });
    expect(r.readings[0]).toMatchObject({ liters: 853, kind: "reading", note: "jauge" });
    expect(s.store.setting<FuelReading[]>("fuel.readings", [])).toHaveLength(2);

    const bad = await s.json("POST", "/api/fuel/readings", { liters: -3 });
    expect(bad.statusCode).toBe(400);
    expect((await s.json("POST", "/api/fuel/readings", { liters: 100, at: NOW + DAY })).statusCode).toBe(400);

    const set = (await s.json("PUT", "/api/fuel/settings", { capacity: 2000, reserve: 150, alertDays: 20, rateOverride: 0.85 * 3.785 })).json();
    expect(set.settings).toEqual({ capacity: 2000, reserve: 150, alertDays: 20, rateOverride: 3.22 });
    expect(set.rate.source).toBe("override");
    expect(set.level.pct).toBe(Math.round((set.level.liters / 2000) * 100));
    expect((await s.json("PUT", "/api/fuel/settings", { rateOverride: null })).json().settings).toEqual({ capacity: 2000, reserve: 150, alertDays: 20, rateOverride: null });
    expect((await s.json("POST", "/api/fuel/readings", { liters: 2500, kind: "refill" })).statusCode).toBe(400); // plus que la cuve

    const del = await s.json("DELETE", `/api/fuel/readings/${r.readings[0].id}`);
    expect(del.json()).toMatchObject({ status: "no-rate", readings: [{ liters: 1000 }] });
    expect((await s.json("DELETE", "/api/fuel/readings/inconnu")).statusCode).toBe(404);
  });

  it("alerte une fois par l'API, réarmée après une livraison", async () => {
    const s = setup();
    await s.json("POST", "/api/fuel/readings", { liters: 1000, at: NOW - 10 * DAY });
    await s.json("POST", "/api/fuel/readings", { liters: 853, at: NOW - 3 * DAY });
    expect(s.sent).toHaveLength(0);
    await s.json("POST", "/api/fuel/readings", { liters: 330, at: NOW - DAY });
    expect(s.sent).toHaveLength(1);
    expect(s.fuel.check()).toHaveLength(0);
    expect(s.fuel.report(0).alert.sentAt).toBe(NOW);
    await s.json("POST", "/api/fuel/readings", { liters: 1800, kind: "refill" });
    expect(s.fuel.report(0).alert.sentAt).toBeNull();
    expect(s.sent).toHaveLength(1);
  });

  it("santé : prévient quand la réserve approche", async () => {
    const s = setup();
    s.fuel.add({ liters: 1000, at: NOW - 10 * DAY, kind: "reading" });
    s.fuel.add({ liters: 853, at: NOW - 3 * DAY, kind: "reading" });
    s.fuel.setSettings({ ...s.fuel.settings(), alertDays: 40 });
    const deps = { store: s.store, devices: () => [], rooms: () => [], now: () => NOW, version: "t", startedAt: 0, zwaveMode: "none", weatherEnabled: false, hasPosition: () => true, lastBackup: () => null, disk: () => null, dbBytes: () => null };
    const item = healthReport({ ...deps, fuel: () => s.fuel.report(0) }).items.find((i) => i.id === "fuel");
    expect(item).toMatchObject({ level: "warn", href: "#/energie" });
    expect(item!.title).toMatch(/^Fioul : réserve dans \d+ jours$/);
    expect(healthReport(deps).items.find((i) => i.id === "fuel")).toBeUndefined();
  });

  it("les invités n'y ont pas accès, la famille si", () => {
    const p = (scope: Principal["scope"]) => ({ id: "x", name: "x", email: null, role: scope === "guest" ? "guest" : "member", scope, rooms: ["salon"], bounds: null, validFrom: null, validTo: null, session: null }) as unknown as Principal;
    for (const [m, u] of [["GET", "/api/fuel"], ["POST", "/api/fuel/readings"], ["DELETE", "/api/fuel/readings/:id"], ["PUT", "/api/fuel/settings"]] as const) {
      expect(authorize(p("guest"), m, u).ok).toBe(false);
      expect(authorize(p("member"), m, u).ok).toBe(true);
    }
  });
});
