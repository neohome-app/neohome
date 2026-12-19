/**
 * Conservation des sauvegardes (« grand-père / père / fils ») : la plus récente de chacun des
 * 7 derniers jours, de chacune des 4 dernières semaines et de chacun des 6 derniers mois.
 * Ça fait au plus 17 fichiers, et on peut remonter jusqu'à 6 mois en arrière.
 */

export const RETENTION = { days: 7, weeks: 4, months: 6 };

/** « neohome-20261105-0330.nhb » → instant (heure de Paris approximée en UTC, suffisant pour trier). */
export function stampOf(name: string): number | null {
  const m = name.match(/^neohome-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})\./);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

function isoWeek(t: number) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const first = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return `${d.getUTCFullYear()}-W${1 + Math.round(((d.getTime() - first.getTime()) / 864e5 - 3 + ((first.getUTCDay() + 6) % 7)) / 7)}`;
}

/** Les noms à garder ; les autres (sauvegardes NeoHome reconnues) peuvent être supprimés. */
export function toKeep(names: string[], policy = RETENTION): Set<string> {
  const dated = names
    .map((n) => ({ n, t: stampOf(n) }))
    .filter((x): x is { n: string; t: number } => x.t !== null)
    .sort((a, b) => b.t - a.t);
  const keep = new Set<string>();
  const pick = (key: (t: number) => string, count: number) => {
    const seen = new Set<string>();
    for (const { n, t } of dated) {
      const k = key(t);
      if (seen.has(k)) continue;
      if (seen.size >= count) break;
      seen.add(k);
      keep.add(n);
    }
  };
  pick((t) => new Date(t).toISOString().slice(0, 10), policy.days);
  pick(isoWeek, policy.weeks);
  pick((t) => new Date(t).toISOString().slice(0, 7), policy.months);
  return keep;
}

export function toDelete(names: string[], policy = RETENTION): string[] {
  const keep = toKeep(names, policy);
  return names.filter((n) => stampOf(n) !== null && !keep.has(n));
}
