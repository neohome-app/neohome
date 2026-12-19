import { flattenExposes, type Expose, type Z2mDevice } from "./exposes.js";

/**
 * LiXee ZLinky_TIC (V2) : module Zigbee branché sur la prise TIC du Linky.
 *
 * Noms vérifiés dans le convertisseur Zigbee2MQTT (zigbee-herdsman-converters, src/devices/lixee.ts)
 * et sur https://www.zigbee2mqtt.io/devices/ZLinky_TIC.html : chaque expose porte le nom de
 * l'étiquette TIC (`name`) mais l'état MQTT est publié sous une propriété en snake_case
 * (`property`), la même dans les deux modes TIC :
 *
 * | Mesure                     | Standard (étiquette TIC) | Historique (étiquette) | Propriété MQTT publiée          |
 * |----------------------------|--------------------------|------------------------|---------------------------------|
 * | Puissance apparente totale | SINSTS (tri : SINSTS)    | PAPP                   | apparent_power (tri std : total_apparent_power) |
 * | Puissance apparente ph. 1-3| SINSTS1 / SINSTS2 / SINSTS3 | –                   | apparent_power / apparent_power_ph_b / apparent_power_ph_c |
 * | Intensité ph. 1-3          | IRMS1 / IRMS2 / IRMS3    | IINST (mono) · IINST1/2/3 | rms_current / rms_current_ph_b / rms_current_ph_c |
 * | Index total                | EAST                     | BASE                   | current_summ_delivered (kWh)    |
 * | Index par période          | EASF01…EASF10            | HCHC, HCHP, EJPHN, EJPHPM, BBRHCJB…BBRHPJR | current_tier1…10_summ_delivered |
 * | Période tarifaire en cours | LTARF                    | PTEC                   | current_price / active_register_tier_delivered |
 * | Couleur Tempo de demain    | (STGE, registre de statut) | DEMAIN               | status_register_breakout.tempo_demain / tomorrow_color |
 */

export type TicMode = "standard" | "historique";

export interface ZlinkyInfo {
  mode: TicMode | null;
  threePhase: boolean | null;
  /** Étiquette TIC de chaque index par période (1 → « HCHC », « EASF01 »…). */
  tierNames: Record<number, string>;
}

const STANDARD_LABELS = new Set(["EAST", "EAIT", "SINSTS", "SINSTS1", "LTARF", "NGTF", "IRMS1", "URMS1", "PREF", "PCOUP", "PRM", "ADSC", "NTARF", "VTIC", "STGE", "EASF01", "DATE"]);
const HISTO_LABELS = new Set(["BASE", "PAPP", "PTEC", "IINST", "IINST1", "ISOUSC", "OPTARIF", "ADCO", "HCHC", "HCHP", "EJPHN", "BBRHCJB", "HHPHC", "DEMAIN", "MOTDETAT", "PEJP", "ADPS", "IMAX"]);
const THREE_PHASE_LABELS = new Set(["SINSTS2", "SINSTS3", "IRMS2", "IRMS3", "URMS2", "IINST2", "IINST3", "IMAX2", "SMAXSN2"]);

export function isZlinky(d: Pick<Z2mDevice, "definition" | "model_id"> | undefined): boolean {
  return /zlinky/i.test(d?.definition?.model ?? d?.model_id ?? "");
}

/** Ce que Zigbee2MQTT a détecté (il filtre les exposes selon le mode, les phases et le contrat). */
export function zlinkyInfoFromExposes(exposes: Expose[] = []): ZlinkyInfo {
  const flat = flattenExposes(exposes);
  const names = new Set(flat.map((x) => x.name ?? ""));
  const has = (set: Set<string>) => [...set].some((l) => names.has(l));
  const std = has(STANDARD_LABELS);
  const hist = has(HISTO_LABELS);
  const tierNames: Record<number, string> = {};
  for (const x of flat) {
    const m = /^current_tier(\d+)_summ_delivered$/.exec(x.property ?? "");
    if (m && x.name) tierNames[Number(m[1])] = x.name;
  }
  return {
    // La page de documentation (appareil « factice ») liste les deux modes : pas de conclusion dans ce cas.
    mode: std && !hist ? "standard" : hist && !std ? "historique" : null,
    threePhase: names.size ? has(THREE_PHASE_LABELS) : null,
    tierNames,
  };
}

/** Repli quand Zigbee2MQTT n'a pas (encore) donné ses exposes : indices tirés du message lui-même. */
export function guessFromPayload(p: Record<string, unknown>): Pick<ZlinkyInfo, "mode" | "threePhase"> {
  const k = (s: string) => p[s] !== undefined && p[s] !== null;
  const std = ["site_id", "current_date", "total_apparent_power", "current_index_tarif", "software_revision", "status_register", "rms_voltage"].some(k);
  const hist = ["schedule_h_p_h_c", "presence_potential", "start_notice_e_j_p", "tomorrow_color", "warn_d_p_s", "MOTDETAT", "rms_current_max"].some(k);
  return {
    mode: std && !hist ? "standard" : hist && !std ? "historique" : null,
    threePhase: Object.keys(p).some((x) => x.endsWith("_ph_b") || x.endsWith("_ph_c")) ? true : null,
  };
}

