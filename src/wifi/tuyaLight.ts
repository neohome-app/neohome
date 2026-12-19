import { WifiError } from "./http.js";
import type { Dps } from "./tuya.js";

/**
 * Ampoules Tuya (LSC Smart Connect d'Action, Smart Life…) : ce que l'appli Smart Life propose en
 * plus de marche / arrêt, luminosité et blanc — scènes, minuterie, comportement après coupure.
 *
 * Numérotation des ampoules récentes : 21 = mode (white, colour, scene, music), 25 = scène,
 * 26 = minuterie (secondes), 34 = « ne pas déranger ».
 *
 * Une scène (point 25) s'écrit en hexadécimal : son numéro, puis par étape la durée, la vitesse
 * et le type de transition, la couleur (teinte, saturation, valeur), la luminosité et le blanc
 * (0–1000). Les quatre scènes fixes ci-dessous sont celles que l'appli propose d'origine.
 */

export interface TuyaScene {
  id: string;
  label: string;
  /** Ce que la scène donne, en clair. */
  hint: string;
  data: string;
}

export const TUYA_SCENES: readonly TuyaScene[] = [
  { id: "night", label: "Nuit", hint: "20 % · blanc chaud", data: "000e0d0000000000000000c80000" },
  { id: "read", label: "Lecture", hint: "100 % · blanc neutre", data: "010e0d0000000000000003e801f4" },
  { id: "work", label: "Travail", hint: "100 % · blanc froid", data: "020e0d0000000000000003e803e8" },
  { id: "leisure", label: "Loisirs", hint: "50 % · blanc neutre", data: "030e0d0000000000000001f401f4" },
];

/** Durée maximale de la minuterie : 24 heures. */
export const TIMER_MAX_S = 86_400;

const MODE = "21";
const SCENE = "25";
const TIMER = "26";
const QUIET = "34";

export interface TuyaLightExtras {
  scenes: Array<Omit<TuyaScene, "data">>;
  /** Scène en cours ; « custom » pour une scène réglée dans l'appli ; null hors mode scène. */
  scene: string | null;
  /** Minuterie : secondes restantes avant que la lampe change d'état (0 = aucune). */
  timer: { remaining: number; max: number } | null;
  options: Array<{ key: string; label: string; help: string; value: boolean }>;
}

export const NO_LIGHT_EXTRAS: TuyaLightExtras = { scenes: [], scene: null, timer: null, options: [] };

const hasScenes = (dps: Dps) => typeof dps["20"] === "boolean" && typeof dps[MODE] === "string" && typeof dps[SCENE] === "string";

/** Ce que cette ampoule propose en plus, d'après son état. */
export function lightExtras(dps: Dps): TuyaLightExtras {
  const scenes = hasScenes(dps) ? TUYA_SCENES.map(({ data: _data, ...s }) => s) : [];
  const current = String(dps[SCENE] ?? "").toLowerCase();
  const scene = scenes.length && dps[MODE] === "scene" ? (TUYA_SCENES.find((s) => s.data === current)?.id ?? "custom") : null;
  const timer = typeof dps[TIMER] === "number" ? { remaining: Math.max(0, Math.round(dps[TIMER])), max: TIMER_MAX_S } : null;
  const options = typeof dps[QUIET] === "boolean" ? [{ key: "quiet", label: "Ne pas déranger", help: "Éteinte depuis l'appli, la lampe ne se rallume pas toute seule quand le courant revient après une coupure.", value: dps[QUIET] }] : [];
  return { scenes, scene, timer, options };
}

/** Lancer une scène : la lampe s'allume dans ce réglage. */
export function sceneDps(dps: Dps, id: string): Dps {
  if (!hasScenes(dps)) throw new WifiError("Cette lampe n'a pas de scènes", 409);
  const s = TUYA_SCENES.find((x) => x.id === id);
  if (!s) throw new WifiError("Scène inconnue", 400);
  return { "20": true, [MODE]: "scene", [SCENE]: s.data };
}

/** Minuterie : dans `seconds`, la lampe s'éteint si elle est allumée (ou s'allume si elle est éteinte). 0 l'annule. */
export function timerDps(dps: Dps, seconds: number): Dps {
  if (typeof dps[TIMER] !== "number") throw new WifiError("Cette lampe n'a pas de minuterie", 409);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > TIMER_MAX_S) throw new WifiError("La minuterie se règle de 0 à 24 heures", 400);
  return { [TIMER]: Math.round(seconds) };
}

export function optionDps(dps: Dps, key: string, value: boolean): Dps {
  if (key !== "quiet" || typeof dps[QUIET] !== "boolean") throw new WifiError("Cette lampe n'a pas ce réglage", 404);
  return { [QUIET]: value };
}
