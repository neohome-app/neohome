import type { DeviceKind } from "../devices.js";

/**
 * Shelly, 100 % local.
 *  - Gen2/Gen3/Gen4 : RPC sur HTTP (`/shelly`, `POST /rpc` → Shelly.GetStatus, Switch.Set…)
 *    https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Shelly
 *    https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Switch
 *    https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EM (Pro 3EM, triphasé)
 *    https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EMData
 *    https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/EM1 (Pro EM, EM Gen3)
 *    https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Temperature · Humidity · DevicePower (H&T)
 *  - Gen1 : `/shelly`, `/status`, `/relay/<n>?turn=on|off` (prise en charge de base).
 *    https://shelly-api-docs.shelly.cloud/gen1/
 */

export interface ShellyInfo {
  /** Identifiant stable (Gen2+ : `shellyplusplugs-80646fe1a2b4` ; Gen1 : `shplg-s-a4cf12f45a2b`). */
  id: string;
  gen: number;
  name: string | null;
  model: string | null;
  /** Nom de l'application (Gen2+ : `PlusPlugS`, `Pro3EM`, `HTG3`… ; Gen1 : type, `SHPLG-S`). */
  app: string | null;
  fw: string | null;
  mac: string | null;
  authEnabled: boolean;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/** Réponse de `GET /shelly` (sans mot de passe sur toutes les générations). */
export function parseShellyInfo(json: unknown): ShellyInfo | null {
  const j = obj(json);
  if (!j) return null;
  const gen = num(j.gen);
  if (gen !== undefined && gen >= 2 && str(j.id)) {
    return { id: String(j.id).toLowerCase(), gen, name: str(j.name), model: str(j.model), app: str(j.app), fw: str(j.ver) ?? str(j.fw_id), mac: str(j.mac), authEnabled: j.auth_en === true };
  }
  // Gen1 : {"type":"SHPLG-S","mac":"A4CF12F45A2B","auth":false,"fw":"…"}
  if (str(j.type) && str(j.mac)) {
    const type = String(j.type);
    return { id: `${type}-${String(j.mac)}`.toLowerCase().replace(/[^a-z0-9-]/g, "-"), gen: 1, name: str(j.name), model: type, app: type, fw: str(j.fw), mac: str(j.mac), authEnabled: j.auth === true };
  }
  return null;
}

/** Composants d'un état Gen2+ (`switch:0` → { type: "switch", n: 0, value }). */
function components(status: Record<string, unknown>) {
  const out: Array<{ type: string; n: number; v: Record<string, unknown> }> = [];
  for (const [k, v] of Object.entries(status)) {
    const m = /^([a-z0-9]+):(\d+)$/.exec(k);
    const o = obj(v);
    if (m && o) out.push({ type: m[1]!, n: Number(m[2]), v: o });
  }
  return out.sort((a, b) => a.type.localeCompare(b.type) || a.n - b.n);
}

/** Suffixe d'une voie : la première garde la clé de base (`powerW`), les suivantes `powerW2`, `powerW3`… */
const sfx = (n: number) => (n === 0 ? "" : String(n + 1));

/** Appareil sur pile qui dort entre deux mesures (H&T, détecteurs) : pas de relève à heure fixe possible. */
export function isSleepy(status: Record<string, unknown>): boolean {
  return components(status).some((c) => c.type === "devicepower" && obj(c.v.external)?.present !== true);
}

/**
 * État Gen2+ (`Shelly.GetStatus`, ou `params` d'un NotifyFullStatus) → lectures NeoHome.
 * Mêmes clés que les autres protocoles : on, powerW, energyKWh, temperature, humidity, battery…
 * La température interne d'une prise ou d'un module n'est PAS la température de la pièce : `deviceTemperature`.
 */
export function shellyReadings(status: Record<string, unknown>): Record<string, number | boolean> {
  const r: Record<string, number | boolean> = {};
  const set = (k: string, v: number | boolean | undefined) => {
    if (v !== undefined) r[k] = typeof v === "number" ? round(v) : v;
  };
  const comps = components(status);
  const ambient = comps.some((c) => c.type === "humidity" || c.type === "devicepower");
  for (const { type, n, v } of comps) {
    const s = sfx(n);
    switch (type) {
      case "switch":
      case "light":
      case "pm1": {
        if (type !== "pm1" && typeof v.output === "boolean") set(`on${s}`, v.output);
        set(`powerW${s}`, num(v.apower));
        set(`voltage${s}`, num(v.voltage));
        set(`currentA${s}`, num(v.current));
        const e = num(obj(v.aenergy)?.total); // Wh
        if (e !== undefined) set(`energyKWh${s}`, e / 1000);
        set(`deviceTemperature${s}`, num(obj(v.temperature)?.tC));
        break;
      }
      case "em": {
        if (n !== 0) break;
        set("powerW", num(v.total_act_power));
        set("apparentPowerVA", num(v.total_aprt_power));
        set("currentA", num(v.total_current));
        (["a", "b", "c"] as const).forEach((p, i) => {
          set(`powerW${i + 1}`, num(v[`${p}_act_power`]));
          set(`apparentPowerVA${i + 1}`, num(v[`${p}_aprt_power`]));
          set(`voltage${i + 1}`, num(v[`${p}_voltage`]));
          set(`currentA${i + 1}`, num(v[`${p}_current`]));
        });
        break;
      }
      case "emdata": {
        if (n !== 0) break;
        const t = num(v.total_act);
        const ret = num(v.total_act_ret);
        if (t !== undefined) set("energyKWh", t / 1000);
        if (ret !== undefined) set("energyReturnedKWh", ret / 1000);
        (["a", "b", "c"] as const).forEach((p, i) => {
          const e = num(v[`${p}_total_act_energy`]);
          if (e !== undefined) set(`energyKWh${i + 1}`, e / 1000);
        });
        break;
      }
      case "em1": {
        set(`powerW${s}`, num(v.act_power));
        set(`apparentPowerVA${s}`, num(v.aprt_power));
        set(`voltage${s}`, num(v.voltage));
        set(`currentA${s}`, num(v.current));
        break;
      }
      case "em1data": {
        const e = num(v.total_act_energy);
        const ret = num(v.total_act_ret_energy);
        if (e !== undefined) set(`energyKWh${s}`, e / 1000);
        if (ret !== undefined) set(`energyReturnedKWh${s}`, ret / 1000);
        break;
      }
      case "temperature": {
        // H&T : la mesure de la pièce. Sondes du module Add-on : id 100 et plus. Sinon (Pro 3EM…) : interne.
        const t = num(v.tC);
        if (ambient || n >= 100) set(`temperature${sfx(n >= 100 ? n - 100 : n)}`, t);
        else set(`deviceTemperature${s}`, t);
        break;
      }
      case "humidity":
        set(`humidity${sfx(n >= 100 ? n - 100 : n)}`, num(v.rh));
        break;
      case "illuminance":
        if (n === 0) set("illuminance", num(v.lux));
        break;
      case "devicepower":
        if (n === 0) set("battery", num(obj(v.battery)?.percent));
        break;
      case "smoke":
        if (n === 0 && typeof v.alarm === "boolean") set("smoke", v.alarm);
        break;
    }
  }
  set("wifiRssi", num(obj(status.wifi)?.rssi));
  return r;
}

/** Fusionne une notification partielle (NotifyStatus) dans le dernier état complet connu. */
export function mergeStatus(base: Record<string, unknown> | null, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(base ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (k === "ts") continue;
    const a = obj(out[k]);
    const b = obj(v);
    out[k] = a && b ? mergeStatus(a, b) : v;
  }
  return out;
}

/** État Gen1 (`GET /status`) → lectures NeoHome. */
export function shellyGen1Readings(status: Record<string, unknown>): Record<string, number | boolean> {
  const r: Record<string, number | boolean> = {};
  const set = (k: string, v: number | boolean | undefined) => {
    if (v !== undefined) r[k] = typeof v === "number" ? round(v) : v;
  };
  const arr = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(obj).filter((x): x is Record<string, unknown> => Boolean(x)) : []);
  arr(status.relays).forEach((x, i) => typeof x.ison === "boolean" && set(`on${sfx(i)}`, x.ison));
  arr(status.meters).forEach((x, i) => {
    set(`powerW${sfx(i)}`, num(x.power));
    const t = num(x.total); // watt-minutes
    if (t !== undefined) set(`energyKWh${sfx(i)}`, t / 60_000);
  });
  const em = arr(status.emeters);
  if (em.length === 3) {
    // Shelly 3EM (Gen1) : une voie par phase, et le total.
    em.forEach((x, i) => {
      set(`powerW${i + 1}`, num(x.power));
      set(`voltage${i + 1}`, num(x.voltage));
      set(`currentA${i + 1}`, num(x.current));
      const t = num(x.total); // Wh
      if (t !== undefined) set(`energyKWh${i + 1}`, t / 1000);
    });
    const sum = (k: string) => (em.every((x) => num(x[k]) !== undefined) ? em.reduce((s, x) => s + num(x[k])!, 0) : undefined);
    set("powerW", sum("power"));
    const tot = sum("total");
    if (tot !== undefined) set("energyKWh", tot / 1000);
  } else {
    em.forEach((x, i) => {
      set(`powerW${sfx(i)}`, num(x.power));
      set(`voltage${sfx(i)}`, num(x.voltage));
      const t = num(x.total);
      if (t !== undefined) set(`energyKWh${sfx(i)}`, t / 1000);
    });
  }
  const tmp = obj(status.tmp);
  if (tmp && num(tmp.tC) !== undefined && tmp.is_valid !== false) set(obj(status.hum) ? "temperature" : "deviceTemperature", num(tmp.tC));
  else set("deviceTemperature", num(status.temperature));
  set("humidity", num(obj(status.hum)?.value));
  set("battery", num(obj(status.bat)?.value));
  set("wifiRssi", num(obj(status.wifi_sta)?.rssi));
  return r;
}

