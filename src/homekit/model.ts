import type { DeviceKind } from "../devices.js";
import type { HapAccessory, HapCharacteristic, HapService, HapValue } from "./client.js";

/**
 * Ce que NeoHome comprend d'un accessoire HomeKit. Un accessoire se décrit lui-même par des
 * « services » (volet, prise, ampoule…) faits de « caractéristiques » (position, marche/arrêt…),
 * chacune repérée par un numéro : pas besoin de connaître la marque ni le modèle.
 */

/** Identifiant court d'un type HomeKit : « 0000008C-0000-1000-8000-0026BB765291 » → « 8C ». */
export function shortType(type: string): string {
  const m = /^([0-9a-f]{8})-0000-1000-8000-0026bb765291$/i.exec(type);
  return (m ? m[1]!.replace(/^0+(?=.)/, "") : type).toUpperCase();
}

const S = { info: "3E", cover: "8C", window: "8B", door: "81", outlet: "47", switch: "49", light: "43", temperature: "8A", humidity: "82", battery: "96" } as const;
const C = { name: "23", manufacturer: "20", model: "21", serial: "30", firmware: "52", on: "25", brightness: "8", position: "6D", target: "7C", moving: "72", hold: "6F", temperature: "11", humidity: "10", battery: "68" } as const;

export interface HomeKitProfile {
  kind: DeviceKind;
  /** Volet, store, fenêtre ou porte motorisés : numéros des caractéristiques. */
  cover?: { position: number; target: number; moving?: number; hold?: number };
  /** Marche / arrêt (prise, interrupteur, ampoule). */
  on?: number;
  brightness?: number;
  temperature?: number;
  humidity?: number;
  battery?: number;
}

export interface HomeKitAccessoryInfo {
  aid: number;
  name: string;
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  firmware: string | null;
  /** null : rien que NeoHome sache piloter ou lire dans cet accessoire (le pont lui-même, par exemple). */
  profile: HomeKitProfile | null;
}

const service = (a: HapAccessory, ...types: string[]): HapService | undefined => a.services.find((s) => types.includes(shortType(s.type)));
const char = (s: HapService | undefined, type: string): HapCharacteristic | undefined => s?.characteristics.find((c) => shortType(c.type) === type);
const text = (s: HapService | undefined, type: string): string | null => {
  const v = char(s, type)?.value;
  return typeof v === "string" && v.trim() ? v.trim() : null;
};
const writable = (c: HapCharacteristic | undefined) => Boolean(c?.perms?.includes("pw"));

export function profileOf(a: HapAccessory): HomeKitProfile | null {
  const cover = service(a, S.cover, S.window, S.door);
  const position = char(cover, C.position);
  const target = char(cover, C.target);
  if (position && target && writable(target)) {
    const hold = char(cover, C.hold);
    return { kind: "cover", cover: { position: position.iid, target: target.iid, ...(char(cover, C.moving) ? { moving: char(cover, C.moving)!.iid } : {}), ...(writable(hold) ? { hold: hold!.iid } : {}) } };
  }
  const battery = char(service(a, S.battery), C.battery)?.iid;
  const light = service(a, S.light);
  if (writable(char(light, C.on))) {
    const brightness = char(light, C.brightness);
    return { kind: "light", on: char(light, C.on)!.iid, ...(writable(brightness) ? { brightness: brightness!.iid } : {}) };
  }
  const outlet = service(a, S.outlet);
  if (writable(char(outlet, C.on))) return { kind: "plug", on: char(outlet, C.on)!.iid };
  const sw = service(a, S.switch);
  if (writable(char(sw, C.on))) return { kind: "switch", on: char(sw, C.on)!.iid };
  const temperature = char(service(a, S.temperature), C.temperature)?.iid;
  const humidity = char(service(a, S.humidity), C.humidity)?.iid;
  if (temperature !== undefined || humidity !== undefined) return { kind: "sensor", ...(temperature !== undefined ? { temperature } : {}), ...(humidity !== undefined ? { humidity } : {}), ...(battery !== undefined ? { battery } : {}) };
  return null;
}

