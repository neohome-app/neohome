/**
 * Prévisions Open-Meteo, partout dans le monde. Gratuit, sans clé.
 * - Partout : le meilleur modèle choisi par Open-Meteo pour la région (16 jours, probabilités).
 * - En France métropolitaine, Météo-France (AROME haute résolution puis ARPEGE) par-dessus,
 *   pour les jours qu'il couvre.
 * Les jours sont ceux du fuseau horaire de la maison (fourni par Open-Meteo d'après sa position).
 */

import { houseTz, setHouseTz, validTz } from "../tz.js";

export interface Site {
  latitude: number;
  longitude: number;
  /** Altitude de la maison (m). Sans elle, Open-Meteo prend celle du relief au point. */
  elevation?: number;
  /** Fuseau horaire IANA ; sans lui, Open-Meteo le déduit de la position (« auto »). */
  timeZone?: string;
}

export interface HourPoint {
  t: number;
  temp: number;
  apparent: number | null;
  precipProb: number | null;
  precip: number;
  snow: number;
  code: number;
  wind: number | null;
  isDay: boolean;
}

export interface DayPoint {
  date: string;
  /** Modèle qui a fourni les températures du jour. */
  source: "meteofrance" | "global";
  code: number;
  tmin: number;
  tmax: number;
  precip: number;
  snow: number;
  precipProb: number | null;
  gust: number | null;
  sunrise: number | null;
  sunset: number | null;
  /** Indice UV maximal du jour. */
  uv: number | null;
  /** Durée du jour (s). */
  daylight: number | null;
}

export interface Forecast {
  fetchedAt: number;
  model: string;
  elevation: number | null;
  /** Fuseau horaire de la maison selon Open-Meteo (« Europe/Paris », « America/Sao_Paulo »…). */
  timeZone: string | null;
  current: {
    t: number;
    temp: number;
    apparent: number | null;
    humidity: number | null;
    code: number;
    isDay: boolean;
    wind: number | null;
    gust: number | null;
    precip: number;
    pressure: number | null;
  };
  hourly: HourPoint[];
  daily: DayPoint[];
}

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Le domaine où Météo-France fait mieux que le modèle choisi par Open-Meteo : la France
 * métropolitaine et la Corse (AROME). Ailleurs, `meteofrance_seamless` ne donnerait que
 * le modèle mondial ARPEGE, moins bon que le modèle régional qu'Open-Meteo choisit seul.
 */
export function inMeteoFranceArea(site: Pick<Site, "latitude" | "longitude">): boolean {
  return site.latitude >= 41.2 && site.latitude <= 51.3 && site.longitude >= -5.3 && site.longitude <= 9.8;
}
const CURRENT = "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m,wind_gusts_10m,precipitation,pressure_msl";
const HOURLY = "temperature_2m,apparent_temperature,precipitation_probability,precipitation,snowfall,weather_code,wind_speed_10m,is_day";
const DAILY = "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum,precipitation_probability_max,wind_gusts_10m_max,sunrise,sunset,uv_index_max,daylight_duration";

