import type { Store } from "../store/db.js";
import { houseTz } from "../tz.js";
import { LINKY_DEVICE, parisDay } from "./linky.js";

/**
 * « Quel contrat te coûte le moins ? » : simulation Base / Heures creuses / Tempo sur la
 * consommation réelle relevée par le Linky (jours + courbe à la demi-heure), avec ou sans
 * recharge d'une voiture électrique la nuit.
 *
 * Prix par défaut : Tarif Bleu EDF au 1er août 2026 (TTC), modifiables dans l'interface.
 */

export type Color = 1 | 2 | 3; // bleu, blanc, rouge

export interface Prices {
  base: number;
  hp: number;
  hc: number;
  tempo: { 1: { hc: number; hp: number }; 2: { hc: number; hp: number }; 3: { hc: number; hp: number } };
  /** Abonnements annuels TTC. */
  subBase: number;
  subHc: number;
  subTempo: number;
}

export type ContractOption = "base" | "hc" | "tempo";

export interface TariffSettings {
  kva: number;
  /**
   * Plages heures creuses de l'option HP/HC, ex. [["22:00","06:00"]] (heure de Paris).
   * Si `hcWinter` est renseigné, ces plages ne valent que pour la saison basse (1er avril → 31 octobre).
   */
  hc: Array<[string, string]>;
  /** Plages de la saison haute (1er novembre → 31 mars), quand elles diffèrent (contrats Enedis depuis 2025-2026). */
  hcWinter?: Array<[string, string]> | null;
  /** Option souscrite aujourd'hui, pour la repérer dans la comparaison. */
  option?: ContractOption | null;
  prices: Prices;
  ev: { enabled: boolean; kmPerYear: number; kWhPer100: number };
  source: string;
}

const tempo = { 1: { hc: 0.1356, hp: 0.1654 }, 2: { hc: 0.1536, hp: 0.1921 }, 3: { hc: 0.1615, hp: 0.7295 } } as const;

/** Tarif Bleu au 1er août 2026 (délibération CRE du 15/07/2026, chiffres Selectra). */
export const TARIF_BLEU_2026_08: Record<number, Prices> = {
  6: { base: 0.2001, hp: 0.2142, hc: 0.1589, tempo, subBase: 190.35, subHc: 190.35, subTempo: 189.63 },
  9: { base: 0.1985, hp: 0.2142, hc: 0.1589, tempo, subBase: 238.6, subHc: 238.6, subTempo: 236.44 },
  12: { base: 0.1985, hp: 0.2142, hc: 0.1589, tempo, subBase: 285.12, subHc: 285.12, subTempo: 282.0 },
};

export function defaultSettings(kva = 6): TariffSettings {
  const p = TARIF_BLEU_2026_08[kva] ?? TARIF_BLEU_2026_08[6]!;
  return {
    kva,
    hc: [["22:00", "06:00"]],
    prices: structuredClone(p),
    ev: { enabled: false, kmPerYear: 12000, kWhPer100: 17 },
    source: TARIF_BLEU_2026_08[kva] ? "Tarif Bleu EDF au 1er août 2026" : "Prix à vérifier sur ta facture",
  };
}

/* ---------- Calendrier ---------- */

const parisHM = (t: number) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: houseTz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t));
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
};
const hm = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
export function inSlots(minute: number, slots: Array<[string, string]>) {
  return slots.some(([a, b]) => {
    const s = hm(a);
    const e = hm(b);
    return s <= e ? minute >= s && minute < e : minute >= s || minute < e;
  });
}
const TEMPO_HC: Array<[string, string]> = [["22:00", "06:00"]];

/** Saison haute du réseau : 1er novembre → 31 mars (heure de Paris). */
export function isHighSeason(t: number): boolean {
  const month = Number(new Intl.DateTimeFormat("en-GB", { timeZone: houseTz(), month: "numeric" }).format(new Date(t)));
  return month >= 11 || month <= 3;
}

/** Plages heures creuses en vigueur à l'instant t. */
export function hcSlotsAt(st: Pick<TariffSettings, "hc" | "hcWinter">, t: number): Array<[string, string]> {
  return st.hcWinter?.length && isHighSeason(t) ? st.hcWinter : st.hc;
}

