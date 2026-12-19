/**
 * Loi du brûleur : combien de minutes de flamme (et d'allumages) par heure faut-il pour tenir la
 * maison au chaud, selon la température dehors.
 *
 *   minutes de brûleur par heure ≈ veille + k × (dedans − dehors des 6 dernières heures)
 *
 * - La veille, c'est ce que brûle la chaudière vannes fermées, pour garder son eau chaude (et le
 *   ballon) : on la mesure la nuit, quand la pièce de référence refroidit.
 * - k s'apprend sur les heures de maintien : pièce de référence autour du confort et stable, en journée.
 * - Les allumages suivent : minutes ÷ durée moyenne d'une flamme.
 *
 * Elle ne vaut que pour un même réglage du thermostat de la chaudière (aquastat) : passer de 4 à 6
 * change la veille et la vitesse de chauffe. On n'apprend donc que depuis le dernier changement.
 */
import { hourFloor, hourly, type Pt } from "./heatModel.js";

import { tzFormat } from "../tz.js";
const H = 3600e3;

export interface BurnerLawInput {
  /** Brûleur en marche (1) ou non (0), à chaque changement. */
  burner: Pt[];
  /** Température dehors (mesures). */
  outside: Pt[];
  /** Température de la pièce de référence (sonde), ou moyenne des sondes. */
  inside: Pt[];
  from: number;
  to: number;
  /** Température de confort visée (20 °C par défaut). */
  comfort: number;
}

export interface BurnerLaw {
  from: number;
  to: number;
  /** Vannes fermées : ce que la chaudière brûle pour rester chaude. */
  standby: { minPerHour: number; ignitionsPerHour: number; hours: number; measured: boolean };
  /** Minutes de brûleur par heure en plus, par degré d'écart dedans / dehors. */
  perDegree: number;
  /** Durée moyenne d'une flamme (min). */
  flameMin: number;
  /** Heures de maintien qui ont servi. */
  hours: number;
  /** Températures dehors rencontrées pendant ces heures : au-delà, c'est extrapolé. */
  outsideSeen: [number, number];
  r2: number;
  /** Écart moyen d'une heure à l'autre (min). */
  spread: number;
  comfort: number;
  /** À quelques températures dehors, pour tenir le confort. */
  table: Array<{ outside: number; minPerHour: number; ignitionsPerHour: number; hoursPerDay: number; extrapolated: boolean }>;
}

export const LAW = { minMaintainHours: 8, minStandbyHours: 4, outsideLagH: 6, stableDeg: 0.35 };
export const LAW_TABLE = [10, 5, 0, -5];

const HOUR_FMT = () => tzFormat("en-GB", { hour: "2-digit", hourCycle: "h23" });
const localHour = (t: number) => Number(HOUR_FMT().format(t));
const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Minutes de brûleur et allumages, heure par heure, de `from` (arrondi à l'heure) à `to`. */
export function burnerHours(burner: Pt[], from: number, to: number): { minutes: number[]; ignitions: number[] } {
  const start = hourFloor(from);
  const n = Math.max(0, Math.floor((to - start) / H));
  const minutes = new Array<number>(n).fill(0);
  const ignitions = new Array<number>(n).fill(0);
  const pts = [...burner].sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < pts.length; i++) {
    const [t, v] = pts[i]!;
    if (!v) continue;
    const prevOn = i > 0 && !!pts[i - 1]![1];
    const k0 = Math.floor((t - start) / H);
    if (!prevOn && k0 >= 0 && k0 < n) ignitions[k0]!++;
    const end = Math.min(i + 1 < pts.length ? pts[i + 1]![0] : to, start + n * H);
    for (let a = Math.max(t, start); a < end; ) {
      const k = Math.floor((a - start) / H);
      const b = Math.min(end, start + (k + 1) * H);
      minutes[k]! += (b - a) / 60e3;
      a = b;
    }
  }
  return { minutes, ignitions };
}

