import type { DeviceKind } from "../devices.js";
import { slug } from "./http.js";

/**
 * ESPHome, par son serveur web intégré (composant `web_server:`, version 2 ou 3) :
 *  - flux `GET /events` (Server-Sent Events) : `ping` (au branchement, la config : titre…),
 *    puis un `state` par entité, puis chaque changement ;
 *  - ordres `POST /switch/<entité>/turn_on|turn_off`, `POST /light/<entité>/turn_on|turn_off`.
 * https://esphome.io/web-api/ · https://esphome.io/components/web_server/
 *
 * Identifiant d'entité : ancien format `sensor-temperature` (domaine-object_id), nouveau
 * format `sensor/Température` (domaine/nom) depuis ESPHome 2026.8 ; entre 2026.1.3 et 2026.8,
 * le nouveau format arrive dans `name_id`. On lit `name_id`, sinon `id`.
 */

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
}

/** Découpe un flux SSE en événements (morceaux arbitraires, fins de ligne \n ou \r\n). */
export class SseParser {
  private buf = "";
  private event = "message";
  private data: string[] = [];
  private id: string | undefined;

  push(chunk: string): SseEvent[] {
    this.buf += chunk;
    const out: SseEvent[] = [];
    let i: number;
    while ((i = this.buf.search(/\r?\n/)) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + (this.buf[i] === "\r" ? 2 : 1));
      if (line === "") {
        if (this.data.length) out.push({ event: this.event, data: this.data.join("\n"), id: this.id });
        this.event = "message";
        this.data = [];
        continue;
      }
      if (line.startsWith(":")) continue;
      const c = line.indexOf(":");
      const field = c < 0 ? line : line.slice(0, c);
      const value = c < 0 ? "" : line.slice(c + 1).replace(/^ /, "");
      if (field === "event") this.event = value;
      else if (field === "data") this.data.push(value);
      else if (field === "id") this.id = value;
    }
    return out;
  }
}

/** Un message `state` du flux. */
export interface EspState {
  id: string;
  name_id?: string;
  name?: string;
  value?: unknown;
  state?: unknown;
  uom?: string;
}

export interface EspEntity {
  /** Identifiant tel que reçu (nouveau format si disponible). */
  id: string;
  domain: string;
  /** Chemin d'URL de l'entité, sans la barre initiale (`switch/relay`, `switch/Relais%20pompe`). */
  path: string;
  name: string;
}

export function espEntity(e: EspState): EspEntity | null {
  const full = typeof e.name_id === "string" && e.name_id.includes("/") ? e.name_id : e.id;
  if (typeof full !== "string" || !full) return null;
  if (full.includes("/")) {
    const parts = full.split("/");
    const domain = parts[0]!;
    return { id: full, domain, path: parts.map((p, i) => (i === 0 ? p : encodeURIComponent(p))).join("/"), name: e.name ?? parts.at(-1)! };
  }
  const dash = full.indexOf("-");
  if (dash < 1) return null;
  const domain = full.slice(0, dash);
  const objectId = full.slice(dash + 1);
  return { id: full, domain, path: `${domain}/${encodeURIComponent(objectId)}`, name: e.name ?? objectId.replace(/_/g, " ") };
}

/** Unité d'un capteur : `uom` (détail complet) ou ce qui suit le nombre dans `state` (« 21.4 °C »). */
export function espUnit(e: EspState): string {
  if (typeof e.uom === "string") return e.uom.trim();
  if (typeof e.state === "string") return e.state.replace(/^\s*-?[\d.,]+(e[+-]?\d+)?\s*/i, "").trim();
  return "";
}

const has = (name: string, re: RegExp) => re.test(name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase());

/**
 * Clé de lecture NeoHome proposée pour une entité. `null` : entité ignorée (bouton, réglage…).
 * La première entité d'un genre prend la clé commune (`temperature`, `on`…), les autres une clé
 * propre à l'appareil (`esp_<nom>`), pour ne jamais mélanger deux mesures.
 */
