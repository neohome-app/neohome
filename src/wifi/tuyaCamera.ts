import { WifiError } from "./http.js";
import type { Dps } from "./tuya.js";

/**
 * Caméras Tuya (LSC Smart Connect d'Action, Smart Life…) : ce qui se pilote en local.
 *
 * Une caméra Tuya range ses réglages dans des points de données numérotés à partir de 101, les
 * mêmes d'une marque à l'autre : rotation (119 = direction, 116 = arrêt), mode privé (105),
 * vision de nuit (108), détection (134, 106), enregistrement sur carte (150, 151)… NeoHome ne
 * montre que ceux que la caméra annonce réellement dans son état.
 *
 * L'image, elle, ne passe pas par ces points de données : dans l'appli Smart Life elle transite
 * par le cloud Tuya. En local, elle n'existe que si la caméra sait ouvrir un flux ONVIF / RTSP
 * (point 237 sur ce modèle).
 *
 * Numérotation relevée sur la caméra LSC 3225722 (29/11/2026) et recoupée avec les modèles
 * voisins décrits par le projet tuya-local.
 */

export type CameraGroup = "general" | "image" | "detection" | "recording" | "sound" | "network";

export interface CameraSettingDef {
  key: string;
  dp: string;
  label: string;
  group: CameraGroup;
  type: "switch" | "select" | "number";
  /** Valeur de l'appareil → libellé (listes). */
  options?: Record<string, string>;
  min?: number;
  max?: number;
  help?: string;
}

export interface CameraSetting extends CameraSettingDef {
  value: boolean | string | number;
}

export interface CameraInfo {
  key: string;
  label: string;
  value: string;
}

export const CAMERA_GROUPS: Record<CameraGroup, string> = {
  general: "Général",
  image: "Image",
  detection: "Détection",
  recording: "Enregistrement",
  sound: "Son",
  network: "Réseau",
};

export const CAMERA_SETTINGS: readonly CameraSettingDef[] = [
  { key: "private", dp: "105", label: "Masquer la caméra", group: "general", type: "switch", help: "La caméra se met en veille : elle ne filme plus, n'enregistre plus et ne détecte plus rien, jusqu'à ce que tu la réaffiches." },
  { key: "indicator", dp: "101", label: "Voyant d'état", group: "general", type: "switch" },
  { key: "flip", dp: "103", label: "Retourner l'image", group: "image", type: "switch", help: "Pour une caméra fixée au plafond." },
  { key: "watermark", dp: "104", label: "Date et heure sur l'image", group: "image", type: "switch" },
  { key: "wdr", dp: "107", label: "Contre-jour (plage dynamique étendue)", group: "image", type: "switch" },
  { key: "nightVision", dp: "108", label: "Vision de nuit", group: "image", type: "select", options: { "0": "Automatique", "1": "Éteinte", "2": "Allumée" } },
  { key: "antiFlicker", dp: "188", label: "Anti-scintillement", group: "image", type: "select", options: { "0": "Désactivé", "1": "50 Hz", "2": "60 Hz" } },
  { key: "motion", dp: "134", label: "Détection de mouvement", group: "detection", type: "switch" },
  { key: "motionSensitivity", dp: "106", label: "Sensibilité au mouvement", group: "detection", type: "select", options: { "0": "Faible", "1": "Moyenne", "2": "Forte" } },
  { key: "humanFilter", dp: "170", label: "Ne signaler que les personnes", group: "detection", type: "switch" },
  { key: "tracking", dp: "161", label: "Suivre ce qui bouge", group: "detection", type: "switch", help: "La caméra tourne toute seule pour garder le mouvement dans l'image." },
  { key: "markObjects", dp: "198", label: "Encadrer ce qui bouge", group: "detection", type: "switch" },
  { key: "autoSiren", dp: "120", label: "Sirène automatique sur détection", group: "detection", type: "switch" },
  { key: "siren", dp: "159", label: "Sirène", group: "sound", type: "switch", help: "Fait sonner la caméra tout de suite." },
  { key: "soundDetect", dp: "139", label: "Détection de bruit", group: "sound", type: "switch" },
  { key: "soundSensitivity", dp: "140", label: "Sensibilité au bruit", group: "sound", type: "select", options: { "0": "Faible", "1": "Forte" } },
  { key: "volume", dp: "160", label: "Volume du haut-parleur", group: "sound", type: "number", min: 1, max: 10 },
  { key: "record", dp: "150", label: "Enregistrement sur la carte SD", group: "recording", type: "switch" },
  { key: "recordMode", dp: "151", label: "Mode d'enregistrement", group: "recording", type: "select", options: { "1": "Sur événement", "2": "En continu" } },
  { key: "onvif", dp: "237", label: "Flux vidéo local (ONVIF)", group: "network", type: "switch", help: "Ouvre un flux vidéo sur le réseau de la maison, sans passer par le cloud. Le mot de passe du flux se choisit dans l'appli Smart Life." },
];