/** Ce que NeoHome commande pour « marche / arrêt » (première voie). */
export type ShellyPowerTarget = { gen: 2; component: "Switch" | "Light"; id: number } | { gen: 1; relay: number };

export function shellyPowerTarget(gen: number, status: Record<string, unknown>): ShellyPowerTarget | null {
  if (gen === 1) return Array.isArray(status.relays) && status.relays.length ? { gen: 1, relay: 0 } : null;
  const c = components(status).find((x) => x.type === "switch" || x.type === "light");
  return c ? { gen: 2, component: c.type === "switch" ? "Switch" : "Light", id: c.n } : null;
}

/** Ce qu'est probablement l'appareil, pour pré-remplir le type à l'ajout. */
export function shellyKind(gen: number, status: Record<string, unknown>): DeviceKind {
  const r = gen === 1 ? shellyGen1Readings(status) : shellyReadings(status);
  const types = new Set(components(status).map((c) => c.type));
  if (types.has("em") || types.has("em1") || (Array.isArray(status.emeters) && status.emeters.length)) return "meter";
  if (types.has("smoke")) return "smoke";
  if (types.has("light")) return "light";
  if ("on" in r) return "powerW" in r ? "plug" : "switch";
  if ("powerW" in r) return "meter";
  if ("temperature" in r || "humidity" in r) return "sensor";
  return "other";
}
