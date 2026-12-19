/**
 * Modèle de chauffe : heures de brûleur selon les températures dedans et dehors.
 *
 * Méthode des degrés-jours à base variable (CalTRACK / OpenEEmeter), adaptée au fioul et rendue
 * apprenante :
 *
 *   heures de brûleur = base × durée/24 + k × Σ_h max(0, dedans_h − marge − dehors lissé_h)
 *                       + c × (dedans fin − dedans début)
 *
 *  - base  : ce que la chaudière brûle même sans demande (maintien en température, eau chaude) ;
 *  - k     : heures de brûleur par degré-heure (isolation de la maison, puissance du brûleur) ;
 *  - marge : apports gratuits (soleil, occupants, appareils) — la maison ne chauffe que quand
 *            dehors passe sous « dedans − marge ». Trouvée par recherche sur une grille, comme
 *            le point d'équilibre de CalTRACK ;
 *  - c     : chaleur stockée dans les murs (heures de brûleur pour monter la maison de 1 °C) ;
 *            c / k = constante de temps de la maison (h) ;
 *  - dehors lissé : moyenne glissante exponentielle (≈ 12 h) ;
 *  - fenêtres de 6 h : un résultat dès les premières heures de mesure ;
 *  - règle de départ (degrés-jours des chauffagistes, marge 3 °C) qui s'efface à mesure que les
 *    mesures arrivent ; mesures récentes plus lourdes (demi-vie 21 jours) ;
 *  - projection : la température dedans est simulée (consigne suivie avec l'inertie : hors-gel =
 *    refroidissement gratuit, puis 8 °C tenus).
 *
 * On apprend sur les heures de brûleur (mesurées par la prise), pas sur les litres : la jauge sert
 * seulement à caler le débit (L/h). Le modèle sert aussi à boucher les trous de la prise.
 */

import { tzFormat } from "../tz.js";

export type Pt = [number, number];
export type Series = Array<number | null>;

export const H = 3600e3;
/** Constante de temps de la maison pour lisser la température dehors (h). */
export const TAU_H = 12;
/** Marges essayées (°C). */
export const MARGINS = Array.from({ length: 17 }, (_, i) => i * 0.5);

export const hourFloor = (t: number) => Math.floor(t / H) * H;

/**
 * Une valeur par heure de [from, to) (heures pleines) : moyenne des mesures de l'heure, sinon la
 * dernière mesure si elle a moins de `maxHoldH` heures, sinon null.
 */
export function hourly(points: Pt[], from: number, to: number, maxHoldH = 3): Series {
  const start = hourFloor(from);
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const out: Series = [];
  let i = 0;
  let last: Pt | null = null;
  while (i < pts.length && pts[i]![0] < start) last = pts[i++]!;
  for (let h = start; h < to; h += H) {
    let sum = 0;
    let n = 0;
    while (i < pts.length && pts[i]![0] < h + H) {
      sum += pts[i]![1];
      n++;
      last = pts[i++]!;
    }
    if (n) out.push(sum / n);
    else if (last && h - last[0] <= maxHoldH * H) out.push(last[1]);
    else out.push(null);
  }
  return out;
}

/** Moyenne glissante exponentielle heure par heure (les trous gardent la dernière valeur lissée). */
export function smooth(series: Series, tauH = TAU_H): Series {
  const a = 1 - Math.exp(-1 / tauH);
  let s: number | null = null;
  return series.map((v) => {
    if (v !== null) s = s === null ? v : s + a * (v - s);
    return s;
  });
}

/** Moyenne heure par heure de plusieurs séries (ignore les trous). */
export function meanSeries(list: Series[], length: number): Series {
  const out: Series = [];
  for (let i = 0; i < length; i++) {
    let sum = 0;
    let n = 0;
    for (const s of list) {
      const v = s[i];
      if (v !== null && v !== undefined) {
        sum += v;
        n++;
      }
    }
    out.push(n ? sum / n : null);
  }
  return out;
}

