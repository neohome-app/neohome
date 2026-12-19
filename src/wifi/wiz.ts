import { createSocket, type Socket } from "node:dgram";
import { networkInterfaces } from "node:os";
import type { Action, ActionSet, LightCaps } from "../commands/types.js";
import type { DeviceKind } from "../devices.js";
import { isLanIPv4, WifiError } from "./http.js";

/**
 * WiZ (ampoules et prises Wi-Fi de Signify) : des messages JSON en UDP, sans clé ni cloud.
 * Port 38899 pour les ordres et les lectures, port 38900 pour les changements que l'appareil
 * pousse de lui-même une fois qu'on s'est inscrit auprès de lui.
 * Seule condition : « Autoriser la communication locale » dans l'appli WiZ (activé d'origine).
 */
export const WIZ_PORT = 38899;
export const WIZ_PUSH_PORT = 38900;

export interface WizMessage {
  method: string;
  params?: Record<string, unknown>;
}

export interface WizReply {
  method?: string;
  result?: Record<string, unknown>;
  params?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

/** Le canal UDP vers les appareils WiZ (remplacé par un faux dans les tests). */
export interface WizSocket {
  /** Envoie un message et attend la réponse de la même méthode. */
  request(host: string, msg: WizMessage, timeoutMs?: number): Promise<WizReply>;
  /** Diffuse une recherche sur le réseau et rend ceux qui ont répondu. */
  discover(durationMs: number): Promise<Array<{ host: string; mac: string }>>;
  /** Demande à l'appareil de pousser ses changements (à renouveler régulièrement). */
  register(host: string): void;
  /** Changements poussés par les appareils (`syncPilot`). */
  onPush(cb: (host: string, params: Record<string, unknown>) => void): void;
  close(): void;
}

export interface WizCaps {
  /** Prise : marche / arrêt seulement. */
  socket: boolean;
  dim: boolean;
  color: boolean;
  kelvin: { min: number; max: number } | null;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
const hex2 = (v: number) => byte(v).toString(16).padStart(2, "0");

export const rgbToHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new WifiError("Couleur invalide (attendu : #rrggbb)");
  return { r: parseInt(m[1]!, 16), g: parseInt(m[2]!, 16), b: parseInt(m[3]!, 16) };
}

export const wizId = (mac: string) => `wiz-${mac.toLowerCase().replace(/[^0-9a-f]/g, "")}`;

/**
 * Ce que l'appareil sait faire, d'après son nom de module (`ESP01_SHRGB1C_31`, `ESP01_SHTW1C_31`,
 * `ESP01_SHDW1_31`, `ESP10_SOCKET_06`…) : RGB = couleur et blancs, TW = blancs réglables,
 * DW = variation seule, SOCKET = prise. Un module inconnu est traité en variateur simple.
 */
export function wizCaps(moduleName: string | null | undefined, kelvinRange?: { min: number; max: number } | null): WizCaps {
  const id = (moduleName ?? "").toUpperCase().split("_")[1] ?? "";
  if (id.includes("SOCKET")) return { socket: true, dim: false, color: false, kelvin: null };
  const color = id.includes("RGB");
  const tunable = color || id.includes("TW");
  return { socket: false, dim: true, color, kelvin: tunable ? (kelvinRange ?? (color ? { min: 2200, max: 6500 } : { min: 2700, max: 6500 })) : null };
}

/** Plage de blancs annoncée par l'appareil : `cctRange` (firmwares récents) ou `extRange` / `whiteRange`. */
export function wizKelvinRange(...configs: Array<Record<string, unknown> | null | undefined>): { min: number; max: number } | null {
  for (const c of configs) {
    for (const key of ["cctRange", "extRange", "whiteRange"]) {
      const v = c?.[key];
      if (!Array.isArray(v)) continue;
      const ks = v.map(num).filter((x): x is number => x !== undefined && x >= 1000 && x <= 10000);
      if (ks.length >= 2) return { min: Math.min(...ks), max: Math.max(...ks) };
    }
  }
  return null;
}

export const wizKind = (caps: WizCaps): DeviceKind => (caps.socket ? "plug" : "light");

/** Nom lisible du modèle, pour la fiche de l'appareil. */
export const wizLabel = (caps: WizCaps) => `WiZ · ${caps.socket ? "prise" : caps.color ? "ampoule couleur" : caps.kelvin ? "ampoule à blancs réglables" : "ampoule à variation"}`;

export function wizActions(caps: WizCaps): ActionSet {
  if (caps.socket) return { power: true };
  const light: LightCaps = { brightness: caps.dim, color: caps.color, ...(caps.kelvin ? { kelvin: caps.kelvin } : {}) };
  return { power: true, light };
}

/** État rendu par `getPilot` (ou poussé par `syncPilot`) → lectures NeoHome. */
export function wizReadings(pilot: Record<string, unknown>): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  if (typeof pilot.state === "boolean") out.on = pilot.state;
  const dimming = num(pilot.dimming);
  if (dimming !== undefined) out.brightness = Math.round(dimming);
  const temp = num(pilot.temp);
  const r = num(pilot.r);
  const g = num(pilot.g);
  const b = num(pilot.b);
  const scene = num(pilot.sceneId);
  if (temp !== undefined && temp > 0) {
    out.colorTemp = Math.round(temp);
    out.lightMode = "white";
  } else if (r !== undefined && g !== undefined && b !== undefined) {
    out.color = rgbToHex(r, g, b);
    out.lightMode = "color";
  } else if (scene !== undefined && scene > 0) {
    out.lightMode = "scene";
  }
  const rssi = num(pilot.rssi);
  if (rssi !== undefined) out.wifiRssi = rssi;
  return out;
}