const SD_STATUS: Record<string, string> = { "1": "en place", "2": "en défaut", "3": "pleine", "4": "formatage en cours", "5": "absente", "6": "non formatée" };

/** Directions de rotation (point 119) ; l'arrêt est un point à part (116). */
export const PTZ_DIRECTIONS = { up: "0", "up-right": "1", right: "2", "down-right": "3", down: "4", "down-left": "5", left: "6", "up-left": "7" } as const;
export type PtzDirection = keyof typeof PTZ_DIRECTIONS;
const PTZ_CONTROL = "119";
const PTZ_STOP = "116";

const fits = (def: CameraSettingDef, v: unknown): v is boolean | string | number => (def.type === "switch" ? typeof v === "boolean" : def.type === "number" ? typeof v === "number" : typeof v === "string");

/** Un état Tuya est-il celui d'une caméra ? (réglages caméra présents, et ni prise ni lumière) */
export function isTuyaCamera(dps: Dps): boolean {
  if (typeof dps["1"] === "boolean" || typeof dps["20"] === "boolean") return false;
  const marks = [typeof dps["105"] === "boolean", typeof dps["134"] === "boolean", typeof dps["150"] === "boolean", typeof dps["108"] === "string", typeof dps[PTZ_CONTROL] === "string", typeof dps["103"] === "boolean"];
  return marks.filter(Boolean).length >= 2;
}

export const cameraHasPtz = (dps: Dps): boolean => typeof dps[PTZ_CONTROL] === "string" || PTZ_STOP in dps;

/** Les réglages que cette caméra annonce, avec leur valeur. */
export function cameraSettings(dps: Dps): CameraSetting[] {
  return CAMERA_SETTINGS.flatMap((def) => {
    const v = dps[def.dp];
    if (!fits(def, v)) return [];
    // Une valeur hors de la liste connue reste visible (autre révision de la caméra).
    const options = def.options && typeof v === "string" && !(v in def.options) ? { ...def.options, [v]: `Autre (${v})` } : def.options;
    return [{ ...def, ...(options ? { options } : {}), value: v }];
  });
}

/** Informations en lecture seule (carte SD, adresse du flux local). */
export function cameraInfo(dps: Dps): CameraInfo[] {
  const out: CameraInfo[] = [];
  const sd = dps["110"];
  if (typeof sd === "number") out.push({ key: "sd", label: "Carte SD", value: SD_STATUS[String(sd)] ?? `état ${sd}` });
  const cap = dps["109"];
  if (typeof cap === "string" && /^\d+\|\d+\|\d+$/.test(cap)) {
    const [total, used] = cap.split("|").map(Number) as [number, number, number];
    if (total > 0) out.push({ key: "sdUsed", label: "Carte SD utilisée", value: `${Math.round((used / total) * 100)} % de ${(total / 1048576).toFixed(0)} Go` });
  }
  if (dps["237"] === true && typeof dps["240"] === "string" && dps["240"]) out.push({ key: "onvifHost", label: "Adresse du flux local", value: dps["240"] });
  return out;
}

