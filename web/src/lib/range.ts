/** Durée de chaque période proposée au-dessus d'une courbe. */
export const RANGE_MS: Record<string, number> = { "6h": 6 * 3_600_000, "24h": 24 * 3_600_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };

/**
 * Les bornes de l'axe du temps pour une période : toute la période, jusqu'à maintenant. Sans elles, l'axe se
 * cale sur les seuls relevés présents, et un appareil relevé depuis dix minutes montre la même courbe en
 * « 24 h », « Semaine » et « Mois ».
 */
export function timeWindow(range: string, now = Date.now()): { min: number; max: number } | Record<string, never> {
  const span = RANGE_MS[range];
  return span ? { min: now - span, max: now } : {};
}

/** Quand les relevés ne couvrent pas la moitié de la période, le moment où ils commencent ; sinon null. */
export function startsLate(points: Array<[number, number]>, range: string, now = Date.now()): number | null {
  const span = RANGE_MS[range];
  const first = points[0]?.[0];
  return span && first !== undefined && first > now - span / 2 ? first : null;
}
