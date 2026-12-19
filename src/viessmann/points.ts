/**
 * Ce qu'on lit sur un régulateur Vitotronic 200 de la famille 20CB (VScotHO1 : Vitodens 200-W, 222-F, 242-F, 333-F).
 *
 * Adresses de la table openv (https://github.com/openv/openv/wiki/Adressen, colonne 20CB), toutes relues le
 * 09/12/2026 sur une Vitodens 222-F B2SB-26 de 2018 (identifiant `20 CB 28 CB 00 00 01 0A`) :
 * les valeurs brutes de ce relevé sont en commentaire. Adresses refusées par cette chaudière, donc absentes ici :
 * 0847 (défaut collectif), 250C, 254C, 5555, 2501 à 2510.
 * Sondes absentes, qui répondent 20,0 °C : 0806, 080A (retour), 0814, 0896 (ambiance).
 */

export type PointValue = number | boolean | string | null;

export interface Point {
  key: string;
  address: number;
  length: number;
  decode: (b: Buffer) => PointValue;
  /** Relevé toutes les 30 s (« fast ») ou toutes les 5 min (« slow »). */
  pace: "fast" | "slow";
  /** Écart en dessous duquel une nouvelle valeur n'est pas réécrite dans l'historique. */
  deadband?: number;
}

const tenth = (b: Buffer) => b.readInt16LE(0) / 10;
const byte = (b: Buffer) => b.readUInt8(0);
const flag = (b: Buffer) => b.readUInt8(0) !== 0;
/** Deux chiffres décimaux par octet (l'horloge et l'historique des défauts sont codés ainsi). */
const bcd = (x: number) => (x >> 4) * 10 + (x & 0x0f);

/** Position de la vanne d'inversion : où va la chaleur. */
const VALVE: Record<number, string> = { 1: "heating", 2: "middle", 3: "hotWater" };

/** Date et heure du régulateur (8 octets : siècle, année, mois, jour, jour de la semaine, heure, minute, seconde). */
export function decodeClock(b: Buffer): number | null {
  if (b.length < 8) return null;
  const [cc, yy, mo, dd, , hh, mi, ss] = [...b].map(bcd) as [number, number, number, number, number, number, number, number];
  const year = cc * 100 + yy;
  if (year < 2000 || mo < 1 || mo > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59) return null;
  return new Date(year, mo - 1, dd, hh, mi, ss).getTime();
}

export interface Fault {
  /** Code du défaut tel que l'affiche la chaudière (deux caractères, par exemple « F1 »). */
  code: string;
  at: number | null;
}

/** Une ligne de l'historique des défauts : le code, puis la date codée comme l'horloge. Code 00 : ligne vide. */
export function decodeFault(b: Buffer): Fault | null {
  if (b.length < 9 || b[0] === 0) return null;
  return { code: b[0]!.toString(16).toUpperCase().padStart(2, "0"), at: decodeClock(b.subarray(1)) };
}

