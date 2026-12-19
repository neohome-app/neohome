import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchForecast, forecastUrl, houseOutlook, inMeteoFranceArea, mergeRaw, normalize } from "../src/weather/openmeteo.js";
import { resetHouseTz, setHouseTz } from "../src/tz.js";

// Les prévisions apprennent le fuseau de la maison : on le fixe à Paris pour chaque test, et on nettoie après.
beforeEach(() => setHouseTz("Europe/Paris"));
afterEach(() => resetHouseTz());

const DAY = 86400;
// 26/10/2026 00:00 à Paris (UTC+1), en secondes.
const D0 = Date.UTC(2026, 9, 25, 23, 0) / 1000;
const NOW = (D0 + 23 * 3600) * 1000; // 26/10 23:00

/** Réponse factice façon Open-Meteo. `days` = jours renseignés, le reste à null (comme Météo-France). */
function raw(opts: { days: number; base: number; prob: boolean; tmins?: number[]; snow?: number[] }) {
  const n = 8;
  const hours = Array.from({ length: n * 24 }, (_, i) => D0 + i * 3600);
  const known = (i: number) => i < opts.days * 24;
  const dknown = (i: number) => i < opts.days;
  return {
    elevation: 410,
    current: { time: D0 + 23 * 3600, temperature_2m: opts.base, apparent_temperature: opts.base - 2, relative_humidity_2m: 98, weather_code: 1, is_day: 0, wind_speed_10m: 4, wind_gusts_10m: 6, precipitation: 0, pressure_msl: 1020 },
    hourly: {
      time: hours,
      temperature_2m: hours.map((_, i) => (known(i) ? opts.base + (i % 24) / 10 : null)),
      apparent_temperature: hours.map((_, i) => (known(i) ? opts.base - 1 : null)),
      precipitation_probability: hours.map(() => (opts.prob ? 30 : null)),
      precipitation: hours.map((_, i) => (known(i) ? 0.1 : null)),
      snowfall: hours.map((_, i) => (known(i) ? 0 : null)),
      weather_code: hours.map((_, i) => (known(i) ? 3 : null)),
      wind_speed_10m: hours.map((_, i) => (known(i) ? 10 : null)),
      is_day: hours.map((t) => (((t - D0) / 3600) % 24 >= 8 && ((t - D0) / 3600) % 24 < 18 ? 1 : 0)),
    },
    daily: {
      time: Array.from({ length: n }, (_, i) => D0 + i * DAY),
      weather_code: Array.from({ length: n }, (_, i) => (dknown(i) ? 3 : null)),
      temperature_2m_min: Array.from({ length: n }, (_, i) => (dknown(i) ? opts.tmins?.[i] ?? opts.base - 4 : null)),
      temperature_2m_max: Array.from({ length: n }, (_, i) => (dknown(i) ? opts.base + 6 : null)),
      precipitation_sum: Array.from({ length: n }, (_, i) => (dknown(i) ? 1 : null)),
      snowfall_sum: Array.from({ length: n }, (_, i) => (dknown(i) ? opts.snow?.[i] ?? 0 : null)),
      precipitation_probability_max: Array.from({ length: n }, () => (opts.prob ? 40 : null)),
      wind_gusts_10m_max: Array.from({ length: n }, (_, i) => (dknown(i) ? 30 + i : null)),
      sunrise: Array.from({ length: n }, (_, i) => D0 + i * DAY + 7.5 * 3600),
      sunset: Array.from({ length: n }, (_, i) => D0 + i * DAY + 17.8 * 3600),
      uv_index_max: Array.from({ length: n }, () => (opts.prob ? 2.5 : null)),
      daylight_duration: Array.from({ length: n }, () => 36_000),
    },
  };
}