export function describeAccessory(a: HapAccessory): HomeKitAccessoryInfo {
  const info = service(a, S.info);
  const main = a.services.find((s) => shortType(s.type) !== S.info && char(s, C.name));
  return {
    aid: a.aid,
    name: text(main, C.name) ?? text(info, C.name) ?? `Accessoire ${a.aid}`,
    manufacturer: text(info, C.manufacturer),
    model: text(info, C.model),
    serial: text(info, C.serial),
    firmware: text(info, C.firmware),
    profile: profileOf(a),
  };
}

/** Les caractéristiques à lire et à suivre pour ce profil. */
export function watched(p: HomeKitProfile): number[] {
  return [p.cover?.position, p.cover?.target, p.cover?.moving, p.on, p.brightness, p.temperature, p.humidity, p.battery].filter((i): i is number => i !== undefined);
}

const MOVING = ["closing", "opening", "stopped"] as const;
const pct = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : undefined);

/** Valeurs HomeKit → lectures NeoHome. Position : 0 = fermé, 100 = grand ouvert. */
export function homekitReadings(p: HomeKitProfile, values: Array<Pick<HapValue, "iid" | "value">>): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  for (const { iid, value } of values) {
    if (p.cover && iid === p.cover.position) {
      const n = pct(value);
      if (n !== undefined) out.position = n;
    } else if (p.cover && iid === p.cover.target) {
      const n = pct(value);
      if (n !== undefined) out.positionTarget = n;
    } else if (p.cover && iid === p.cover.moving) {
      const m = typeof value === "number" ? MOVING[value] : undefined;
      if (m) out.moving = m;
    } else if (iid === p.on) {
      if (typeof value === "boolean" || value === 0 || value === 1) out.on = Boolean(value);
    } else if (iid === p.brightness) {
      const n = pct(value);
      if (n !== undefined) out.brightness = n;
    } else if (iid === p.temperature) {
      if (typeof value === "number" && Number.isFinite(value)) out.temperature = Math.round(value * 10) / 10;
    } else if (iid === p.humidity) {
      const n = pct(value);
      if (n !== undefined) out.humidity = n;
    } else if (iid === p.battery) {
      const n = pct(value);
      if (n !== undefined) out.battery = n;
    }
  }
  return out;
}

/* ---------- Diagnostic : vue brute d'un accessoire ---------- */
// Pour comprendre ce qu'un pont expose vraiment (ex. la passerelle iDiamant et la question du « stop »),
// sans rien filtrer. Lecture seule.

const SERVICE_LABEL: Record<string, string> = { "3E": "infos", "8C": "volet", "8B": "fenêtre", "81": "porte", "47": "prise", "49": "interrupteur", "43": "lampe", "8A": "température", "82": "humidité", "96": "batterie" };
const CHAR_LABEL: Record<string, string> = { "23": "nom", "20": "fabricant", "21": "modèle", "30": "série", "52": "firmware", "25": "marche", "8": "luminosité", "6D": "position actuelle", "7C": "position visée", "72": "en mouvement", "6F": "maintien / stop", "11": "température", "10": "humidité", "68": "batterie" };

export interface DumpChar {
  iid: number;
  type: string;
  label: string;
  perms: string[];
  format?: string;
  value?: unknown;
  min?: number;
  max?: number;
  step?: number;
}
export interface DumpService {
  iid: number;
  type: string;
  label: string;
  characteristics: DumpChar[];
}
export interface DumpAccessory {
  aid: number;
  services: DumpService[];
}

/** Aplatit un accessoire HomeKit en services + caractéristiques lisibles (type court, rôle, droits, valeur). */
export function describeDump(a: HapAccessory): DumpAccessory {
  return {
    aid: a.aid,
    services: a.services.map((s) => ({
      iid: s.iid,
      type: shortType(s.type),
      label: SERVICE_LABEL[shortType(s.type)] ?? "?",
      characteristics: s.characteristics.map((c) => ({
        iid: c.iid,
        type: shortType(c.type),
        label: CHAR_LABEL[shortType(c.type)] ?? "?",
        perms: c.perms ?? [],
        ...(c.format ? { format: c.format } : {}),
        ...("value" in c ? { value: c.value } : {}),
        ...(c.minValue !== undefined ? { min: c.minValue } : {}),
        ...(c.maxValue !== undefined ? { max: c.maxValue } : {}),
        ...(c.minStep !== undefined ? { step: c.minStep } : {}),
      })),
    })),
  };
}
