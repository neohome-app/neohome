import type { Device } from "../devices.js";
import type { DumpAccessory } from "../homekit/model.js";
import type { MatterNodeView } from "../matter/bridge.js";
import type { StoredValue } from "../store/db.js";
import type { WifiDeviceConfig } from "../wifi/manager.js";
import type { ZigbeeDeviceView, ZigbeeNetworkView } from "../zigbee/bridge.js";

/**
 * Page « Avancé » d'un appareil : tout ce que NeoHome sait de lui, en lecture seule, pour ceux qui veulent
 * aller plus loin que les écrans de tous les jours (et pour le dépannage : « Copier pour le support »).
 *
 * Le serveur compose les blocs et leurs lignes ; les applis n'ont qu'à les afficher, si bien que le web,
 * l'iPhone et la télé montrent la même chose sans rien savoir des protocoles.
 *
 * Jamais de secret ici : ni mot de passe, ni clé locale Tuya, ni clé d'appairage HomeKit.
 */

export interface AdvancedRow {
  label: string;
  value: string;
  /** Moment (ms) auquel la valeur se rapporte : l'appli l'affiche à sa façon (« il y a 9 min »). */
  time?: number;
  /** Précision courte, à droite de la valeur (d'où elle vient, ses droits…). */
  detail?: string;
  /** Valeur brute ou identifiant : à afficher en chasse fixe. */
  mono?: boolean;
}

export interface AdvancedSection {
  id: string;
  title: string;
  /** Une phrase d'explication sous le titre. */
  note?: string;
  /** Les libellés sont des noms bruts (clé d'une valeur, caractéristique…) : ni traduits, ni mis en forme. */
  raw?: boolean;
  rows: AdvancedRow[];
}

export interface AdvancedView {
  device: string;
  name: string;
  at: number;
  sections: AdvancedSection[];
}

export interface AdvancedParts {
  device: Device;
  /** Nom de sa pièce, avec l'étage quand la maison en a (« Salle de bains, Rez-de-chaussée »). */
  roomName: string | null;
  readings: Array<{ key: string; value: unknown; time: number; source: string }>;
  /** Ce que l'appareil accepte comme ordres (déjà connu de NeoHome, sans l'interroger). */
  controls?: Record<string, unknown>;
  /** `elsewhere` : autres réseaux Zigbee où la même adresse traîne encore (ancienne fiche d'un appareil réappairé ailleurs). */
  zigbee?: { device: ZigbeeDeviceView; network: ZigbeeNetworkView | null; elsewhere?: string[] } | null;
  zwave?: StoredValue[];
  wifi?: WifiDeviceConfig | null;
  /** L'accessoire HomeKit lu à l'instant sur son pont, ou la raison pour laquelle il n'a pas répondu. */
  homekit?: { accessory?: DumpAccessory; error?: string } | null;
  matter?: MatterNodeView | null;
}

const PROTOCOL: Record<string, string> = { zwave: "Z-Wave", zigbee: "Zigbee", wifi: "Wi-Fi", matter: "Matter" };
const WIFI_TYPE: Record<string, string> = { shelly: "Shelly", esphome: "ESPHome", wiz: "WiZ", tuya: "Tuya (local)", homekit: "HomeKit (local)" };
const POWER: Record<string, string> = { Battery: "Pile", "Mains (single phase)": "Secteur", "Mains (3 phase)": "Secteur (triphasé)", "DC Source": "Courant continu" };
const ZIGBEE_TYPE: Record<string, string> = { EndDevice: "Appareil terminal (ne relaie pas)", Router: "Relais (étend le réseau)", Coordinator: "Coordinateur (la clé)" };

/** Une valeur, telle qu'elle est, lisible : pas d'arrondi ni d'unité inventée. */
export function plain(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "oui" : "non";
  if (typeof v === "number" || typeof v === "string") return String(v);
  const text = JSON.stringify(v);
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}

const row = (label: string, value: unknown, more: Partial<AdvancedRow> = {}): AdvancedRow => ({ label, value: plain(value), ...more });
/** Les lignes sans valeur ne servent à rien : on ne montre que ce qui est connu. */
const known = (rows: Array<AdvancedRow | false | null | undefined>): AdvancedRow[] => rows.filter((r): r is AdvancedRow => Boolean(r) && (r as AdvancedRow).value !== "—");

