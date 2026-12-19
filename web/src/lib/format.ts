import { locale, tr } from "./i18n";
const nf1 = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });

export const deg = (v: unknown, digits = 1) => (typeof v === "number" ? `${digits ? nf1.format(v) : nf0.format(v)}°` : "–");
export const num = (v: unknown, digits = 1) => (typeof v === "number" ? (digits ? nf1.format(v) : nf0.format(v)) : "–");

export function ago(t: number | null | undefined, now = Date.now()): string {
  if (!t) return tr("jamais");
  const s = Math.max(0, (now - t) / 1000);
  if (s < 45) return tr("à l'instant");
  if (s < 90) return tr("il y a 1 min");
  if (s < 3600) return tr("il y a {s} min", { s: Math.round(s / 60) });
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return m && h < 6 ? tr("il y a {h} h {m}", { h, m: String(m).padStart(2, "0") }) : tr("il y a {h} h", { h });
  }
  const d = Math.round(s / 86400);
  return d === 1 ? tr("hier") : d < 30 ? tr("il y a {d} jours", { d }) : new Date(t).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
}

/** Âge court pour un badge : « 12 min », « 5 h », « 2 j ». */
export function age(t: number | null | undefined, now = Date.now()): string {
  if (!t) return "?";
  const m = Math.max(0, (now - t) / 60000);
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h`;
  return tr("{d} j", { d: Math.round(m / 1440) });
}
export const time = (t: number) => new Date(t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
export const dateTime = (t: number) => new Date(t).toLocaleString(locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const minutes = (m: number) => (m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, "0")}`);

/**
 * Échelle thermique : chaque température a sa couleur, de la glace à la braise.
 * C'est elle qui colore les pièces, les courbes et les cadrans.
 */
const STOPS: Array<[number, [number, number, number]]> = [
  [-8, [58, 76, 192]],
  [2, [47, 143, 234]],
  [9, [72, 186, 200]],
  [14, [118, 196, 140]],
  [18, [236, 191, 72]],
  [21, [255, 128, 52]],
  [25, [226, 62, 52]],
];
export function thermal(t: number | null | undefined, alpha = 1): string {
  if (typeof t !== "number") return alpha === 1 ? "var(--ink-3)" : `rgb(138 148 162 / ${alpha})`;
  const s = STOPS;
  let i = 0;
  while (i < s.length - 2 && t > s[i + 1]![0]) i++;
  const [t0, c0] = s[i]!;
  const [t1, c1] = s[i + 1]!;
  const k = Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));
  const c = c0.map((v, j) => Math.round(v + (c1[j]! - v) * k));
  return `rgb(${c[0]} ${c[1]} ${c[2]} / ${alpha})`;
}
export const THERMAL_STOPS = STOPS;

export const MODE_FR: Record<string, string> = { off: tr("Arrêt"), heat: tr("Confort"), eco: tr("Éco"), boost: "Boost" };
export const ZW_MODE: Record<number, string> = { 0: "off", 1: "heat", 11: "eco", 15: "boost" };
