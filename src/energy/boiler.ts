/**
 * La chaudière vue par sa prise : à partir de la puissance seule, NeoHome déduit si
 * le brûleur tourne, compte ses cycles et repère une panne probable.
 *
 * Profil relevé sur la chaudière de La Grange (prise Shelly Wave, 27-28/10/2026) :
 *   ~0 W prise coupée · ~63 W veille (électronique, circulateur) · ~205 W brûleur
 *   · pointes de 300 à 560 W à l'allumage (préchauffage / transformateur d'allumage).
 * Les seuils sont recalculés sur l'historique de chaque installation.
 */

import { houseTz } from "../tz.js";

export type BoilerPhase = "off" | "standby" | "ignition" | "burn";

export interface BoilerThresholds {
  /** En dessous : prise coupée ou chaudière hors tension. */
  offMax: number;
  /** À partir de : brûleur en marche. */
  burnMin: number;
  /** À partir de : allumage. */
  ignitionMin: number;
  /** Centres observés (W), pour l'affichage. */
  levels: { standby: number; burn: number; ignition: number };
  calibrated: boolean;
}

export const DEFAULT_THRESHOLDS: BoilerThresholds = { offMax: 15, burnMin: 113, ignitionMin: 287, levels: { standby: 63, burn: 205, ignition: 410 }, calibrated: false };

/** Regroupe les puissances en trois niveaux (k-means sur le logarithme) pour trouver les seuils. */
export function calibrate(points: Array<[number, number]>): BoilerThresholds {
  const vals = points.map(([, w]) => w).filter((w) => w > 5);
  if (vals.length < 30) return DEFAULT_THRESHOLDS;
  const logs = vals.map((w) => Math.log(w)).sort((a, b) => a - b);
  const q = (p: number) => logs[Math.min(logs.length - 1, Math.floor(p * logs.length))]!;
  let c = [q(0.2), q(0.6), q(0.95)];
  for (let it = 0; it < 30; it++) {
    const sums = [0, 0, 0];
    const counts = [0, 0, 0];
    for (const x of logs) {
      let best = 0;
      for (let k = 1; k < 3; k++) if (Math.abs(x - c[k]!) < Math.abs(x - c[best]!)) best = k;
      sums[best]! += x;
      counts[best]!++;
    }
    c = c.map((old, k) => (counts[k] ? sums[k]! / counts[k]! : old));
  }
  const [standby, burn, ignition] = c.map(Math.exp).sort((a, b) => a - b) as [number, number, number];
  // Niveaux trop proches : pas de structure claire, on garde les valeurs par défaut.
  if (burn / standby < 1.6) return DEFAULT_THRESHOLDS;
  const r = (x: number) => Math.round(x);
  return {
    offMax: r(Math.max(5, standby * 0.3)),
    burnMin: r(Math.sqrt(standby * burn)),
    ignitionMin: ignition / burn > 1.25 ? r(Math.sqrt(burn * ignition)) : r(burn * 1.5),
    levels: { standby: r(standby), burn: r(burn), ignition: r(ignition) },
    calibrated: true,
  };
}

export function phaseOf(watts: number, plugOn: boolean | null, t: BoilerThresholds): BoilerPhase {
  if (plugOn === false || watts < t.offMax) return "off";
  if (watts >= t.ignitionMin) return "ignition";
  if (watts >= t.burnMin) return "burn";
  return "standby";
}

export interface Segment {
  phase: BoilerPhase;
  start: number;
  end: number;
}

/** Frise des états : la puissance est tenue jusqu'à la mesure suivante (la prise ne publie que les changements). */
export function timeline(points: Array<[number, number]>, from: number, to: number, t: BoilerThresholds, plugOn: boolean | null = null): Segment[] {
  const pts = points.filter(([time]) => time <= to).sort((a, b) => a[0] - b[0]);
  const startIdx = Math.max(0, pts.findIndex(([time]) => time >= from) - 1);
  const segs: Segment[] = [];
  for (let i = startIdx; i < pts.length; i++) {
    const [time, w] = pts[i]!;
    const start = Math.max(time, from);
    const end = Math.min(pts[i + 1]?.[0] ?? to, to);
    if (end <= start) continue;
    const phase = phaseOf(w, i === pts.length - 1 ? plugOn : null, t);
    const last = segs.at(-1);
    if (last && last.phase === phase && last.end === start) last.end = end;
    else segs.push({ phase, start, end });
  }
  return segs;
}

export interface Cycle {
  start: number;
  end: number;
  minutes: number;
}