export function learnBurnerLaw(input: BurnerLawInput): BurnerLaw | null {
  const start = hourFloor(input.from);
  const { minutes, ignitions } = burnerHours(input.burner, start, input.to);
  const n = minutes.length;
  if (n < 24) return null;
  const end = start + n * H;
  const out = hourly(input.outside, start - LAW.outsideLagH * H, end, 4);
  const inn = hourly(input.inside, start - H, end, 3);
  const lagged = (k: number) => {
    // Dehors moyen des 6 heures qui précèdent la fin de l'heure k (la maison a de l'inertie).
    let s = 0;
    let c = 0;
    for (let j = k + 1; j <= k + LAW.outsideLagH; j++) {
      const v = out[j];
      if (v !== null && v !== undefined) {
        s += v;
        c++;
      }
    }
    return c ? s / c : null;
  };
  const standby: number[] = [];
  const standbyIgn: number[] = [];
  const maintain: Array<{ x: number; y: number; out: number }> = [];
  for (let k = 0; k < n; k++) {
    const t0 = inn[k];
    const t1 = inn[k + 1];
    if (t0 === null || t0 === undefined || t1 === null || t1 === undefined) continue;
    const dT = t1 - t0;
    const h = localHour(start + k * H);
    if (h < 6 && dT <= 0.05) {
      standby.push(minutes[k]!);
      standbyIgn.push(ignitions[k]!);
      continue;
    }
    const o = lagged(k);
    const mid = (t0 + t1) / 2;
    if (o === null || h < 7 || h > 22 || Math.abs(dT) > LAW.stableDeg) continue;
    if (mid < input.comfort - 0.4 || mid > input.comfort + 1.4) continue;
    maintain.push({ x: mid - o, y: minutes[k]!, out: o });
  }
  if (maintain.length < LAW.minMaintainHours) return null;
  const totalMin = minutes.reduce((s, x) => s + x, 0);
  const totalIgn = ignitions.reduce((s, x) => s + x, 0);
  const flameMin = totalIgn ? totalMin / totalIgn : 3;
  const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
  let base: number;
  let measured = true;
  if (standby.length >= LAW.minStandbyHours) base = mean(standby);
  else {
    // Pas de nuit exploitable : le quart le plus bas des heures.
    const sorted = [...minutes].sort((a, b) => a - b);
    base = mean(sorted.slice(0, Math.max(1, Math.floor(sorted.length / 4))));
    measured = false;
  }
  // Pente qui part de la veille : jamais moins que la veille, même par temps doux.
  const sxx = maintain.reduce((s, p) => s + p.x * p.x, 0);
  const sxy = maintain.reduce((s, p) => s + p.x * (p.y - base), 0);
  if (sxx <= 0) return null;
  const k = Math.max(0, sxy / sxx);
  const ys = maintain.map((p) => p.y);
  const my = mean(ys);
  const ssTot = ys.reduce((s, y) => s + (y - my) ** 2, 0);
  const ssRes = maintain.reduce((s, p) => s + (p.y - base - k * p.x) ** 2, 0);
  const outs = maintain.map((p) => p.out);
  const seen: [number, number] = [r1(Math.min(...outs)), r1(Math.max(...outs))];
  const table = LAW_TABLE.map((o) => {
    const m = Math.min(60, base + k * (input.comfort - o));
    return { outside: o, minPerHour: r1(m), ignitionsPerHour: r1(m / flameMin), hoursPerDay: r1((m * 24) / 60), extrapolated: o < seen[0] - 1 || o > seen[1] + 1 };
  });
  return {
    from: start,
    to: end,
    standby: { minPerHour: r1(base), ignitionsPerHour: r1(standby.length ? mean(standbyIgn) : base / flameMin), hours: standby.length, measured },
    perDegree: r2(k),
    flameMin: r1(flameMin),
    hours: maintain.length,
    outsideSeen: seen,
    r2: ssTot > 0 ? r2(Math.max(0, 1 - ssRes / ssTot)) : 0,
    spread: r1(Math.sqrt(ssRes / maintain.length)),
    comfort: input.comfort,
    table,
  };
}