/** Degrés-heures d'une période (null si moins de 80 % des heures ont dedans et dehors). */
export function degreeHoursOf(inside: Series, outside: Series, margin: number): number | null {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < inside.length; i++) {
    const a = inside[i];
    const b = outside[i];
    if (a === null || a === undefined || b === null || b === undefined) continue;
    sum += Math.max(0, a - margin - b);
    n++;
  }
  if (!inside.length || n < 0.8 * inside.length) return null;
  return (sum * inside.length) / n;
}

export interface WindowObs {
  /** Heures de brûleur mesurées sur la fenêtre. */
  hours: number;
  /** Température dedans heure par heure, avec la valeur de fin : durée + 1 valeurs. */
  inside: Series;
  /** Température dehors lissée heure par heure (durée valeurs). */
  outside: Series;
  /** Âge de la fin de la fenêtre (jours), pour la pondération. */
  ageDays: number;
}

export interface HeatModel {
  /** Heures de brûleur par jour sans demande (maintien en température, eau chaude). */
  base: number;
  /** Heures de brûleur par degré-heure d'écart (pertes de la maison). */
  k: number;
  /** Apports gratuits (°C). */
  margin: number;
  /** Heures de brûleur pour monter la maison de 1 °C (chaleur stockée dans les murs). */
  c: number;
  /** Fenêtres de 6 h apprises. */
  windows: number;
  /** Part de la variation expliquée (0–1). */
  r2: number;
  /** Erreur type sur une fenêtre (h). */
  rmse: number;
  /** Heures de brûleur moyennes par jour sur l'apprentissage. */
  meanHours: number;
  /** Écart relatif à attendre sur une semaine (fourchette). */
  spread: number;
  /** Poids de la règle de départ face aux mesures (1 = que la règle, 0 = que les mesures). */
  priorShare: number;
}

/** Fenêtre d'apprentissage (h). */
export const WINDOW_H = 6;
/** Demi-vie du poids des mesures : le modèle suit l'hiver, les travaux… */
export const LEARN_HALF_LIFE_DAYS = 21;
/** Poids de la règle de départ, en fenêtres de 6 h (2 jours) : elle s'efface à mesure que les mesures arrivent. */
export const PRIOR_WINDOWS = 8;
/** Règle de départ (degrés-jours des chauffagistes) : on chauffe quand dehors < dedans − 3 °C. */
export const PRIOR_MARGIN = 3;
/** Constante de temps de départ d'une maison en pierre (h) : c = k × τ. */
export const PRIOR_TAU_H = 30;

const sumOf = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Résout A·x = b (petit système, pivot de Gauss) ; null si singulier. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
    if (Math.abs(M[piv]![col]!) < 1e-12) return null;
    [M[col], M[piv]] = [M[piv]!, M[col]!];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r]![col]! / M[col]![col]!;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

function invert(A: number[][]): number[][] | null {
  const n = A.length;
  const cols: number[][] = [];
  for (let j = 0; j < n; j++) {
    const e = Array.from({ length: n }, (_, i) => (i === j ? 1 : 0));
    const x = solve(A, e);
    if (!x) return null;
    cols.push(x);
  }
  return A.map((_, i) => cols.map((col) => col[i]!));
}

/** Régresseurs d'une fenêtre : [part de jour, degrés-heures, montée dedans]. */
function features(w: WindowObs, margin: number): [number, number, number] | null {
  const dur = w.outside.length;
  const dh = degreeHoursOf(w.inside.slice(0, dur), w.outside, margin);
  const a = w.inside[0];
  const b = w.inside[dur];
  if (dh === null || a === null || a === undefined || b === null || b === undefined) return null;
  return [dur / 24, dh, b - a];
}

/**
 * Apprentissage continu : moindres carrés pondérés (les mesures récentes comptent plus), tirés vers
 * la règle de départ tant qu'il y a peu de mesures (régression « ridge » bayésienne). Donne un
 * résultat dès les premières fenêtres, qui s'affine à chaque nouvelle mesure.
 *
 *   heures de brûleur = base × durée/24 + k × degrés-heures(marge) + c × (dedans fin − dedans début)
 *
 * La marge est cherchée sur une grille ; à précision égale (à 2 % près), on garde la plus proche
 * de la règle de départ (3 °C).
 */