/** Heure creuse à l'instant t ? */
export function isOffPeak(st: Pick<TariffSettings, "hc" | "hcWinter">, t: number): boolean {
  return inSlots(parisHM(t), hcSlotsAt(st, t));
}

/* ---------- Simulation ---------- */

export interface OptionResult {
  energyCost: number;
  subscription: number;
  total: number;
}
export interface Simulation {
  ready: boolean;
  reason?: string;
  basis: { days: number; from: string | null; to: string | null; kWh: number; annualized: boolean; curveDays: number };
  shares: { hc: number; tempoHc: number };
  tempoDays: { 1: number; 2: number; 3: number; unknown: number };
  now: { base: OptionResult; hc: OptionResult; tempo: OptionResult };
  withEv: { kWh: number; base: OptionResult; hc: OptionResult; tempo: OptionResult } | null;
  settings: TariffSettings;
}

/**
 * - Base : consommation journalière réelle × prix.
 * - HP/HC et Tempo : part de la consommation en heures creuses mesurée sur la courbe à la
 *   demi-heure, appliquée à chaque jour ; Tempo avec la vraie couleur de chaque jour.
 * - Voiture : kWh/an répartis sur l'année, chargés en heures creuses.
 */
export function simulate(input: { daily: Array<[number, number]>; curve: Array<[number, number]>; colors: Record<string, Color>; settings: TariffSettings; now: number }): Simulation {
  const { settings: st, colors } = input;
  const P = st.prices;
  const yearAgo = input.now - 365 * 864e5;
  const daily = input.daily.filter(([t]) => t >= yearAgo);
  const curveDays = new Set(input.curve.map(([t]) => parisDay(t))).size;
  const empty = { energyCost: 0, subscription: 0, total: 0 };
  const base: Simulation = {
    ready: false,
    basis: { days: daily.length, from: null, to: null, kWh: 0, annualized: false, curveDays },
    shares: { hc: 0, tempoHc: 0 },
    tempoDays: { 1: 0, 2: 0, 3: 0, unknown: 0 },
    now: { base: empty, hc: empty, tempo: empty },
    withEv: null,
    settings: st,
  };
  if (daily.length < 7) return { ...base, reason: "Il faut au moins une semaine de relevés journaliers." };
  if (curveDays < 3) return { ...base, reason: "Il faut quelques jours de courbe à la demi-heure (activée sur ton espace Enedis)." };

  // Part d'énergie en heures creuses, mesurée sur la courbe (W moyens sur 30 min → Wh = W / 2).
  let all = 0;
  let hcE = 0;
  let tempoHcE = 0;
  for (const [t, w] of input.curve) {
    // La valeur couvre la demi-heure qui précède son horodatage.
    const m = (parisHM(t) + 1440 - 15) % 1440;
    const e = w / 2;
    all += e;
    if (inSlots(m, hcSlotsAt(st, t - 15 * 60e3))) hcE += e;
    if (inSlots(m, TEMPO_HC)) tempoHcE += e;
  }
  const hcShare = all > 0 ? hcE / all : 0;
  const tempoHcShare = all > 0 ? tempoHcE / all : 0;

  const days = { 1: 0, 2: 0, 3: 0, unknown: 0 };
  let kWh = 0;
  let cBase = 0;
  let cHc = 0;
  let cTempo = 0;
  for (const [t, wh] of daily) {
    const k = wh / 1000;
    const day = new Date(t).toISOString().slice(0, 10);
    const color = colors[day];
    if (color) days[color]++;
    else days.unknown++;
    const tp = P.tempo[color ?? 1];
    kWh += k;
    cBase += k * P.base;
    cHc += k * (hcShare * P.hc + (1 - hcShare) * P.hp);
    cTempo += k * (tempoHcShare * tp.hc + (1 - tempoHcShare) * tp.hp);
  }
  // Moins d'un an de données : on ramène à l'année (les saisons ne sont alors pas toutes représentées).
  const factor = daily.length >= 360 ? 1 : 365 / daily.length;
  const opt = (energy: number, sub: number): OptionResult => ({ energyCost: round(energy * factor), subscription: sub, total: round(energy * factor + sub) });

  // Répartition des couleurs sur une année type (pour la voiture) : celle observée, sinon 300 / 43 / 22.
  const known = days[1] + days[2] + days[3];
  const mix = known >= 300 ? { 1: days[1] / known, 2: days[2] / known, 3: days[3] / known } : { 1: 300 / 365, 2: 43 / 365, 3: 22 / 365 };

  let withEv: Simulation["withEv"] = null;
  if (st.ev.enabled && st.ev.kmPerYear > 0) {
    const ev = (st.ev.kmPerYear * st.ev.kWhPer100) / 100;
    const evTempo = ev * (mix[1] * P.tempo[1].hc + mix[2] * P.tempo[2].hc + mix[3] * P.tempo[3].hc);
    withEv = {
      kWh: Math.round(ev),
      base: opt(cBase + (ev * P.base) / factor, P.subBase),
      hc: opt(cHc + (ev * P.hc) / factor, P.subHc),
      tempo: opt(cTempo + evTempo / factor, P.subTempo),
    };
  }

  return {
    ready: true,
    basis: { days: daily.length, from: new Date(daily[0]![0]).toISOString().slice(0, 10), to: new Date(daily.at(-1)![0]).toISOString().slice(0, 10), kWh: Math.round(kWh * factor), annualized: factor !== 1, curveDays },
    shares: { hc: round(hcShare, 3), tempoHc: round(tempoHcShare, 3) },
    tempoDays: days,
    now: { base: opt(cBase, P.subBase), hc: opt(cHc, P.subHc), tempo: opt(cTempo, P.subTempo) },
    withEv,
    settings: st,
  };
}