/** Un ordre NeoHome → paramètres `setPilot`. La variation WiZ va de 10 à 100. */
export function wizPilot(action: Action, caps: WizCaps): Record<string, unknown> {
  if (action.action === "power") return { state: action.value };
  if (action.action !== "light") throw new WifiError("Une lumière WiZ ne sait pas faire cela", 409);
  const v = action.value;
  if (v.on === false) return { state: false };
  const p: Record<string, unknown> = { state: true };
  if (v.brightness !== undefined && caps.dim) p.dimming = Math.min(100, Math.max(10, Math.round(v.brightness)));
  if (v.kelvin !== undefined && caps.kelvin) p.temp = Math.min(caps.kelvin.max, Math.max(caps.kelvin.min, Math.round(v.kelvin)));
  else if (v.color !== undefined && caps.color) Object.assign(p, hexToRgb(v.color));
  return p;
}

/** L'adresse de cette machine sur le même réseau que l'appareil (pour l'inscription aux changements). */
export function localAddressFor(host: string, ifaces = networkInterfaces()): string | null {
  const all = Object.values(ifaces)
    .flatMap((l) => l ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal);
  const prefix = (ip: string, bits: number) => ip.split(".").map(Number).reduce((n, o) => (n << 8) | o, 0) >>> (32 - bits);
  const maskBits = (mask: string) => mask.split(".").map(Number).reduce((n, o) => n + o.toString(2).replace(/0/g, "").length, 0);
  for (const a of all) {
    const bits = maskBits(a.netmask);
    if (bits > 0 && bits <= 32 && prefix(a.address, bits) === prefix(host, bits)) return a.address;
  }
  return all.find((a) => isLanIPv4(a.address))?.address ?? null;
}

const REGISTRATION = (ip: string, register: boolean): WizMessage => ({ method: "registration", params: { phoneMac: "AAAAAAAAAAAA", register, phoneIp: ip, id: "1" } });