export function learnHeatModel(windows: WindowObs[], margins = MARGINS): HeatModel | null {
  if (!windows.length) return null;
  const weightOf = (w: WindowObs) => 0.5 ** (Math.max(0, w.ageDays) / LEARN_HALF_LIFE_DAYS);
  // Règle de départ : k tel que la consommation moyenne soit expliquée par les degrés-heures à 3 °C.
  const at3 = windows.map((w) => ({ w: weightOf(w), f: features(w, PRIOR_MARGIN), y: w.hours })).filter((x) => x.f !== null);
  const dh3 = sumOf(at3.map((x) => x.w * x.f![1]));
  if (!at3.length || dh3 <= 0) return null;
  const k0 = sumOf(at3.map((x) => x.w * x.y)) / dh3;
  const prior = [0, k0, k0 * PRIOR_TAU_H];

  type Fit = { theta: number[]; sse: number; score: number; W: number; margin: number; n: number; cov: number[][]; sigma2: number; my: number; sst: number; lambda: number[]; rows: Array<{ w: number; f: number[]; y: number }> };
  const fits: Fit[] = [];
  for (const margin of margins) {
    const rows = windows
      .map((w) => ({ w: weightOf(w), f: features(w, margin), y: w.hours }))
      .filter((r): r is { w: number; f: [number, number, number]; y: number } => r.f !== null);
    if (!rows.length) continue;
    const W = sumOf(rows.map((r) => r.w));
    // Force de la règle de départ, colonne par colonne, à l'échelle des mesures. La base (veille de
    // la chaudière) n'a pas de valeur de départ fiable (0 par défaut) : on la laisse apprendre vite.
    // La règle s'efface à mesure que les mesures s'accumulent (W = nombre de fenêtres pondérées).
    const fade = PRIOR_WINDOWS / (PRIOR_WINDOWS + W);
    const lambda = [0, 1, 2].map((j) => fade * (j === 0 ? 0.25 : 1) * PRIOR_WINDOWS * Math.max(1e-6, sumOf(rows.map((r) => r.w * r.f[j]! ** 2)) / W));
    let active = [0, 1, 2];
    let theta = [0, 0, 0];
    let AInv: number[][] | null = null;
    for (let iter = 0; iter < 4; iter++) {
      const A = active.map((i) => active.map((j) => sumOf(rows.map((r) => r.w * r.f[i]! * r.f[j]!)) + (i === j ? lambda[i]! : 0)));
      const b = active.map((i) => sumOf(rows.map((r) => r.w * r.f[i]! * r.y)) + lambda[i]! * prior[i]!);
      const x = solve(A, b);
      if (!x) break;
      theta = [0, 0, 0];
      active.forEach((i, j) => (theta[i] = x[j]!));
      AInv = invert(A);
      // Rien de négatif : pas de consommation négative, pas de maison qui chauffe en refroidissant.
      const neg = active.filter((i) => theta[i]! < 0);
      if (!neg.length) break;
      active = active.filter((i) => !neg.includes(i));
      neg.forEach((i) => (theta[i] = 0));
    }
    if (!(theta[1]! > 0) || !AInv) continue;
    const resid = rows.map((r) => r.y - sumOf(r.f.map((v, j) => v * theta[j]!)));
    const sse = sumOf(rows.map((r, i) => r.w * resid[i]! ** 2));
    const my = sumOf(rows.map((r) => r.w * r.y)) / W;
    const sst = sumOf(rows.map((r) => r.w * (r.y - my) ** 2));
    const sigma2 = Math.max(0.05 ** 2, (sse + sumOf(active.map((i) => lambda[i]! * (theta[i]! - prior[i]!) ** 2))) / Math.max(1, W));
    // Covariance des paramètres (colonnes actives), étendue à 3×3.
    const cov = [0, 1, 2].map((i) => [0, 1, 2].map((j) => {
      const a = active.indexOf(i);
      const b = active.indexOf(j);
      return a >= 0 && b >= 0 ? sigma2 * AInv![a]![b]! : 0;
    }));
    // Score : écarts aux mesures + écart à la règle de départ (pèse tant qu'il y a peu de mesures).
    const score = sse + sumOf([0, 1, 2].map((i) => lambda[i]! * (theta[i]! - prior[i]!) ** 2));
    fits.push({ theta, sse, score, W, margin, n: rows.length, cov, sigma2, my, sst, lambda, rows });
  }
  if (!fits.length) return null;
  // À score quasi égal (2 % de la variation des mesures près), on garde la marge la plus proche de la règle.
  const minScore = Math.min(...fits.map((f) => f.score));
  const tol = 0.02 * Math.max(...fits.map((f) => f.sst)) + 1e-9;
  const best = fits.filter((f) => f.score <= minScore + tol).sort((a, b) => Math.abs(a.margin - PRIOR_MARGIN) - Math.abs(b.margin - PRIOR_MARGIN))[0]!;
  const [base, k, c] = best.theta as [number, number, number];

  // Fourchette sur une semaine type : incertitude des paramètres + aléas de chaque fenêtre.
  const meanDh = sumOf(best.rows.map((r) => r.w * r.f[1]!)) / best.W;
  const perWeek = (7 * 24) / WINDOW_H;
  const xw = [7, meanDh * perWeek, 0];
  const pred = base * xw[0]! + k * xw[1]!;
  const varParams = sumOf([0, 1, 2].map((i) => sumOf([0, 1, 2].map((j) => xw[i]! * best.cov[i]![j]! * xw[j]!))));
  const variance = varParams + perWeek * best.sigma2;
  const spread = pred > 0 ? Math.min(0.6, Math.max(0.08, Math.sqrt(variance) / pred)) : 0.6;
  // Part de la règle de départ : poids de la règle face au poids des mesures (colonne k).
  const priorShare = best.lambda[1]! / (best.lambda[1]! + sumOf(best.rows.map((r) => r.w * r.f[1]! ** 2)));

  return {
    base,
    k,
    margin: best.margin,
    c,
    windows: best.n,
    r2: best.sst > 0 ? Math.max(0, 1 - best.sse / best.sst) : 0,
    rmse: Math.sqrt(best.sse / best.W),
    meanHours: best.my / (WINDOW_H / 24),
    spread,
    priorShare,
  };
}