const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/* ---------- Service : réglages + couleurs Tempo ---------- */

type Fetch = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export class TariffService {
  constructor(
    private readonly store: Store,
    private readonly fetcher: Fetch = (url) => fetch(url, { headers: { "User-Agent": "NeoHome (neohome.fr)" }, signal: AbortSignal.timeout(10_000) }),
    private readonly now: () => number = () => Date.now(),
  ) {}

  settings(): TariffSettings {
    return this.store.setting<TariffSettings | null>("tariffs.settings", null) ?? defaultSettings();
  }

  save(s: TariffSettings) {
    this.store.setSetting("tariffs.settings", s);
  }

  colors(): Record<string, Color> {
    return this.store.extra<Record<string, Color>>("tempo.colors")?.value ?? {};
  }

  /** Couleurs Tempo officielles (api-couleur-tempo.fr), saison en cours et précédente ; une fois par jour. */
  async refreshColors(force = false): Promise<number> {
    const cached = this.store.extra<Record<string, Color>>("tempo.colors");
    // La couleur du lendemain est publiée vers 11 h : on relit toutes les heures tant qu'elle manque.
    const tomorrow = parisDay(this.now() + 864e5);
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: houseTz(), hour: "2-digit", hourCycle: "h23" }).format(new Date(this.now())));
    const missingTomorrow = cached && !cached.value[tomorrow] && hour >= 11 && this.now() - cached.time > 3600e3;
    if (!force && cached && !missingTomorrow && this.now() - cached.time < 20 * 3600e3) return Object.keys(cached.value).length;
    const today = parisDay(this.now());
    const y = Number(today.slice(0, 4));
    const season = Number(today.slice(5, 7)) >= 9 ? y : y - 1;
    const out: Record<string, Color> = { ...(cached?.value ?? {}) };
    for (const s of [season - 1, season]) {
      const res = await this.fetcher(`https://www.api-couleur-tempo.fr/api/joursTempo?periode=${s}-${s + 1}`);
      if (!res.ok) continue;
      const list = (await res.json()) as Array<{ dateJour?: string; codeJour?: number }>;
      for (const j of Array.isArray(list) ? list : []) if (j.dateJour && (j.codeJour === 1 || j.codeJour === 2 || j.codeJour === 3)) out[j.dateJour] = j.codeJour;
    }
    this.store.setExtra("tempo.colors", out, this.now());
    return Object.keys(out).length;
  }

  simulate(): Simulation {
    const now = this.now();
    return simulate({
      daily: this.store.historyPoints(LINKY_DEVICE, "dailyWh", now - 366 * 864e5),
      curve: this.store.historyPoints(LINKY_DEVICE, "powerW", now - 400 * 864e5),
      colors: this.colors(),
      settings: this.settings(),
      now,
    });
  }
}