export function forecastUrl(site: Site, model?: string): string {
  const p = new URLSearchParams({
    latitude: String(site.latitude),
    longitude: String(site.longitude),
    current: CURRENT,
    hourly: HOURLY,
    daily: DAILY,
    timezone: site.timeZone ?? "auto",
    timeformat: "unixtime",
    forecast_days: "16",
    wind_speed_unit: "kmh",
  });
  if (site.elevation !== undefined) p.set("elevation", String(site.elevation));
  if (model) p.set("models", model);
  return `https://api.open-meteo.com/v1/forecast?${p.toString()}`;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const at = <T>(arr: unknown, i: number): T | undefined => (Array.isArray(arr) ? (arr[i] as T) : undefined);

/** « 2026-12-13 » pour l'instant `t` dans le fuseau `tz` (Europe/Paris si le fuseau est inconnu). */
function dayIn(t: number, tz: string): string {
  try {
    return new Date(t).toLocaleDateString("sv-SE", { timeZone: tz });
  } catch {
    return new Date(t).toLocaleDateString("sv-SE", { timeZone: houseTz() });
  }
}

/** Normalise la réponse brute d'Open-Meteo (timeformat=unixtime). */
export function normalize(raw: Record<string, any>, model: string, now = Date.now()): Forecast {
  const c = raw.current ?? {};
  const h = raw.hourly ?? {};
  const d = raw.daily ?? {};
  // Les jours de la réponse commencent à minuit dans le fuseau de la maison : on les date dans ce fuseau.
  const tz = validTz(raw.timezone) ? raw.timezone : houseTz();

  const hourly: HourPoint[] = [];
  const times: number[] = Array.isArray(h.time) ? h.time : [];
  times.forEach((sec, i) => {
    const t = sec * 1000;
    const temp = num(at(h.temperature_2m, i));
    // On garde l'heure en cours et les 48 suivantes.
    if (temp === null || t < now - 3600e3 || t > now + 48 * 3600e3) return;
    hourly.push({
      t,
      temp,
      apparent: num(at(h.apparent_temperature, i)),
      precipProb: num(at(h.precipitation_probability, i)),
      precip: num(at(h.precipitation, i)) ?? 0,
      snow: num(at(h.snowfall, i)) ?? 0,
      code: num(at(h.weather_code, i)) ?? 0,
      wind: num(at(h.wind_speed_10m, i)),
      isDay: at<number>(h.is_day, i) === 1,
    });
  });

  const daily: DayPoint[] = [];
  const days: number[] = Array.isArray(d.time) ? d.time : [];
  days.forEach((sec, i) => {
    const tmin = num(at(d.temperature_2m_min, i));
    const tmax = num(at(d.temperature_2m_max, i));
    if (tmin === null || tmax === null) return;
    daily.push({
      date: dayIn(sec * 1000, tz),
      source: "global",
      code: num(at(d.weather_code, i)) ?? 0,
      tmin,
      tmax,
      precip: num(at(d.precipitation_sum, i)) ?? 0,
      snow: num(at(d.snowfall_sum, i)) ?? 0,
      precipProb: num(at(d.precipitation_probability_max, i)),
      gust: num(at(d.wind_gusts_10m_max, i)),
      sunrise: num(at(d.sunrise, i)) !== null ? (at<number>(d.sunrise, i) as number) * 1000 : null,
      sunset: num(at(d.sunset, i)) !== null ? (at<number>(d.sunset, i) as number) * 1000 : null,
      uv: num(at(d.uv_index_max, i)),
      daylight: num(at(d.daylight_duration, i)),
    });
  });

  const temp = num(c.temperature_2m);
  if (temp === null) throw new Error("Open-Meteo : température actuelle absente");

  return {
    fetchedAt: now,
    model,
    elevation: num(raw.elevation),
    timeZone: typeof raw.timezone === "string" && raw.timezone ? raw.timezone : null,
    current: {
      t: (num(c.time) ?? now / 1000) * 1000,
      temp,
      apparent: num(c.apparent_temperature),
      humidity: num(c.relative_humidity_2m),
      code: num(c.weather_code) ?? 0,
      isDay: c.is_day === 1,
      wind: num(c.wind_speed_10m),
      gust: num(c.wind_gusts_10m),
      precip: num(c.precipitation) ?? 0,
      pressure: num(c.pressure_msl),
    },
    hourly,
    daily,
  };
}

/**
 * Fusionne deux réponses brutes, valeur par valeur : celle de Météo-France quand
 * elle existe (AROME / ARPEGE, ~4-5 jours, pas de probabilités), sinon celle du
 * modèle global (16 jours, avec probabilités de précipitations).
 */
export function mergeRaw(global: Record<string, any>, mf: Record<string, any> | null): { raw: Record<string, any>; mfDays: Set<number> } {
  const mfDays = new Set<number>();
  if (!mf) return { raw: global, mfDays };
  const overlay = (section: "hourly" | "daily", keys: string[]) => {
    const g = global[section] ?? {};
    const m = mf[section] ?? {};
    const gt: number[] = g.time ?? [];
    const idx = new Map<number, number>((m.time ?? []).map((t: number, i: number) => [t, i]));
    const out: Record<string, unknown[]> = { ...g };
    for (const k of keys) {
      if (!Array.isArray(g[k])) continue;
      out[k] = gt.map((t, i) => {
        const j = idx.get(t);
        const v = j === undefined || !Array.isArray(m[k]) ? null : m[k][j];
        if (v !== null && v !== undefined) {
          if (section === "daily" && k === "temperature_2m_min") mfDays.add(i);
          return v;
        }
        return g[k][i];
      });
    }
    return out;
  };
  const current = mf.current && typeof mf.current.temperature_2m === "number" ? { ...global.current, ...Object.fromEntries(Object.entries(mf.current).filter(([, v]) => v !== null)) } : global.current;
  return {
    raw: {
      ...global,
      current,
      hourly: overlay("hourly", ["temperature_2m", "apparent_temperature", "precipitation", "snowfall", "weather_code", "wind_speed_10m"]),
      daily: overlay("daily", ["weather_code", "temperature_2m_max", "temperature_2m_min", "precipitation_sum", "snowfall_sum", "wind_gusts_10m_max"]),
    },
    mfDays,
  };
}

/** Libellé du modèle choisi par Open-Meteo (le meilleur disponible à cet endroit). */
const REGIONAL = "Open-Meteo, meilleur modèle de la région";

export async function fetchForecast(site: Site, fetchImpl: FetchLike = fetch as unknown as FetchLike, now = Date.now()): Promise<Forecast> {
  const get = async (model?: string): Promise<Record<string, any>> => {
    const res = await fetchImpl(forecastUrl(site, model), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as Record<string, any>;
    if (raw.error) throw new Error(String(raw.reason ?? "erreur Open-Meteo"));
    return raw;
  };
  // Hors de France, une seule demande : le modèle qu'Open-Meteo choisit pour la région.
  if (!inMeteoFranceArea(site)) {
    const f = normalize(await get().catch((e: Error) => {
      throw new Error(`Prévisions indisponibles : ${e?.message ?? "erreur inconnue"}`);
    }), REGIONAL, now);
    setHouseTz(f.timeZone);    return f;
  }
  const [g, m] = await Promise.allSettled([get(), get("meteofrance_seamless")]);
  if (g.status === "rejected" && m.status === "rejected") {
    throw new Error(`Prévisions indisponibles : ${(g.reason as Error)?.message ?? "erreur inconnue"}`);
  }
  if (g.status === "rejected") {
    // Météo-France seul : on s'en contente (jours au-delà de son horizon absents).
    const f = normalize((m as PromiseFulfilledResult<Record<string, any>>).value, "Météo-France (AROME / ARPEGE)", now);
    f.daily.forEach((d) => (d.source = "meteofrance"));
    setHouseTz(f.timeZone);    return f;
  }
  const mf = m.status === "fulfilled" ? m.value : null;
  const { raw, mfDays } = mergeRaw(g.value, mf);
  const label = mfDays.size ? "Météo-France (AROME / ARPEGE), puis modèle global" : REGIONAL;
  const f = normalize(raw, label, now);
  // Les jours retenus par normalize() suivent l'ordre de daily.time : on reporte la source.
  const times: number[] = raw.daily?.time ?? [];
  const keptIdx = times.map((_, i) => i).filter((i) => typeof raw.daily.temperature_2m_min?.[i] === "number" && typeof raw.daily.temperature_2m_max?.[i] === "number");
  f.daily.forEach((d, k) => (d.source = mfDays.has(keptIdx[k]!) ? "meteofrance" : "global"));
  setHouseTz(f.timeZone);  return f;
}

/* ---------- Normales de saison (projection du fioul au-delà des prévisions) ---------- */

export function archiveUrl(site: Site, now = Date.now()): string {
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  const p = new URLSearchParams({
    latitude: String(site.latitude),
    longitude: String(site.longitude),
    // Trois ans, jusqu'à 10 jours avant (l'archive a quelques jours de retard).
    start_date: day(now - 3 * 365.25 * 86400e3),
    end_date: day(now - 10 * 86400e3),
    daily: "temperature_2m_max,temperature_2m_min",
    timezone: site.timeZone ?? "auto",
  });
  if (site.elevation !== undefined) p.set("elevation", String(site.elevation));
  return `https://archive-api.open-meteo.com/v1/archive?${p.toString()}`;
}

/** Trois années passées, jour par jour (min / max), pour les normales de saison. */
export async function fetchPastDays(site: Site, fetchImpl: FetchLike = fetch as unknown as FetchLike, now = Date.now()): Promise<Array<{ date: string; tmin: number; tmax: number }>> {
  const res = await fetchImpl(archiveUrl(site, now), { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = (await res.json()) as Record<string, any>;
  if (raw.error) throw new Error(String(raw.reason ?? "erreur Open-Meteo"));
  const d = raw.daily ?? {};
  const dates: string[] = Array.isArray(d.time) ? d.time : [];
  const out: Array<{ date: string; tmin: number; tmax: number }> = [];
  dates.forEach((date, i) => {
    const tmin = num(at(d.temperature_2m_min, i));
    const tmax = num(at(d.temperature_2m_max, i));
    if (typeof date === "string" && tmin !== null && tmax !== null) out.push({ date, tmin, tmax });
  });
  return out;
}

export interface HouseOutlook {
  /** Nuits (jours) où la minimale passe sous 0 °C, dans les 7 prochains jours. */
  frostDays: Array<{ date: string; tmin: number }>;
  coldest: { date: string; tmin: number } | null;
  snowCm: number;
  snowDays: Array<{ date: string; snow: number }>;
  maxGust: { date: string; gust: number } | null;
  /** none | watch (gel léger) | warning (gel marqué : < -5 °C) */
  level: "none" | "watch" | "warning";
}

/** Ce que la météo des 7 jours implique pour une maison de montagne inoccupée. */
export function houseOutlook(f: Forecast): HouseOutlook {
  const week = f.daily.slice(0, 7);
  const frostDays = week.filter((d) => d.tmin < 0).map((d) => ({ date: d.date, tmin: d.tmin }));
  const coldest = week.length ? week.reduce((a, b) => (b.tmin < a.tmin ? b : a)) : null;
  const snowDays = week.filter((d) => d.snow >= 0.5).map((d) => ({ date: d.date, snow: d.snow }));
  const gusty = week.filter((d) => d.gust !== null) as Array<DayPoint & { gust: number }>;
  const maxGust = gusty.length ? gusty.reduce((a, b) => (b.gust > a.gust ? b : a)) : null;
  const level = coldest && coldest.tmin < -5 ? "warning" : frostDays.length ? "watch" : "none";
  return {
    frostDays,
    coldest: coldest ? { date: coldest.date, tmin: coldest.tmin } : null,
    snowCm: Math.round(week.reduce((s, d) => s + d.snow, 0) * 10) / 10,
    snowDays,
    maxGust: maxGust ? { date: maxGust.date, gust: maxGust.gust } : null,
    level,
  };
}