describe("URL Open-Meteo", () => {
  it("demande les bons paramètres, avec ou sans modèle", () => {
    const u = forecastUrl({ latitude: 45.7772, longitude: 3.0870 }, "meteofrance_seamless");
    expect(u).toContain("latitude=45.7772");
    expect(u).toContain("models=meteofrance_seamless");
    expect(u).toContain("timeformat=unixtime");
    expect(u).toContain("forecast_days=16");
    expect(u).toContain("uv_index_max");
    expect(forecastUrl({ latitude: 1, longitude: 2, elevation: 980 })).toContain("elevation=980");
    expect(forecastUrl({ latitude: 1, longitude: 2 })).not.toContain("models=");
    // Le fuseau est celui de la maison : Open-Meteo le déduit de la position.
    expect(forecastUrl({ latitude: -23.55, longitude: -46.63 })).toContain("timezone=auto");
    expect(forecastUrl({ latitude: 1, longitude: 2, timeZone: "America/Sao_Paulo" })).toContain("timezone=America%2FSao_Paulo");
  });

  it("garde Météo-France pour la France métropolitaine seulement", () => {
    expect(inMeteoFranceArea({ latitude: 45.7772, longitude: 3.0870 })).toBe(true); // La Grange
    expect(inMeteoFranceArea({ latitude: 48.58, longitude: 7.75 })).toBe(true); // Strasbourg
    expect(inMeteoFranceArea({ latitude: 42.7, longitude: 9.45 })).toBe(true); // Bastia
    expect(inMeteoFranceArea({ latitude: -23.55, longitude: -46.63 })).toBe(false); // São Paulo
    expect(inMeteoFranceArea({ latitude: 52.52, longitude: 13.4 })).toBe(false); // Berlin
    expect(inMeteoFranceArea({ latitude: 40.71, longitude: -74.0 })).toBe(false); // New York
  });
});

describe("hors de France", () => {
  it("une seule demande, au modèle choisi par Open-Meteo, et les jours datés dans le fuseau de la maison", async () => {
    // São Paulo (UTC-3) : la journée du 26/10 commence à 03:00 UTC.
    const S0 = Date.UTC(2026, 9, 26, 3, 0) / 1000;
    const g = { ...raw({ days: 8, base: 22, prob: true }), timezone: "America/Sao_Paulo" };
    g.daily.time = Array.from({ length: 8 }, (_, i) => S0 + i * DAY);
    const urls: string[] = [];
    const f = await fetchForecast({ latitude: -23.55, longitude: -46.63 }, async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => g };
    }, NOW);
    expect(urls).toHaveLength(1);
    expect(urls[0]).not.toContain("models=");
    expect(f.model).toMatch(/meilleur modèle de la région/);
    expect(f.timeZone).toBe("America/Sao_Paulo");
    expect(f.daily[0]!.date).toBe("2026-10-26");
    expect(f.daily[1]!.date).toBe("2026-10-27");
    expect(f.daily.every((d) => d.source === "global")).toBe(true);
    await expect(fetchForecast({ latitude: -23.55, longitude: -46.63 }, async () => ({ ok: false, status: 500, json: async () => ({}) }), NOW)).rejects.toThrow(/indisponibles/);
  });

  it("date les jours dans le fuseau donné par Open-Meteo, pas à Paris", () => {
    // Nouvelle-Calédonie (UTC+11) : le 27/10 commence le 26/10 à 13:00 UTC, encore le 26 à Paris.
    const N0 = Date.UTC(2026, 9, 26, 13, 0) / 1000;
    const g = { ...raw({ days: 8, base: 25, prob: true }), timezone: "Pacific/Noumea" };
    g.daily.time = Array.from({ length: 8 }, (_, i) => N0 + i * DAY);
    const f = normalize(g, "essai", NOW);
    expect(f.daily[0]!.date).toBe("2026-10-27");
  });
});