/** Heures de brûleur pour une heure en régime établi (dedans, dehors lissé). */
export const hourHours = (m: Pick<HeatModel, "base" | "k" | "margin">, inside: number, outside: number) => m.base / 24 + m.k * Math.max(0, inside - m.margin - outside);

/**
 * Heures de brûleur d'une heure mesurée (dedans début → fin) : régime établi plus la chaleur
 * stockée ou rendue par les murs, entre 0 et 1 h.
 */
export const hourBurn = (m: HeatModel, insideStart: number, insideEnd: number, outside: number) =>
  Math.min(1, Math.max(0, hourHours(m, insideStart, outside) + m.c * (insideEnd - insideStart)));

/**
 * Simulation heure par heure : la maison suit la consigne avec son inertie. Monter coûte du
 * brûleur (au plus 1 h par heure) ; descendre est gratuit (le brûleur s'arrête, les murs rendent
 * leur chaleur), jusqu'à la consigne qu'on tient ensuite. Rend, pour chaque heure, les heures de
 * brûleur et la température dedans en fin d'heure.
 */
export function simulateHouse(m: HeatModel, startInside: number, steps: Array<{ target: number; outside: number }>): Array<{ burn: number; inside: number }> {
  let t = startInside;
  const out: Array<{ burn: number; inside: number }> = [];
  const c = m.c > 0.05 ? m.c : 0;
  const cap = 1 - m.base / 24;
  for (const s of steps) {
    const loss = m.k * Math.max(0, t - m.margin - s.outside);
    let heat: number;
    if (c === 0) {
      t = s.target;
      heat = Math.min(cap, m.k * Math.max(0, t - m.margin - s.outside));
    } else {
      // Ce qu'il faut pour finir l'heure pile à la consigne, entre 0 (on laisse refroidir) et la
      // puissance du brûleur.
      heat = Math.min(cap, Math.max(0, loss + c * (s.target - t)));
      t += (heat - loss) / c;
    }
    out.push({ burn: m.base / 24 + heat, inside: t });
  }
  return out;
}

