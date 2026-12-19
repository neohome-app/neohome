import { tr } from "./i18n";
/** Phases de la lune, calculées ici (pas besoin d'un service en ligne). */
const SYNODIC = 29.530588853;
/** Nouvelle lune du 6 janvier 2000, 18 h 14 UTC. */
const NEW_MOON_REF = 947182440000;
const DAY = 86_400_000;

/** Âge de la lune en jours (0 = nouvelle lune, ≈ 14,8 = pleine lune). */
export function moonAge(t: number): number {
  const days = (t - NEW_MOON_REF) / DAY;
  return ((days % SYNODIC) + SYNODIC) % SYNODIC;
}

/** Fraction du cycle, de 0 (nouvelle lune) à 1. */
export const moonFraction = (t: number) => moonAge(t) / SYNODIC;

/** Part éclairée du disque, de 0 à 1. */
export const moonLight = (t: number) => (1 - Math.cos((2 * Math.PI * moonAge(t)) / SYNODIC)) / 2;

export function moonPhase(t: number): string {
  const a = moonFraction(t);
  if (a < 0.0339 || a >= 0.9661) return tr("Nouvelle lune");
  if (a < 0.2161) return tr("Premier croissant");
  if (a < 0.2839) return tr("Premier quartier");
  if (a < 0.4661) return tr("Gibbeuse croissante");
  if (a < 0.5339) return tr("Pleine lune");
  if (a < 0.7161) return tr("Gibbeuse décroissante");
  if (a < 0.7839) return tr("Dernier quartier");
  return tr("Dernier croissant");
}

/** Date de la prochaine phase (0 = nouvelle lune, 0,5 = pleine lune) après t. */
export function nextPhase(t: number, fraction: number): number {
  let wait = fraction * SYNODIC - moonAge(t);
  if (wait <= 0.2) wait += SYNODIC;
  return t + wait * DAY;
}

/**
 * Tracé SVG de la partie éclairée (hémisphère nord : croissante à droite).
 * Le disque est centré en (r, r).
 */
export function moonPath(t: number, r: number): string {
  const a = moonFraction(t);
  const waxing = a < 0.5;
  const k = Math.cos(2 * Math.PI * a);
  const rx = Math.abs(k) * r;
  const outer = waxing ? 1 : 0;
  const term = waxing === k < 0 ? 1 : 0;
  return `M ${r} 0 A ${r} ${r} 0 0 ${outer} ${r} ${2 * r} A ${rx.toFixed(2)} ${r} 0 0 ${term} ${r} 0 Z`;
}