function every(s: number): string {
  if (s % 3600 === 0) return `au moins toutes les ${s / 3600} h`;
  if (s % 60 === 0) return `au moins toutes les ${s / 60} min`;
  return `au moins toutes les ${s} s`;
}

export function advancedView(p: AdvancedParts, now = Date.now()): AdvancedView {
  const d = p.device;
  const reading = (key: string) => p.readings.find((r) => r.key === key);
  const measured = p.readings.filter((r) => r.key !== "nodeStatus");
  const lastSeen = measured.length ? Math.max(...measured.map((r) => r.time)) : null;
  const sections: AdvancedSection[] = [];

  sections.push({
    id: "identity",
    title: "Identité",
    rows: known([
      row("Identifiant NeoHome", d.id, { mono: true }),
      row("Nom", d.name),
      row("Type", d.kind, { mono: true }),
      row("Pièce", p.roomName ?? d.room),
      row("Protocole", PROTOCOL[d.integration ?? ""] ?? d.integration),
      row("Modèle", d.model),
      row("Identifiant sur le réseau", d.externalId, { mono: true }),
      d.critical ? row("Appareil critique", true) : null,
    ]),
  });

  const battery = reading("battery");
  const lqi = reading("linkquality");
  const rssi = reading("rssi");
  const status = reading("nodeStatus");
  sections.push({
    id: "link",
    title: "Liaison",
    rows: known([
      lastSeen === null ? row("Dernier message", "jamais") : row("Dernier message", new Date(lastSeen).toISOString(), { time: lastSeen }),
      status ? row("État annoncé", status.value, { time: status.time }) : null,
      lqi ? row("Qualité du signal (LQI, 0 à 255)", lqi.value, { time: lqi.time }) : null,
      rssi ? row("Signal reçu (dBm)", rssi.value, { time: rssi.time }) : null,
      battery ? row("Pile (%)", battery.value, { time: battery.time }) : null,
    ]),
  });

  if (p.zigbee) {
    const z = p.zigbee.device;
    const n = p.zigbee.network;
    sections.push({
      id: "zigbee",
      title: "Zigbee",
      rows: known([
        row("Adresse IEEE", z.ieee, { mono: true }),
        row("Réseau", z.network ?? n?.label ?? "principal"),
        row("Rôle", ZIGBEE_TYPE[z.type] ?? z.type),
        row("Alimentation", z.powerSource ? (POWER[z.powerSource] ?? z.powerSource) : null),
        row("Fabricant", z.vendor),
        row("Modèle", z.model),
        row("Description", z.description),
        row("Reconnu par Zigbee2MQTT", z.supported),
        row("Découverte terminée", z.interviewing ? "en cours" : z.interviewCompleted),
        z.reportMaxS ? row("Compte rendu de température", every(z.reportMaxS), { detail: `${z.reportMaxS} s` }) : null,
        z.available === null ? null : row("Joignable (d'après Zigbee2MQTT)", z.available),
        z.lastSeen ? row("Vu par Zigbee2MQTT", new Date(z.lastSeen).toISOString(), { time: z.lastSeen }) : null,
        n ? row("Clé du réseau", n.coordinator?.type, { detail: n.connected && n.bridgeOnline ? "en ligne" : "coupée" }) : null,
        n ? row("Version de Zigbee2MQTT", n.version) : null,
        p.zigbee.elsewhere?.length ? row("Ancienne fiche à supprimer sur le réseau", p.zigbee.elsewhere.join(", ")) : null,
      ]),
    });
  } else if (d.integration === "zigbee") {
    sections.push({ id: "zigbee", title: "Zigbee", note: "Zigbee2MQTT ne connaît pas (ou plus) cet appareil : il a peut-être quitté le réseau.", rows: [] });
  }

  if (d.integration === "zwave") {
    const values = p.zwave ?? [];
    sections.push({ id: "zwave", title: "Z-Wave", rows: known([row("Numéro de nœud", d.nodeId, { mono: true })]) });
    sections.push({
      id: "zwave-values",
      title: "Z-Wave : valeurs brutes du nœud",
      note: values.length ? "Classe de commande · propriété, telles que le nœud les annonce." : "Aucune valeur brute reçue de ce nœud.",
      raw: true,
      rows: values.map((v) => row(`${v.commandClass} · ${v.property}${v.propertyKey ? ` · ${v.propertyKey}` : ""}`, v.value, { time: v.time, mono: true, ...(v.endpoint ? { detail: `sortie ${v.endpoint}` } : {}) })),
    });
  }

  if (p.wifi) {
    const w = p.wifi;
    sections.push({
      id: "wifi",
      title: WIFI_TYPE[w.type] ?? "Wi-Fi",
      rows: known([
        row("Pilote", WIFI_TYPE[w.type] ?? w.type),
        w.type === "homekit" ? null : row("Adresse", w.port ? `${w.host}:${w.port}` : w.host, { mono: true }),
        row("Adresse MAC", w.mac ?? w.wiz?.mac, { mono: true }),
        row("Modèle annoncé", w.model),
        row("Firmware", w.fw),
        w.gen ? row("Génération Shelly", w.gen) : null,
        w.sleepy ? row("Sur pile, endormi entre deux mesures", true) : null,
        w.wiz ? row("Module WiZ", w.wiz.module) : null,
        w.tuya ? row("Identifiant Tuya", w.tuya.devId, { mono: true }) : null,
        w.tuya ? row("Version du protocole Tuya", w.tuya.version) : null,
        w.homekit ? row("Pont HomeKit", w.homekit.bridge, { mono: true }) : null,
        w.homekit ? row("Numéro derrière le pont", w.homekit.aid, { mono: true }) : null,
        row("Ajouté le", new Date(w.addedAt).toISOString(), { time: w.addedAt }),
      ]),
    });
  }

  if (p.homekit) {
    const a = p.homekit.accessory;
    sections.push({
      id: "homekit",
      title: "HomeKit : ce que l'accessoire expose",
      note: a
        ? "Lu à l'instant sur le pont. Droits : pr = lisible, pw = réglable, ev = prévient quand ça change."
        : `Le pont n'a pas répondu${p.homekit.error ? ` : ${p.homekit.error}` : ""}.`,
      raw: true,
      rows: (a?.services ?? []).flatMap((s) =>
        s.characteristics.map((c) =>
          row(`${s.label === "?" ? `service ${s.type}` : s.label} · ${c.label === "?" ? `caractéristique ${c.type}` : c.label}`, "value" in c ? c.value : "(écriture seule)", {
            mono: true,
            detail: [c.perms.join(" "), c.format, c.min !== undefined && c.max !== undefined ? `${c.min} à ${c.max}` : "", c.step !== undefined ? `pas ${c.step}` : ""].filter(Boolean).join(" · "),
          }),
        ),
      ),
    });
  }

  if (p.matter) {
    const m = p.matter;
    sections.push({
      id: "matter",
      title: "Matter",
      rows: known([row("Numéro de nœud", m.nodeId, { mono: true }), row("Fabricant", m.vendor), row("Produit", m.product), row("Joignable", m.available), m.bridge ? row("C'est un pont", true) : null]),
    });
  }

  sections.push({
    id: "values",
    title: "Toutes les valeurs reçues",
    note: measured.length ? "Chaque valeur telle que NeoHome l'a reçue, même celles que tu as décochées." : "Aucune valeur reçue pour l'instant.",
    raw: true,
    rows: [...measured].sort((a, b) => a.key.localeCompare(b.key)).map((r) => row(r.key, r.value, { time: r.time, mono: true, ...(r.source ? { detail: r.source } : {}) })),
  });

  const controls = Object.entries(p.controls ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== false);
  if (controls.length) {
    sections.push({
      id: "controls",
      title: "Ordres acceptés",
      note: "Ce que NeoHome peut demander à cet appareil.",
      raw: true,
      rows: controls.map(([k, v]) => row(k, v === true ? "oui" : v, { mono: true })),
    });
  }

  return { device: d.id, name: d.name, at: now, sections: sections.filter((s) => s.rows.length || s.note) };
}

/** La fiche en texte, pour la coller dans un message au support ou sur le forum. */
export function advancedText(v: AdvancedView, version?: string): string {
  const out: string[] = [`NeoHome${version ? ` ${version}` : ""} — ${v.name} (${v.device})`, new Date(v.at).toISOString()];
  for (const s of v.sections) {
    out.push("", `## ${s.title}`);
    if (s.note && !s.rows.length) out.push(s.note);
    for (const r of s.rows) out.push(`${r.label} : ${r.value}${r.detail ? ` (${r.detail})` : ""}${r.time ? ` [${new Date(r.time).toISOString()}]` : ""}`);
  }
  return out.join("\n");
}