/** Heures de brûleur de la simulation, heure par heure. */
export const simulateBurn = (m: HeatModel, startInside: number, steps: Array<{ target: number; outside: number }>) => simulateHouse(m, startInside, steps).map((x) => x.burn);

/* ---------- Températures à venir ---------- */

/** Normales de saison : [min, max] moyens par jour de l'année (« MM-JJ »). */
export type Normals = Record<string, [number, number]>;

// Formateurs créés une fois (en créer un par appel coûte cher sur le Pi : 4 000 heures projetées).
const DATE_FMT = () => tzFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" });
const HOUR_FMT = () => tzFormat("en-GB", { hour: "2-digit", hourCycle: "h23" });
const parisDate = (t: number) => DATE_FMT().format(t);
const parisHour = (t: number) => Number(HOUR_FMT().format(t)) % 24;

/** Profil d'une journée : minimum vers 6 h, maximum vers 15 h. */
export function dayProfile(tmin: number, tmax: number, hour: number): number {
  const mean = (tmin + tmax) / 2;
  const amp = (tmax - tmin) / 2;
  return mean + amp * Math.cos((2 * Math.PI * (hour - 15)) / 24);
}

export interface FutureSources {
  /** Prévisions heure par heure [t, °C] (48 h). */
  hourly?: Pt[];
  /** Prévisions jour par jour (16 jours) : date « AAAA-MM-JJ », min, max. */
  daily?: Array<{ date: string; tmin: number; tmax: number }>;
  normals?: Normals | null;
}

export interface FutureHour {
  t: number;
  temp: number;
  source: "hourly" | "daily" | "normals";
}

/** Température dehors heure par heure à partir de `from`, tant qu'une source la donne. */
export function futureOutside(from: number, hours: number, src: FutureSources): FutureHour[] {
  const byHour = new Map<number, number>();
  for (const [t, v] of src.hourly ?? []) byHour.set(hourFloor(t), v);
  const byDay = new Map((src.daily ?? []).map((d) => [d.date, d] as const));
  const out: FutureHour[] = [];
  for (let i = 0, t = hourFloor(from); i < hours; i++, t += H) {
    const h = byHour.get(t);
    if (h !== undefined) {
      out.push({ t, temp: h, source: "hourly" });
      continue;
    }
    const date = parisDate(t);
    const d = byDay.get(date);
    if (d) {
      out.push({ t, temp: dayProfile(d.tmin, d.tmax, parisHour(t)), source: "daily" });
      continue;
    }
    const n = src.normals?.[date.slice(5)] ?? (date.slice(5) === "02-29" ? src.normals?.["02-28"] : undefined);
    if (n) {
      out.push({ t, temp: dayProfile(n[0], n[1], parisHour(t)), source: "normals" });
      continue;
    }
    break;
  }
  return out;
}

/**
 * Normales de saison à partir d'années passées (archive Open-Meteo, jour par jour) :
 * moyenne des min / max sur ±7 jours autour de chaque date, toutes années confondues.
 */
export function buildNormals(days: Array<{ date: string; tmin: number; tmax: number }>): Normals {
  // Calendrier d'une année bissextile : 366 cases.
  const keys: string[] = [];
  for (let t = Date.UTC(2024, 0, 1); t < Date.UTC(2025, 0, 1); t += 24 * H) keys.push(new Date(t).toISOString().slice(5, 10));
  const index = new Map(keys.map((k, i) => [k, i] as const));
  const acc = keys.map(() => ({ min: 0, max: 0, n: 0 }));
  for (const d of days) {
    const i = index.get(d.date.slice(5));
    if (i === undefined || !Number.isFinite(d.tmin) || !Number.isFinite(d.tmax)) continue;
    acc[i]!.min += d.tmin;
    acc[i]!.max += d.tmax;
    acc[i]!.n++;
  }
  const out: Normals = {};
  keys.forEach((k, i) => {
    let min = 0;
    let max = 0;
    let n = 0;
    for (let j = -7; j <= 7; j++) {
      const a = acc[(i + j + keys.length) % keys.length]!;
      min += a.min;
      max += a.max;
      n += a.n;
    }
    if (n) out[k] = [Math.round((min / n) * 10) / 10, Math.round((max / n) * 10) / 10];
  });
  return out;
}