/** Un cycle = allumage + combustion, jusqu'au retour en veille. */
export function cycles(segs: Segment[]): { cycles: Cycle[]; failedIgnitions: number[] } {
  const out: Cycle[] = [];
  const failed: number[] = [];
  let cur: { start: number; end: number; burned: boolean } | null = null;
  for (const s of segs) {
    const firing = s.phase === "burn" || s.phase === "ignition";
    if (firing) {
      cur ??= { start: s.start, end: s.end, burned: false };
      cur.end = s.end;
      if (s.phase === "burn") cur.burned = true;
    } else if (cur) {
      if (cur.burned) out.push({ start: cur.start, end: cur.end, minutes: (cur.end - cur.start) / 60_000 });
      // Allumage sans flamme qui suit : tentative ratée (mise en sécurité possible).
      else failed.push(cur.start);
      cur = null;
    }
  }
  if (cur) {
    if (cur.burned) out.push({ start: cur.start, end: cur.end, minutes: (cur.end - cur.start) / 60_000 });
    // Un allumage en cours n'est pas encore un échec.
  }
  return { cycles: out, failedIgnitions: failed };
}

export type BoilerHealth = "ok" | "short-cycling" | "no-heat" | "ignition-failures" | "off" | "unknown";

export interface BoilerReport {
  phase: BoilerPhase;
  /** Le brûleur tourne-t-il en ce moment ? */
  burnerOn: boolean;
  since: number | null;
  watts: number | null;
  plugOn: boolean | null;
  health: BoilerHealth;
  headline: string;
  detail: string;
  thresholds: BoilerThresholds;
  lastHour: { cycles: number; burnMinutes: number; dutyPct: number; starts: number[]; segments: Segment[] };
  /** Du courant arrive-t-il à la chaudière ? */
  powered: boolean;
  /** Dernier démarrage du brûleur. */
  lastStartAt: number | null;
  /** Phrase courte : la chaudière fonctionne-t-elle ? */
  verdict: string;
  /** Consommation moyenne mesurée sur 24 h, brûleur inactif / actif. */
  consumption: { idleW: number | null; activeW: number | null };
  today: { cycles: number; burnMinutes: number; avgCycleMinutes: number; failedIgnitions: number };
  lastBurnAt: number | null;
  timeline: Segment[];
  daily: Array<{ day: string; cycles: number; burnHours: number }>;
}

export const dayKey = (t: number) => new Date(t).toLocaleDateString("sv-SE", { timeZone: houseTz() });
/** Minuit (heure de Paris) du jour qui contient `t`. */
export const startOfDay = (t: number) => {
  const d = new Date(t);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: houseTz(), hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const g = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
  return t - ((g("hour") * 60 + g("minute")) * 60 + g("second")) * 1000 - (t % 1000);
};

export interface AnalyzeInput {
  points: Array<[number, number]>;
  plugOn: boolean | null;
  /** La maison demande-t-elle de la chaleur (une vanne sous sa consigne) ? */
  demand: boolean;
  now: number;
  thresholds?: BoilerThresholds;
}