export function suggestKey(ent: EspEntity, e: EspState): { key: string; scale?: number } | null {
  const n = ent.name;
  switch (ent.domain) {
    case "switch":
    case "light":
      return { key: "on" };
    case "binary_sensor":
      if (has(n, /porte|door|fenetre|window|contact|ouvert|open/)) return { key: "open" };
      if (has(n, /mouvement|motion|presence|occupancy|pir/)) return { key: "occupancy" };
      if (has(n, /fuite|leak|water|eau|inond/)) return { key: "leak" };
      if (has(n, /fumee|smoke/)) return { key: "smoke" };
      return null;
    case "sensor": {
      const u = espUnit(e);
      if (u === "°C") return { key: has(n, /cpu|chip|interne|internal|esp/) ? "deviceTemperature" : "temperature" };
      if (u === "%" && has(n, /humid/)) return { key: "humidity" };
      if (u === "%" && has(n, /batt/)) return { key: "battery" };
      if (u === "W") return { key: "powerW" };
      if (u === "kW") return { key: "powerW", scale: 1000 };
      if (u === "kWh") return { key: "energyKWh" };
      if (u === "Wh") return { key: "energyKWh", scale: 0.001 };
      if (u === "V") return { key: "voltage" };
      if (u === "A") return { key: "currentA" };
      if (u === "VA") return { key: "apparentPowerVA" };
      if (u === "lx") return { key: "illuminance" };
      if (u === "hPa") return { key: "pressure" };
      if (u === "ppm" && has(n, /co2|co₂/)) return { key: "co2" };
      if (u === "dBm") return { key: "wifiRssi" };
      return null;
    }
    default:
      return null;
  }
}

/** Domaines dont on garde les valeurs (les autres : boutons, réglages, sélecteurs… ignorés). */
const KEPT = new Set(["sensor", "binary_sensor", "switch", "light", "text_sensor"]);

/**
 * Attribue une clé de lecture stable à une entité, en tenant compte de celles déjà prises.
 * `keys` est conservé dans la configuration de l'appareil (même clé après un redémarrage).
 */
export function assignKey(ent: EspEntity, e: EspState, keys: Record<string, string | null>): { key: string | null; added: boolean } {
  if (ent.id in keys) return { key: keys[ent.id] ?? null, added: false };
  if (!KEPT.has(ent.domain)) {
    keys[ent.id] = null;
    return { key: null, added: true };
  }
  const taken = new Set(Object.values(keys).filter((k): k is string => Boolean(k)));
  const s = suggestKey(ent, e);
  let key = s && !taken.has(s.key) ? s.key : `esp_${slug(ent.name) || slug(ent.id)}`;
  // Deux entités au même nom (rare) : suffixe.
  for (let i = 2; taken.has(key); i++) key = `${key.replace(/_\d+$/, "")}_${i}`;
  keys[ent.id] = key;
  return { key, added: true };
}

/** Valeur NeoHome d'un état ESPHome (nombre, booléen ou texte), mise à l'échelle si besoin. */
export function espValue(ent: EspEntity, e: EspState, key?: string | null): number | boolean | string | undefined {
  if (ent.domain === "switch" || ent.domain === "light" || ent.domain === "binary_sensor") {
    if (typeof e.value === "boolean") return e.value;
    if (e.state === "ON") return true;
    if (e.state === "OFF") return false;
    return undefined;
  }
  if (ent.domain === "text_sensor") return typeof e.state === "string" ? e.state : undefined;
  if (typeof e.value === "number" && Number.isFinite(e.value)) {
    // Mise à l'échelle (Wh → kWh, kW → W) seulement sous la clé commune, qui a une unité fixe.
    const sug = suggestKey(ent, e);
    const s = sug && (key === undefined || key === sug.key) ? (sug.scale ?? 1) : 1;
    return Math.round(e.value * s * 1000) / 1000;
  }
  return undefined;
}

/** Ce qu'est probablement l'appareil, d'après ses entités. */
export function esphomeKind(keys: Record<string, string | null>): DeviceKind {
  const ids = Object.keys(keys);
  const vals = new Set(Object.values(keys));
  if (ids.some((i) => i.startsWith("light"))) return "light";
  if (vals.has("on")) return vals.has("powerW") ? "plug" : "switch";
  if (vals.has("open")) return "contact";
  if (vals.has("occupancy")) return "motion";
  if (vals.has("leak")) return "leak";
  if (vals.has("smoke")) return "smoke";
  if (vals.has("powerW")) return "meter";
  if (vals.has("temperature") || vals.has("humidity")) return "sensor";
  return "other";
}