const HISTO_TIERS: Array<[RegExp, string[]]> = [
  [/^HC/, ["HCHC", "HCHP"]],
  [/^EJP/, ["EJPHN", "EJPHPM"]],
  [/^BBR/, ["BBRHCJB", "BBRHPJB", "BBRHCJW", "BBRHPJW", "BBRHCJR", "BBRHPJR"]],
];

function tierName(i: number, info: ZlinkyInfo, tarif: string): string {
  if (info.tierNames[i]) return info.tierNames[i];
  if (info.mode === "historique") {
    const row = HISTO_TIERS.find(([re]) => re.test(tarif.toUpperCase()));
    if (row?.[1][i - 1]) return row[1][i - 1]!;
  }
  return `EASF${String(i).padStart(2, "0")}`;
}

const COLOR: Record<string, "bleu" | "blanc" | "rouge"> = { BLEU: "bleu", BLAN: "blanc", BLANC: "blanc", ROUG: "rouge", ROUGE: "rouge" };

/** « HC.. », « HEURE CREUSE », « HC BLEU », « HPJR »… → texte simple en français. */
export function tariffPeriodLabel(raw: string): string {
  const s = raw.toUpperCase().replace(/\.+/g, "").replace(/\s+/g, " ").trim();
  const color = /JB|BLEU/.test(s) ? "bleu" : /JW|BLANC/.test(s) ? "blanc" : /JR|ROUGE/.test(s) ? "rouge" : null;
  let base: string | null = null;
  if (/^(TH|BASE)/.test(s)) base = "Base";
  else if (/^(HC|HEURES? CREUSES?)/.test(s) || /CREUSE/.test(s)) base = /SUPER/.test(s) ? "Heures super creuses" : "Heures creuses";
  else if (/^(HP|HEURES? PLEINES?)/.test(s) || /PLEINE/.test(s)) base = "Heures pleines";
  else if (/^HN|NORMALE/.test(s)) base = "Heures normales";
  else if (/^PM|POINTE/.test(s)) base = "Pointe mobile";
  if (!base) return raw.trim().replace(/\s+/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
  return color ? `${base}, jour ${color}` : base;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() && !/^-+$/.test(v.trim()) ? v.trim() : undefined);

/**
 * Lectures NeoHome d'un ZLinky, à partir de l'état publié par Zigbee2MQTT.
 * Clés : apparentPowerVA (+ apparentPowerVA1-3 en standard triphasé), currentA (mono) ou currentA1-3 (tri),
 * energyKWh (index total), index_<ÉTIQUETTE> (index par période), tariffPeriod, tariffCode, tomorrowColor, ticMode.
 */
export function parseZlinky(p: Record<string, unknown>, known: Partial<ZlinkyInfo> = {}): Record<string, number | string> {
  const guess = guessFromPayload(p);
  const info: ZlinkyInfo = { mode: known.mode ?? guess.mode, threePhase: known.threePhase ?? guess.threePhase ?? false, tierNames: known.tierNames ?? {} };
  const out: Record<string, number | string> = {};
  if (info.mode) out.ticMode = info.mode;

  // Puissance apparente
  if (info.mode === "standard" && info.threePhase) {
    const phases = [num(p.apparent_power), num(p.apparent_power_ph_b), num(p.apparent_power_ph_c)];
    phases.forEach((v, i) => v !== undefined && (out[`apparentPowerVA${i + 1}`] = v));
    const total = num(p.total_apparent_power) ?? (phases.every((v) => v !== undefined) ? phases.reduce((a, b) => a! + b!, 0) : undefined);
    if (total !== undefined) out.apparentPowerVA = total;
  } else {
    const total = num(p.total_apparent_power) ?? num(p.apparent_power);
    if (total !== undefined) out.apparentPowerVA = total;
  }

  // Intensité
  if (info.threePhase) {
    [p.rms_current, p.rms_current_ph_b, p.rms_current_ph_c].forEach((v, i) => num(v) !== undefined && (out[`currentA${i + 1}`] = num(v)!));
  } else if (num(p.rms_current) !== undefined) out.currentA = num(p.rms_current)!;

  // Index
  const tarif = str(p.current_tarif) ?? "";
  let tiersSum = 0;
  for (let i = 1; i <= 10; i++) {
    const v = num(p[`current_tier${i}_summ_delivered`]);
    if (v === undefined || v === 0) continue; // période inutilisée par le contrat
    out[`index_${tierName(i, info, tarif)}`] = v;
    tiersSum += v;
  }
  const total = num(p.current_summ_delivered);
  if (total !== undefined && total > 0) out.energyKWh = total;
  else if (tiersSum > 0) out.energyKWh = Math.round(tiersSum * 1000) / 1000;

  // Période tarifaire en cours
  const period =
    info.mode === "historique" ? (str(p.active_register_tier_delivered) ?? str(p.current_price)) : (str(p.current_price) ?? str(p.active_register_tier_delivered));
  if (period) {
    out.tariffCode = period;
    out.tariffPeriod = tariffPeriodLabel(period);
  }

  // Tempo : couleur de demain
  const breakout = p.status_register_breakout as { tempo_demain?: unknown } | undefined;
  const c = COLOR[(str(p.tomorrow_color) ?? str(breakout?.tempo_demain) ?? "").toUpperCase()];
  if (c) out.tomorrowColor = c;

  const lqi = num(p.linkquality);
  if (lqi !== undefined) out.linkquality = lqi;
  return out;
}