/** Canal réel : une prise UDP pour les demandes et la recherche, une autre sur 38900 pour les changements poussés. */
export function createWizSocket(opts: { port?: number; pushPort?: number; broadcast?: string; log?: (level: "info" | "warn", msg: string) => void } = {}): WizSocket {
  const port = opts.port ?? WIZ_PORT;
  const sock: Socket = createSocket({ type: "udp4", reuseAddr: true });
  const push: Socket = createSocket({ type: "udp4", reuseAddr: true });
  const waiting = new Map<string, Array<{ method: string; done: (r: WizReply) => void }>>();
  let found: Map<string, string> | null = null;
  let onPush: ((host: string, params: Record<string, unknown>) => void) | null = null;
  let ready: Promise<void> | null = null;
  let pushReady = false;

  const parse = (buf: Buffer): WizReply | null => {
    try {
      const m = JSON.parse(buf.toString("utf8")) as WizReply;
      return m && typeof m === "object" ? m : null;
    } catch {
      return null;
    }
  };

  sock.on("message", (buf, rinfo) => {
    const m = parse(buf);
    if (!m) return;
    if (m.method === "registration" && found && typeof m.result?.mac === "string") found.set(rinfo.address, m.result.mac);
    if (m.method === "syncPilot" && m.params) return void onPush?.(rinfo.address, m.params);
    const list = waiting.get(rinfo.address);
    const i = list?.findIndex((w) => w.method === m.method) ?? -1;
    if (list && i >= 0) list.splice(i, 1)[0]!.done(m);
  });
  sock.on("error", (err) => opts.log?.("warn", `WiZ : ${err.message}`));
  push.on("message", (buf, rinfo) => {
    const m = parse(buf);
    if (m?.method === "syncPilot" && m.params) onPush?.(rinfo.address, m.params);
  });
  // Port déjà pris (autre logiciel WiZ sur la machine) : on se passe des changements poussés, la relève suffit.
  push.on("error", (err) => opts.log?.("warn", `WiZ : pas d'écoute des changements (${err.message}), relève seule`));

  const bind = () =>
    (ready ??= new Promise<void>((resolve, reject) => {
      sock.once("error", reject);
      sock.bind(0, () => {
        sock.setBroadcast(true);
        sock.off("error", reject);
        resolve();
      });
      push.bind(opts.pushPort ?? WIZ_PUSH_PORT, () => (pushReady = true));
    }));

  const send = (host: string, msg: WizMessage) => sock.send(Buffer.from(JSON.stringify(msg)), port, host, () => {});

  return {
    async request(host, msg, timeoutMs = 3_000) {
      await bind();
      return new Promise<WizReply>((resolve, reject) => {
        const entry = { method: msg.method, done: (r: WizReply) => (cleanup(), resolve(r)) };
        const list = waiting.get(host) ?? [];
        list.push(entry);
        waiting.set(host, list);
        // L'UDP perd des paquets : on redemande, à intervalles croissants, jusqu'au délai.
        const retries = [0, 350, 900, 1_800].filter((d) => d < timeoutMs).map((d) => setTimeout(() => send(host, msg), d));
        const timer = setTimeout(() => (cleanup(), reject(new WifiError(`pas de réponse de ${host}`, 504))), timeoutMs);
        function cleanup() {
          clearTimeout(timer);
          for (const t of retries) clearTimeout(t);
          const l = waiting.get(host);
          const i = l?.indexOf(entry) ?? -1;
          if (l && i >= 0) l.splice(i, 1);
        }
      });
    },
    async discover(durationMs) {
      await bind();
      found = new Map();
      const msg = Buffer.from(JSON.stringify(REGISTRATION("0.0.0.0", false)));
      const shout = () => sock.send(msg, port, opts.broadcast ?? "255.255.255.255", () => {});
      shout();
      const again = setTimeout(shout, Math.min(700, durationMs / 2));
      await new Promise((r) => setTimeout(r, durationMs));
      clearTimeout(again);
      const out = [...found].map(([host, mac]) => ({ host, mac }));
      found = null;
      return out;
    },
    register(host) {
      const ip = pushReady ? localAddressFor(host) : null;
      if (ip) void bind().then(() => send(host, REGISTRATION(ip, true)));
    },
    onPush(cb) {
      onPush = cb;
    },
    close() {
      for (const s of [sock, push]) {
        try {
          s.close();
        } catch {
          /* déjà fermée */
        }
      }
    },
  };
}