export function analyze(input: AnalyzeInput): BoilerReport {
  const { points, plugOn, demand, now } = input;
  const t = input.thresholds ?? calibrate(points.filter(([time]) => time > now - 7 * 864e5));
  const last = points.at(-1) ?? null;
  const watts = last ? last[1] : null;
  const segs24 = timeline(points, now - 864e5, now, t, plugOn);
  const current = segs24.at(-1);
  const phase: BoilerPhase = plugOn === false ? "off" : (current?.phase ?? (watts === null ? "off" : phaseOf(watts, plugOn, t)));
  const burnerOn = phase === "burn" || phase === "ignition";
  const since = current?.start ?? null;

  const hourSegs = timeline(points, now - 3600e3, now, t, plugOn);
  const hour = cycles(hourSegs);
  const burnMs = (segs: Segment[]) => segs.filter((s) => s.phase === "burn" || s.phase === "ignition").reduce((a, s) => a + s.end - s.start, 0);
  const onMs = hourSegs.filter((s) => s.phase !== "off").reduce((a, s) => a + s.end - s.start, 0);
  const lastHour = {
    cycles: hour.cycles.length,
    burnMinutes: Math.round(burnMs(hourSegs) / 60_000),
    dutyPct: onMs ? Math.round((burnMs(hourSegs) / onMs) * 100) : 0,
    starts: hour.cycles.map((c) => c.start),
    segments: hourSegs,
  };

  const daySegs = timeline(points, startOfDay(now), now, t, plugOn);
  const day = cycles(daySegs);
  const today = {
    cycles: day.cycles.length,
    burnMinutes: Math.round(burnMs(daySegs) / 60_000),
    avgCycleMinutes: day.cycles.length ? Math.round((day.cycles.reduce((a, c) => a + c.minutes, 0) / day.cycles.length) * 10) / 10 : 0,
    failedIgnitions: day.failedIgnitions.length,
  };
  const firing = segs24.filter((s) => s.phase === "burn" || s.phase === "ignition");
  const lastBurnAt = burnerOn ? now : (firing.at(-1)?.end ?? null);
  const powered = plugOn !== false && watts !== null && watts >= t.offMax;
  const cyc24 = cycles(segs24);
  const lastStartAt = cyc24.cycles.at(-1)?.start ?? (burnerOn ? (since ?? now) : null);
  // Consommation moyenne pondérée par la durée, brûleur inactif / actif.
  const avgW = (want: (p: BoilerPhase) => boolean) => {
    let sum = 0;
    let dur = 0;
    const pts = points.filter(([time]) => time >= now - 864e5);
    for (let i = 0; i < pts.length; i++) {
      const [time, w] = pts[i]!;
      const end = pts[i + 1]?.[0] ?? now;
      if (!want(phaseOf(w, null, t))) continue;
      sum += w * (end - time);
      dur += end - time;
    }
    return dur ? Math.round(sum / dur) : null;
  };
  const consumption = { idleW: avgW((p) => p === "standby"), activeW: avgW((p) => p === "burn") };

  // ---- Diagnostic ----
  let health: BoilerHealth = "ok";
  let headline = "";
  let detail = "";
  const fmtMin = (ms: number) => {
    const m = Math.round(ms / 60_000);
    if (m < 1) return "moins d'une minute";
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
  };
  if (watts === null) {
    health = "unknown";
    headline = "Pas encore de mesure";
    detail = "La prise n'a encore rien envoyé.";
  } else if (phase === "off") {
    health = "off";
    headline = plugOn === false ? "Prise coupée" : "Chaudière hors tension";
    detail = plugOn === false ? "La chaudière n'est pas alimentée." : "Aucune consommation : la chaudière ne reçoit pas de courant ou est éteinte.";
  } else if (hour.failedIgnitions.length >= 3) {
    health = "ignition-failures";
    headline = "Allumages ratés";
    detail = `${hour.failedIgnitions.length} tentatives d'allumage sans flamme en une heure : le brûleur risque de se mettre en sécurité. Vérifie le voyant de défaut.`;
  } else if (demand && !burnerOn && (lastBurnAt === null || now - lastBurnAt > 45 * 60_000)) {
    health = "no-heat";
    headline = "Le brûleur ne démarre plus";
    detail = `La maison demande de la chaleur, la chaudière est alimentée, mais le brûleur n'a pas tourné depuis ${lastBurnAt ? fmtMin(now - lastBurnAt) : "plus de 24 h"}. Défaut probable : brûleur en sécurité, manque de fioul ou de gaz.`;
  } else {
    headline = burnerOn ? "Brûleur en marche" : "Brûleur en veille";
    detail = burnerOn
      ? since && now - since >= 60_000 ? `Flamme depuis ${fmtMin(now - since)}.` : "Flamme à l'instant."
      : lastBurnAt
        ? `Dernière flamme il y a ${fmtMin(now - lastBurnAt)}.`
        : "Pas de flamme sur les dernières 24 h.";
    if (lastHour.cycles >= 6 && today.avgCycleMinutes > 0 && today.avgCycleMinutes < 5) {
      health = "short-cycling";
      detail += ` Cycles courts : ${lastHour.cycles} allumages dans l'heure, ${today.avgCycleMinutes.toLocaleString("fr-FR")} min de flamme en moyenne. Ça use le brûleur ; un réglage du thermostat de chaudière (aquastat) peut allonger les cycles.`;
    }
  }

  // ---- Bilan par jour (14 jours) ----
  const daily: BoilerReport["daily"] = [];
  for (let i = 13; i >= 0; i--) {
    const s = startOfDay(now - i * 864e5);
    const e = Math.min(now, s + 864e5);
    const segs = timeline(points, s, e, t, i === 0 ? plugOn : null);
    if (!segs.length) continue;
    const c = cycles(segs);
    daily.push({ day: dayKey(s + 3600e3), cycles: c.cycles.length, burnHours: Math.round((burnMs(segs) / 3600e3) * 10) / 10 });
  }

  const ago = (ts: number) => fmtMin(now - ts);
  const verdict = !powered
    ? "Pas de courant sur la prise : la chaudière ne peut pas chauffer."
    : lastHour.cycles > 0
      ? (lastHour.cycles > 1 ? `Elle fonctionne : ${lastHour.cycles} allumages dans la dernière heure.` : "Elle fonctionne : 1 allumage dans la dernière heure.")
      : burnerOn
        ? "Elle fonctionne : le brûleur tourne en continu."
        : lastStartAt
          ? `Aucun allumage dans la dernière heure (dernier il y a ${ago(lastStartAt)}).`
          : "Aucun allumage sur les dernières 24 h.";

  return { phase, burnerOn, since, watts, plugOn, health, headline, detail, thresholds: t, lastHour, today, lastBurnAt, timeline: segs24, daily, powered, lastStartAt, verdict, consumption };
}