describe("fusion Météo-France + global", () => {
  it("prend Météo-France quand il a une valeur, le global sinon", () => {
    const g = raw({ days: 8, base: 7, prob: true });
    const mf = raw({ days: 5, base: 5, prob: false });
    const { raw: merged, mfDays } = mergeRaw(g, mf);
    expect([...mfDays]).toEqual([0, 1, 2, 3, 4]);
    expect(merged.daily.temperature_2m_min.slice(0, 5)).toEqual([1, 1, 1, 1, 1]); // MF : 5 - 4
    expect(merged.daily.temperature_2m_min.slice(5)).toEqual([3, 3, 3]); // global : 7 - 4
    expect(merged.daily.precipitation_probability_max.every((v: number) => v === 40)).toBe(true); // probas du global
    expect(merged.current.temperature_2m).toBe(5);
  });

  it("normalise sur 48 h et 8 jours, avec la source de chaque jour", async () => {
    const g = raw({ days: 8, base: 7, prob: true });
    const mf = raw({ days: 5, base: 5, prob: false });
    const fakeFetch = async (url: string) => ({ ok: true, status: 200, json: async () => (url.includes("models=") ? mf : g) });
    const f = await fetchForecast({ latitude: 44.9, longitude: 2.76 }, fakeFetch, NOW);
    expect(f.model).toMatch(/Météo-France/);
    expect(f.elevation).toBe(410);
    expect(f.current.temp).toBe(5);
    expect(f.daily).toHaveLength(8);
    expect(f.daily.map((d) => d.source)).toEqual(["meteofrance", "meteofrance", "meteofrance", "meteofrance", "meteofrance", "global", "global", "global"]);
    expect(f.daily[0]!.date).toBe("2026-10-26");
    expect(f.daily[0]!.uv).toBe(2.5); // UV du modèle global (Météo-France n'en donne pas)
    expect(f.daily[0]!.daylight).toBe(36_000);
    expect(f.hourly.length).toBeGreaterThanOrEqual(48);
    expect(f.hourly.length).toBeLessThanOrEqual(50);
    expect(f.hourly.every((h) => h.precipProb === 30)).toBe(true);
  });

  it("se contente du global si Météo-France échoue, et l'inverse", async () => {
    const g = raw({ days: 8, base: 7, prob: true });
    const mf = raw({ days: 5, base: 5, prob: false });
    const onlyGlobal = await fetchForecast({ latitude: 44.9, longitude: 2.76 }, async (url) => (url.includes("models=") ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => g }), NOW);
    expect(onlyGlobal.model).toMatch(/meilleur modèle/);
    expect(onlyGlobal.daily.every((d) => d.source === "global")).toBe(true);
    const onlyMf = await fetchForecast({ latitude: 44.9, longitude: 2.76 }, async (url) => (url.includes("models=") ? { ok: true, status: 200, json: async () => mf } : { ok: false, status: 503, json: async () => ({}) }), NOW);
    expect(onlyMf.daily).toHaveLength(5);
    await expect(fetchForecast({ latitude: 44.9, longitude: 2.76 }, async () => ({ ok: false, status: 500, json: async () => ({}) }), NOW)).rejects.toThrow(/indisponibles/);
  });
});

describe("ce que la météo implique pour la maison", () => {
  it("repère les nuits de gel, la plus froide et la neige", () => {
    const f = normalize(raw({ days: 8, base: 2, prob: true, tmins: [3, -1, -6.5, 0.5, -2, 1, 2, 3], snow: [0, 0, 4.2, 1, 0, 0, 0, 0] }), "test", NOW);
    const o = houseOutlook(f);
    expect(o.frostDays.map((d) => d.tmin)).toEqual([-1, -6.5, -2]);
    expect(o.coldest).toEqual({ date: "2026-10-28", tmin: -6.5 });
    expect(o.level).toBe("warning");
    expect(o.snowCm).toBe(5.2);
    expect(o.snowDays).toHaveLength(2);
  });

  it("reste au calme sans gel", () => {
    const o = houseOutlook(normalize(raw({ days: 8, base: 10, prob: true }), "test", NOW));
    expect(o.level).toBe("none");
    expect(o.frostDays).toEqual([]);
  });
});

describe("API météo", () => {
  it("sert les prévisions avec la veille gel, et les cache des annexes", async () => {
    const { readFileSync } = await import("node:fs");
    const { parseRegistry } = await import("../src/devices.js");
    const { Store } = await import("../src/store/db.js");
    const { Ingest } = await import("../src/ingest.js");
    const { buildServer } = await import("../src/http/server.js");
    const store = new Store(":memory:");
    const registry = parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8"));
    const app = buildServer({ registry, store, ingest: new Ingest(store, "zwave", registry.devices), mqttConnected: () => true, writeEnabled: false, logLevel: "silent" });

    expect((await app.inject("/api/weather")).statusCode).toBe(404);
    const f = normalize(raw({ days: 8, base: 2, prob: true, tmins: [3, -1, -2, 1, 1, 1, 1, 1] }), "test", NOW);
    store.setExtra("forecast", f, NOW);
    store.setExtra("outside", { temperature: 2 }, NOW);
    const w = (await app.inject("/api/weather")).json();
    expect(w.outlook.frostDays).toHaveLength(2);
    expect(w.daily).toHaveLength(8);
    const extras = (await app.inject("/api/extras")).json();
    expect(extras.forecast).toBeUndefined();
    expect(extras.outside.value.temperature).toBe(2);
    await app.close();
  });
});
