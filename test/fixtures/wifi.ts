/**
 * Réponses d'appareils Wi-Fi réels (forme des documentations Shelly Gen2/Gen1 et ESPHome web_server),
 * et un faux réseau local qui les sert à un `fetch` injecté.
 */
import { createHash } from "node:crypto";

export const PLUG_S_INFO = {
  name: "Prise chaudière",
  id: "shellyplusplugs-80646fe1a2b4",
  mac: "80646FE1A2B4",
  slot: 0,
  model: "SNPL-00112EU",
  gen: 2,
  fw_id: "20241011-114455/1.4.4-g6d2a586",
  ver: "1.4.4",
  app: "PlusPlugS",
  auth_en: false,
  auth_domain: null,
};

export const PLUG_S_STATUS = {
  ble: {},
  cloud: { connected: false },
  mqtt: { connected: false },
  "switch:0": {
    id: 0,
    source: "init",
    output: true,
    apower: 1850.3,
    voltage: 231.4,
    freq: 50,
    current: 8.042,
    aenergy: { total: 123456.789, by_minute: [30838.2, 30838.2, 30838.2], minute_ts: 1761660000 },
    ret_aenergy: { total: 0, by_minute: [0, 0, 0], minute_ts: 1761660000 },
    temperature: { tC: 41.2, tF: 106.2 },
  },
  sys: { mac: "80646FE1A2B4", restart_required: false, time: "16:40", unixtime: 1761660000, uptime: 81234, ram_size: 260000, ram_free: 120000 },
  wifi: { sta_ip: "192.168.1.42", status: "got ip", ssid: "Maison", rssi: -58 },
  ws: { connected: false },
};

export const PRO_3EM_INFO = { name: null, id: "shellypro3em-08f9e0e5b7c4", mac: "08F9E0E5B7C4", slot: 0, model: "SPEM-003CEBEU", gen: 2, fw_id: "20241011-114449/1.4.4-g6d2a586", ver: "1.4.4", app: "Pro3EM", auth_en: true, auth_domain: "shellypro3em-08f9e0e5b7c4" };

export const PRO_3EM_STATUS = {
  "em:0": {
    id: 0,
    a_current: 2.81,
    a_voltage: 232.1,
    a_act_power: 612.4,
    a_aprt_power: 652.2,
    a_pf: 0.94,
    a_freq: 50,
    b_current: 0.52,
    b_voltage: 230.8,
    b_act_power: 96.3,
    b_aprt_power: 120,
    b_pf: 0.8,
    b_freq: 50,
    c_current: 9.4,
    c_voltage: 229.5,
    c_act_power: 2140.8,
    c_aprt_power: 2157.3,
    c_pf: 0.99,
    c_freq: 50,
    n_current: null,
    total_current: 12.73,
    total_act_power: 2849.5,
    total_aprt_power: 2929.5,
    user_calibrated_phase: [],
  },
  "emdata:0": {
    id: 0,
    a_total_act_energy: 1200345.5,
    a_total_act_ret_energy: 0,
    b_total_act_energy: 450123.1,
    b_total_act_ret_energy: 0,
    c_total_act_energy: 3890001.9,
    c_total_act_ret_energy: 1520.4,
    total_act: 5540470.5,
    total_act_ret: 1520.4,
  },
  "temperature:0": { id: 0, tC: 48.1, tF: 118.6 },
  eth: { ip: null },
  sys: { mac: "08F9E0E5B7C4", uptime: 1000 },
  wifi: { sta_ip: "192.168.1.50", status: "got ip", ssid: "Maison", rssi: -49 },
};

export const HT_G3_INFO = { name: "Chambre", id: "shellyhtg3-e4b3232a1b2c", mac: "E4B3232A1B2C", slot: 0, model: "S3SN-0U12A", gen: 3, fw_id: "20241011-120000/1.4.5", ver: "1.4.5", app: "HTG3", auth_en: false, auth_domain: null };

export const HT_G3_STATUS = {
  "devicepower:0": { id: 0, battery: { V: 5.61, percent: 87 }, external: { present: false } },
  "humidity:0": { id: 0, rh: 54.2 },
  "temperature:0": { id: 0, tC: 19.6, tF: 67.3 },
  sys: { mac: "E4B3232A1B2C", wakeup_period: 7200 },
  wifi: { sta_ip: "192.168.1.61", status: "got ip", ssid: "Maison", rssi: -71 },
};

export const GEN1_PLUG_SHELLY = { type: "SHPLG-S", mac: "A4CF12F45A2B", auth: false, fw: "20230913-112003/v1.14.0-gcb84623", num_outputs: 1, num_meters: 1 };
export const GEN1_PLUG_STATUS = {
  wifi_sta: { connected: true, ssid: "Maison", ip: "192.168.1.70", rssi: -60 },
  relays: [{ ison: false, has_timer: false, overpower: false, source: "http" }],
  meters: [{ power: 0, overpower: 0, is_valid: true, timestamp: 1761660000, counters: [0, 0, 0], total: 90000 }],
  temperature: 30.5,
  overtemperature: false,
};