export const POINTS: Point[] = [
  // Températures (dixièmes de degré, signés)
  { key: "outsideTemp", address: 0x0800, length: 2, decode: tenth, pace: "fast", deadband: 0.3 }, // 21 00 → 3,3 °C
  { key: "boilerTemp", address: 0x0802, length: 2, decode: tenth, pace: "fast", deadband: 0.5 }, // 6D 01 → 36,5 °C
  { key: "hotWaterTemp", address: 0x0804, length: 2, decode: tenth, pace: "fast", deadband: 0.3 }, // C2 01 → 45,0 °C
  { key: "flueTemp", address: 0x0808, length: 2, decode: tenth, pace: "fast", deadband: 1 }, // 3C 01 → 31,6 °C
  { key: "flowTarget", address: 0x2544, length: 2, decode: tenth, pace: "fast", deadband: 0.5 }, // 70 01 → 36,8 °C
  // Brûleur : puissance en demi-pour-cent
  { key: "burnerPower", address: 0xa38f, length: 1, decode: (b) => byte(b) / 2, pace: "fast", deadband: 2 }, // 16 → 11 %
  // « Brûleur allumé » se déduit de la puissance : l'adresse 0842 reste à 1 brûleur éteint sur ce régulateur
  // (vu le 9 décembre 2026 : puissance 0, fumées qui refroidissent, 0842 toujours à 01).
  // Circulation
  { key: "pumpOn", address: 0x7660, length: 1, decode: flag, pace: "fast" }, // 01
  { key: "pumpSpeed", address: 0x0a3c, length: 1, decode: byte, pace: "fast", deadband: 5 }, // 3C → 60 %
  { key: "valve", address: 0x0a10, length: 1, decode: (b) => VALVE[byte(b)] ?? null, pace: "fast" }, // 01 → chauffage
  // Compteurs
  { key: "burnerStarts", address: 0x088a, length: 4, decode: (b) => b.readUInt32LE(0), pace: "slow" }, // 56 87 00 00 → 34 646
  { key: "burnerHours", address: 0x08a7, length: 4, decode: (b) => Math.round((b.readUInt32LE(0) / 3600) * 10) / 10, pace: "slow" }, // secondes → 24 484,3 h
  // Réglages de l'utilisateur (lus seulement)
  { key: "hotWaterTarget", address: 0x6300, length: 1, decode: byte, pace: "slow" }, // 2D → 45 °C
  { key: "roomTarget", address: 0x2306, length: 1, decode: byte, pace: "slow" }, // 17 → 23 °C
  { key: "roomTargetReduced", address: 0x2307, length: 1, decode: byte, pace: "slow" }, // 15 → 21 °C
  { key: "boilerMode", address: 0x2323, length: 1, decode: byte, pace: "slow" }, // 02 → chauffage et eau chaude
  { key: "ecoMode", address: 0x2302, length: 1, decode: flag, pace: "slow" }, // 00
  { key: "partyMode", address: 0x2303, length: 1, decode: flag, pace: "slow" }, // 00
  { key: "curveSlope", address: 0x27d3, length: 1, decode: (b) => byte(b) / 10, pace: "slow" }, // 06 → 0,6
  { key: "curveLevel", address: 0x27d4, length: 1, decode: (b) => b.readInt8(0), pace: "slow" }, // 00 → 0 K
];

/**
 * Ce que NeoHome a le droit de régler, et rien d'autre : les réglages de l'utilisateur, ceux de l'écran de la
 * chaudière. Jamais les codages d'installateur ni la combustion. Chaque valeur est un entier sur un octet,
 * dans des bornes plus serrées que celles du régulateur (3 à 37 °C pour l'ambiance, 10 à 60 °C pour l'eau chaude).
 */
export interface Setting {
  key: string;
  address: number;
  min: number;
  max: number;
  label: string;
  /** Valeurs permises quand ce n'est pas une plage (le programme). */
  choices?: number[];
}

export const SETTINGS: Setting[] = [
  { key: "hotWaterTarget", address: 0x6300, min: 30, max: 60, label: "Consigne d'eau chaude" },
  { key: "roomTarget", address: 0x2306, min: 10, max: 30, label: "Consigne d'ambiance" },
  { key: "roomTargetReduced", address: 0x2307, min: 5, max: 25, label: "Consigne d'ambiance réduite" },
  // 0 arrêt (hors gel), 1 eau chaude seule, 2 chauffage et eau chaude.
  { key: "boilerMode", address: 0x2323, min: 0, max: 2, choices: [0, 1, 2], label: "Programme" },
];

/** Identifiant du régulateur (8 octets : famille sur les deux premiers). */
export const IDENT = { address: 0x00f8, length: 8 };
/** Horloge du régulateur. 20 26 12 09 03 18 04 53 → mercredi 09/12/2026 18:04:53. */
export const CLOCK = { address: 0x088e, length: 8 };
/** Historique des défauts : dix lignes de 9 octets, la plus récente d'abord. FD 20 22 09 24 06 15 57 28 → FD le 24/09/2022. */
export const FAULTS = { address: 0x7507, length: 9, count: 10 };

/** Familles reconnues, d'après les deux premiers octets de l'identifiant. */
export function familyOf(ident: Buffer): { id: string; name: string; known: boolean } {
  const id = ident.subarray(0, 2).toString("hex").toUpperCase();
  return id === "20CB" ? { id, name: "Vitodens (régulateur Vitotronic 200)", known: true } : { id, name: `Régulateur ${id}`, known: false };
}

/** Ce que fait la chaudière, d'après le brûleur et la vanne d'inversion. */
export function activityOf(v: { burnerOn?: PointValue; burnerPower?: PointValue; valve?: PointValue; pumpOn?: PointValue }): "heating" | "hotWater" | "circulating" | "idle" {
  const burning = typeof v.burnerPower === "number" ? v.burnerPower > 0 : v.burnerOn === true;
  if (burning) return v.valve === "hotWater" ? "hotWater" : "heating";
  return v.pumpOn === true ? "circulating" : "idle";
}
