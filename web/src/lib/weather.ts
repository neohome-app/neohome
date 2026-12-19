import { tr, locale } from "./i18n";
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Moon, Sun } from "@lucide/svelte";

const WMO: Record<number, string> = {
  0: tr("Ciel dégagé"), 1: tr("Plutôt dégagé"), 2: tr("Partiellement nuageux"), 3: tr("Couvert"), 45: tr("Brouillard"), 48: tr("Brouillard givrant"),
  51: tr("Bruine légère"), 53: tr("Bruine"), 55: tr("Bruine dense"), 56: tr("Bruine verglaçante"), 57: tr("Bruine verglaçante"),
  61: tr("Pluie faible"), 63: tr("Pluie"), 65: tr("Forte pluie"), 66: tr("Pluie verglaçante"), 67: tr("Pluie verglaçante"),
  71: tr("Neige faible"), 73: tr("Neige"), 75: tr("Forte neige"), 77: tr("Grains de neige"), 80: tr("Averses"), 81: tr("Averses"), 82: tr("Fortes averses"),
  85: tr("Averses de neige"), 86: tr("Fortes averses de neige"), 95: tr("Orage"), 96: tr("Orage et grêle"), 99: tr("Orage et grêle"),
};
export const wxLabel = (c: number) => WMO[c] ?? "–";

export function wxIcon(code: number, day = true) {
  if (code === 0 || code === 1) return day ? Sun : Moon;
  if (code === 2) return day ? CloudSun : CloudMoon;
  if (code === 3) return Cloud;
  if (code === 45 || code === 48) return CloudFog;
  if (code >= 51 && code <= 57) return CloudDrizzle;
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return CloudRain;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return CloudSnow;
  if (code >= 95) return CloudLightning;
  return Cloud;
}

/** Ce que renvoie /api/weather. */
export type WxHour = { t: number; temp: number; apparent: number | null; precipProb: number | null; precip: number; snow: number; code: number; wind: number | null; isDay: boolean };
export type WxDay = {
  date: string;
  code: number;
  tmin: number;
  tmax: number;
  precip: number;
  snow: number;
  precipProb: number | null;
  gust: number | null;
  sunrise: number | null;
  sunset: number | null;
  uv?: number | null;
  daylight?: number | null;
};
export type Wx = {
  fetchedAt: number;
  model: string;
  current: { temp: number; apparent: number | null; humidity: number | null; code: number; isDay: boolean; wind: number | null; gust: number | null; pressure?: number | null };
  hourly: WxHour[];
  daily: WxDay[];
  outlook: { frostDays: Array<{ date: string; tmin: number }>; coldest: { date: string; tmin: number } | null; snowCm: number; maxGust: { date: string; gust: number } | null; level: string };
};

/** Jour local AAAA-MM-JJ d'un instant (même format que les dates des prévisions). */
export const dayKey = (t: number) => new Date(t).toLocaleDateString("sv-SE");

/** Durée en « 9 h 05 ». */
export function hm(seconds: number): string {
  const m = Math.round(seconds / 60);
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

export const dayName = (d: string, i: number, long = false) =>
  i === 0 ? tr("Aujourd'hui") : i === 1 ? tr("Demain") : new Date(d + "T12:00").toLocaleDateString(locale, long ? { weekday: "long", day: "numeric", month: "long" } : { weekday: "short", day: "numeric" });