/** Flux /events d'un ESPHome (web_server v3) : config, états initiaux en détail complet. */
export const ESPHOME_EVENTS = [
  "retry: 30000",
  "id: 1",
  "event: ping",
  'data: {"title":"Capteur cave","comment":"","ota":true,"log":true,"lang":"en"}',
  "",
  "event: state",
  'data: {"id":"sensor-cave_temperature","name":"Cave température","icon":"","entity_category":0,"value":12.5,"state":"12.5 °C","uom":"°C"}',
  "",
  "event: state",
  'data: {"id":"sensor-cave_humidite","name":"Cave humidité","value":81.3,"state":"81.3 %"}',
  "",
  "event: state",
  // Format 2026.1.3 → 2026.8 : name_id porte le nouvel identifiant.
  'data: {"id":"switch-deshumidificateur","name_id":"switch/Déshumidificateur","name":"Déshumidificateur","value":false,"state":"OFF"}',
  "",
  "event: state",
  'data: {"id":"sensor-consommation","name":"Consommation","value":0.42,"state":"0.42 kW"}',
  "",
  "event: state",
  'data: {"id":"sensor-uptime","name":"Uptime","value":3600,"state":"3600 s","uom":"s"}',
  "",
  "event: state",
  'data: {"id":"button-restart","name":"Restart","state":""}',
  "",
  "event: state",
  'data: {"id":"binary_sensor-porte_cave","name":"Porte cave","value":true,"state":"ON"}',
  "",
  "event: log",
  "data: [I][app:102]: ESPHome version 2026.9.0",
  "",
  "",
].join("\r\n");

export const ESPHOME_UPDATE = ['event: state', 'data: {"id":"switch-deshumidificateur","name_id":"switch/Déshumidificateur","value":true,"state":"ON"}', "", 'event: state', 'data: {"id":"sensor-cave_temperature","value":12.7,"state":"12.7 °C"}', "", ""].join("\n");

type Handler = (req: { method: string; path: string; headers: Record<string, string>; body?: string }) => Response | Promise<Response>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
export const sse = (text: string) =>
  new Response(
    new ReadableStream({
      start(c) {
        // En plusieurs morceaux, coupés n'importe où.
        const enc = new TextEncoder();
        for (let i = 0; i < text.length; i += 37) c.enqueue(enc.encode(text.slice(i, i + 37)));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );

/** Vérifie une réponse Digest SHA-256 comme le ferait un Shelly (calcul indépendant du code testé). */
export function checkDigest(header: string | undefined, method: string, password: string): boolean {
  if (!header?.startsWith("Digest ")) return false;
  const p: Record<string, string> = {};
  for (const m of header.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)) p[m[1]!] = m[2] ?? m[3] ?? "";
  const H = (s: string) => createHash("sha256").update(s).digest("hex");
  const ha1 = H(`admin:${p.realm}:${password}`);
  const ha2 = H(`${method}:${p.uri}`);
  return p.username === "admin" && p.response === H(`${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:auth:${ha2}`);
}

/**
 * Faux réseau : `devices[host]` répond aux chemins connus. Garde la trace de chaque requête.
 * Un hôte absent ⇒ erreur réseau (comme un fetch vers une IP éteinte).
 */
export class FakeLan {
  calls: Array<{ method: string; url: string; body?: string; auth?: string }> = [];
  devices = new Map<string, Record<string, Handler>>();

  on(host: string, routes: Record<string, Handler>) {
    this.devices.set(host, { ...(this.devices.get(host) ?? {}), ...routes });
    return this;
  }

  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(url);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    this.calls.push({ method, url, body: typeof init.body === "string" ? init.body : undefined, auth: headers.authorization });
    const routes = this.devices.get(u.host);
    if (!routes) {
      const e = new TypeError("fetch failed") as TypeError & { cause?: unknown };
      e.cause = { code: "EHOSTUNREACH" };
      throw e;
    }
    // Les Shelly Gen2 répondent aussi en POST /rpc : on route d'après la méthode RPC.
    let key = `${method} ${u.pathname}${u.search}`;
    if (method === "POST" && u.pathname === "/rpc" && typeof init.body === "string") key = `RPC ${(JSON.parse(init.body) as { method: string }).method}`;
    const h = routes[key] ?? routes[`${method} ${u.pathname}`];
    if (!h) return new Response("Not Found", { status: 404 });
    return h({ method, path: `${u.pathname}${u.search}`, headers, body: typeof init.body === "string" ? init.body : undefined });
  };
}

export const ok = json;
/** Réponse RPC Gen2 (`{"id":1,"src":…,"result":…}`). */
export const rpc = (src: string, result: unknown) => json({ id: 1, src, result });
