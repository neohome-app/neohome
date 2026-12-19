/**
 * Les manœuvres d'un volet, reconstituées à partir de l'historique de sa position (0 = fermé,
 * 100 = ouvert). Les relevés qui se suivent dans le même sens, à moins de `mergeMs` d'écart,
 * forment une seule manœuvre ; un trajet de moins de `minTravel` % (dérive, arrondi) ne compte pas.
 * On ne sait pas qui a donné l'ordre (télécommande, scénario, appli) : on compte ce que le volet a fait.
 */
export interface CoverMove {
  /** Début de la manœuvre (premier relevé qui a bougé). */
  t: number;
  dir: "up" | "down";
  from: number;
  to: number;
}

export interface CoverMovesReport {
  today: { up: number; down: number };
  total: { up: number; down: number };
  /** Un jour par ligne, du plus ancien au plus récent ; les jours sans manœuvre sont présents (0). */
  days: Array<{ day: string; up: number; down: number }>;
  /** Les dernières manœuvres, la plus récente en premier. */
  recent: CoverMove[];
}

export function coverMoves(
  points: Array<[number, number]>,
  opts: { since: number; now?: number; dayKey: (t: number) => string; mergeMs?: number; minTravel?: number; recent?: number },
): CoverMove[] {
  const merge = opts.mergeMs ?? 3 * 60e3;
  const minTravel = opts.minTravel ?? 5;
  const moves: CoverMove[] = [];
  let prev: number | null = null;
  let cur: (CoverMove & { last: number }) | null = null;
  const close = () => {
    if (cur && Math.abs(cur.to - cur.from) >= minTravel && cur.t >= opts.since) moves.push({ t: cur.t, dir: cur.dir, from: cur.from, to: cur.to });
    cur = null;
  };
  for (const [t, raw] of points) {
    const v = Math.min(100, Math.max(0, Math.round(raw)));
    if (prev === null) {
      prev = v;
      continue;
    }
    if (cur && t - cur.last > merge) close();
    if (v === prev) continue;
    const dir = v > prev ? "up" : "down";
    if (cur && cur.dir === dir) {
      cur.to = v;
      cur.last = t;
    } else {
      close();
      cur = { t, dir, from: prev, to: v, last: t };
    }
    prev = v;
  }
  close();
  return moves;
}

export function coverMovesReport(
  points: Array<[number, number]>,
  opts: { since: number; now?: number; dayKey: (t: number) => string; mergeMs?: number; minTravel?: number; recent?: number },
): CoverMovesReport {
  const now = opts.now ?? Date.now();
  const moves = coverMoves(points, opts);
  const days = new Map<string, { up: number; down: number }>();
  for (let t = opts.since; t <= now; t += 3600e3) days.set(opts.dayKey(t), { up: 0, down: 0 });
  days.set(opts.dayKey(now), days.get(opts.dayKey(now)) ?? { up: 0, down: 0 });
  const total = { up: 0, down: 0 };
  for (const m of moves) {
    const d = days.get(opts.dayKey(m.t)) ?? { up: 0, down: 0 };
    d[m.dir]++;
    total[m.dir]++;
    days.set(opts.dayKey(m.t), d);
  }
  const today = days.get(opts.dayKey(now)) ?? { up: 0, down: 0 };
  return {
    today: { ...today },
    total,
    days: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, c]) => ({ day, ...c })),
    recent: moves.slice(-(opts.recent ?? 10)).reverse(),
  };
}