/** Lectures gardées dans l'historique de NeoHome. */
export function cameraReadings(dps: Dps): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  if (typeof dps["105"] === "boolean") out.camPrivate = dps["105"];
  if (typeof dps["134"] === "boolean") out.camMotionDetect = dps["134"];
  if (typeof dps["150"] === "boolean") out.camRecord = dps["150"];
  return out;
}

/** Un réglage NeoHome → le point de données à écrire. Refuse ce que la caméra n'annonce pas. */
export function cameraSet(dps: Dps, key: string, value: unknown): Dps {
  const def = CAMERA_SETTINGS.find((d) => d.key === key);
  if (!def || !fits(def, dps[def.dp])) throw new WifiError("Cette caméra n'a pas ce réglage", 404);
  if (!fits(def, value)) throw new WifiError(`Valeur invalide pour « ${def.label} »`, 400);
  if (def.type === "select" && !(String(value) in (def.options ?? {}))) throw new WifiError(`Choix inconnu pour « ${def.label} »`, 400);
  if (def.type === "number") {
    const n = Math.round(value as number);
    if (!Number.isFinite(n) || n < (def.min ?? -Infinity) || n > (def.max ?? Infinity)) throw new WifiError(`« ${def.label} » se règle de ${def.min} à ${def.max}`, 400);
    return { [def.dp]: n };
  }
  return { [def.dp]: value };
}

/**
 * Temps que met la caméra à balayer une largeur d'image (rotation) et une hauteur d'image (inclinaison), en ms.
 * La caméra ne dit pas où elle regarde et ne sait pas « tourner de tant de degrés » : pour suivre un glissement
 * sur l'image, on la fait tourner pendant la durée qui correspond. Valeurs de départ estimées pour les caméras
 * rotatives LSC / Tuya ; chaque caméra se règle ensuite (« amplitude du glissement »).
 */
export const PTZ_SPAN_MS = { pan: 4000, tilt: 3500 } as const;
/** Un glissement ne fait jamais tourner plus longtemps que ça par axe. */
export const PTZ_NUDGE_MAX_MS = 5000;

/**
 * Un glissement sur l'image → combien de temps tourner sur chaque axe. `pan` et `tilt` sont en largeurs et
 * hauteurs d'image (positif : vers la droite, vers le haut) ; `scale` est le réglage de la caméra (1 = 100 %).
 * En dessous de 80 ms, la caméra ne réagit pas de façon fiable : on ne bouge pas.
 */
export function nudgePlan(pan: number, tilt: number, scale = 1): Array<{ direction: PtzDirection; ms: number }> {
  const ms = (v: number, span: number) => {
    const t = Math.round(Math.min(PTZ_NUDGE_MAX_MS, Math.abs(v) * span * scale));
    return t < 80 ? 0 : t;
  };
  const plan: Array<{ direction: PtzDirection; ms: number }> = [];
  const p = ms(pan, PTZ_SPAN_MS.pan);
  const t = ms(tilt, PTZ_SPAN_MS.tilt);
  if (p) plan.push({ direction: pan > 0 ? "right" : "left", ms: p });
  if (t) plan.push({ direction: tilt > 0 ? "up" : "down", ms: t });
  return plan;
}

/** Faire tourner la caméra dans une direction (elle continue jusqu'à l'arrêt), ou l'arrêter. */
export function cameraMove(dps: Dps, direction: PtzDirection | "stop"): Dps {
  if (!cameraHasPtz(dps)) throw new WifiError("Cette caméra ne tourne pas", 409);
  if (direction === "stop") return { [PTZ_STOP]: true };
  const v = PTZ_DIRECTIONS[direction];
  if (v === undefined) throw new WifiError("Direction inconnue", 400);
  return { [PTZ_CONTROL]: v };
}
