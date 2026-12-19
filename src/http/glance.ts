import type { Device } from "../devices.js";

/**
 * Un appareil en un coup d'œil, pour la carte de sa pièce sur l'accueil (web, iPhone, télé) :
 * une famille d'icône, allumé ou non, et une phrase courte.
 */
export interface Glance {
  id: string;
  name: string;
  icon: "light" | "plug" | "camera" | "presence" | "sensor" | "heat" | "boiler" | "cover" | "door" | "leak" | "other";
  /** Allumé, quelqu'un, ouvert, en chauffe… ; null quand l'appareil n'a pas d'état de ce genre. */
  on: boolean | null;
  /** Ne répond plus. */
  offline: boolean;
  /** Se commande d'un appui depuis la carte (marche / arrêt). */
  toggle: boolean;
  /** Toujours sous tension par nature (la prise de la chaudière) : ne compte pas parmi « ce qui est allumé ». */
  steady: boolean;
  /** L'état en clair : « allumée, 40 % », « personne », « cachée »… */
  text: string;
}

type Readings = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Présence, telle que la donnent le Z-Wave (« motion » = 8), le Zigbee (« occupancy ») et les simples détecteurs. */
export function presenceOf(device: Pick<Device, "kind">, r: Readings): boolean | null {
  if (!("motion" in r) && !("occupancy" in r) && device.kind !== "motion") return null;
  return r.motion === 8 || r.motion === true || r.occupancy === true || (device.kind === "motion" && r.contact === true);
}

export function glanceOf(device: Device, r: Readings, opts: { offline?: boolean; canPower?: boolean } = {}): Glance | null {
  // Ce qui fait tourner le réseau n'a rien à dire sur la vie de la pièce.
  if (device.kind === "controller" || device.kind === "repeater") return null;
  const base = { id: device.id, name: device.name, offline: Boolean(opts.offline), toggle: false, steady: Boolean(device.critical) };
  const gone = (text: string) => (opts.offline ? "ne répond pas" : text);
  const on = typeof r.on === "boolean" ? r.on : null;
  const watts = num(r.powerW);
  const toggle = Boolean(opts.canPower) && !device.critical && !opts.offline;

  switch (device.kind) {
    case "light": {
      const b = num(r.brightness);
      return { ...base, icon: "light", on, toggle, text: gone(on ? `allumée${b !== null && b > 0 && b <= 100 ? `, ${Math.round(b)} %` : ""}` : on === false ? "éteinte" : "état inconnu") };
    }
    case "plug":
    case "switch":
    case "boiler-plug":
      return { ...base, icon: "plug", on, toggle, text: gone(on ? `allumée${watts !== null && watts >= 1 ? `, ${Math.round(watts)} W` : ""}` : on === false ? "coupée" : "état inconnu") };
    case "camera": {
      const hidden = r.camPrivate === true;
      return { ...base, icon: "camera", on: opts.offline ? null : !hidden, text: gone(hidden ? "masquée" : "filme") };
    }
    case "trv":
    case "thermostat": {
      const valve = num(r.valvePosition);
      const t = num(r.temperature);
      const heating = valve !== null ? valve > 5 : null;
      return { ...base, icon: "heat", on: heating, text: gone(`${heating ? "chauffe" : "au repos"}${t !== null ? `, ${t.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} °C` : ""}`) };
    }
    case "boiler": {
      // La chaudière elle-même : ce qu'elle fait, et l'eau chaude dont on dispose.
      const burning = typeof r.burnerOn === "boolean" ? r.burnerOn : null;
      const power = num(r.burnerPower);
      const water = num(r.hotWaterTemp);
      const what = r.activity === "hotWater" ? "chauffe l'eau" : r.activity === "heating" ? `chauffe la maison${power !== null && power > 0 ? `, ${Math.round(power)} %` : ""}` : "en veille";
      return { ...base, icon: "boiler", on: burning, steady: true, text: gone(`${what}${water !== null ? `, eau à ${Math.round(water)} °C` : ""}`) };
    }
    case "cover": {
      const p = num(r.position);
      // Pendant qu'il bouge (annoncé par le volet) : « en montée » / « en descente », sinon sa position.
      const moving = r.moving === "opening" ? "en montée" : r.moving === "closing" ? "en descente" : null;
      return { ...base, icon: "cover", on: p !== null ? p > 0 : null, text: gone(moving ?? (p === null ? "volet" : p <= 0 ? "fermé" : p >= 100 ? "ouvert" : `ouvert à ${Math.round(p)} %`)) };
    }
    case "gate":
      return { ...base, icon: "door", on: null, text: gone("porte de garage") };
    case "contact":
      return { ...base, icon: "door", on: typeof r.contact === "boolean" ? r.contact : null, text: gone(r.contact === true ? "ouvert" : r.contact === false ? "fermé" : "état inconnu") };
    case "leak":
      return { ...base, icon: "leak", on: typeof r.leak === "boolean" ? r.leak : null, text: gone(r.leak === true ? "fuite détectée" : "au sec") };
    default: {
      const present = presenceOf(device, r);
      if (present !== null) return { ...base, icon: "presence", on: present, text: gone(present ? "quelqu'un" : "personne") };
      if (device.kind === "sensor") return { ...base, icon: "sensor", on: null, text: gone("mesure") };
      return { ...base, icon: on !== null ? "plug" : "other", on, toggle: on !== null && toggle, text: gone(on ? "en marche" : on === false ? "à l'arrêt" : "en ligne") };
    }
  }
}
