import { isIPv4 } from "node:net";
import { isLanIPv4, slug } from "./http.js";

/** Un service annoncé en mDNS (Bonjour / Avahi). */
export interface MdnsService {
  name: string;
  /** Type sans soulignés : `shelly`, `esphomelib`, `http`. */
  type: string;
  host: string;
  port: number;
  addresses: string[];
  txt: Record<string, string>;
}

/** Écoute le réseau `durationMs` et rend les services vus (remplacé par un faux dans les tests). */
export type MdnsScanner = (types: string[], durationMs: number) => Promise<MdnsService[]>;

/** Ce qu'on cherche : Shelly Gen2+ (`_shelly._tcp`), ESPHome (`_esphomelib._tcp`), et `_http._tcp` (Shelly Gen1, port du serveur web ESPHome). */
export const MDNS_TYPES = ["shelly", "esphomelib", "http"];

/**
 * Scanner réel, par `bonjour-service` (multicast UDP 5353). Il ne voit rien si NeoHome tourne
 * dans un conteneur Docker sans `network_mode: host` : le multicast ne traverse pas le pont Docker.
 */
export function createMdnsScanner(): MdnsScanner {
  return async (types, durationMs) => {
    const { Bonjour } = await import("bonjour-service");
    const bonjour = new Bonjour(undefined, () => {});
    const found = new Map<string, MdnsService>();
    try {
      const browsers = types.map((type) =>
        bonjour.find({ type }, (s) => {
          const svc: MdnsService = {
            name: s.name,
            type,
            host: s.host,
            port: s.port,
            addresses: (s.addresses ?? []).filter((a) => isIPv4(a)),
            txt: Object.fromEntries(Object.entries((s.txt ?? {}) as Record<string, unknown>).map(([k, v]) => [k.toLowerCase(), String(v)])),
          };
          found.set(`${type}|${s.name}|${s.host}`, svc);
        }),
      );
      await new Promise((r) => setTimeout(r, durationMs));
      for (const b of browsers) b.stop();
    } finally {
      bonjour.destroy();
    }
    return [...found.values()];
  };
}

export interface Discovered {
  /** Identifiant prévu (Shelly : identifiant de l'appareil ; ESPHome : `esphome-<nom>`). */
  id: string;
  type: "shelly" | "esphome" | "wiz";
  name: string;
  host: string;
  port: number;
  model: string | null;
  gen: number | null;
  via: "mdns" | "websocket" | "udp";
  seenAt: number;
}

const addressOf = (s: MdnsService) => s.addresses.find(isLanIPv4) ?? s.addresses[0] ?? s.host.replace(/\.$/, "");

/** Services mDNS → appareils Shelly / ESPHome (dédoublonnés). */
export function fromMdns(services: MdnsService[], now: number): Discovered[] {
  const out = new Map<string, Discovered>();
  // Port du serveur web ESPHome, annoncé à part en `_http._tcp` sur le même nom d'hôte.
  const httpPort = new Map(services.filter((s) => s.type === "http").map((s) => [s.host.toLowerCase(), s.port]));
  for (const s of services) {
    const host = addressOf(s);
    if (s.type === "shelly" || (s.type === "http" && /^shelly/i.test(s.name))) {
      const gen = s.type === "shelly" ? Number(s.txt.gen ?? 2) || 2 : 1;
      // Un Gen2+ s'annonce aussi en `_http` : la fiche `_shelly` (génération connue) l'emporte.
      if (s.type === "http" && out.has(s.name.toLowerCase())) continue;
      const id = s.name.toLowerCase();
      const prev = out.get(id);
      if (prev && prev.gen !== null && prev.gen >= gen) continue;
      out.set(id, { id, type: "shelly", name: s.txt.name || s.name, host, port: s.type === "shelly" ? 80 : s.port, model: s.txt.app ?? null, gen, via: "mdns", seenAt: now });
    } else if (s.type === "esphomelib") {
      const id = `esphome-${slug(s.name).replace(/_/g, "-")}`;
      out.set(id, { id, type: "esphome", name: s.txt.friendly_name || s.name, host, port: httpPort.get(s.host.toLowerCase()) ?? 80, model: [s.txt.project_name, s.txt.board].filter(Boolean).join(" · ") || null, gen: null, via: "mdns", seenAt: now });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "fr"));
}
