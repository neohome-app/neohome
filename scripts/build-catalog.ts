/**
 * Fabrique catalog/catalog.json à partir des bases que les briques protocole embarquent :
 *   - @zwave-js/config (une fiche JSON par appareil Z-Wave),
 *   - zigbee-herdsman-converters (les définitions de Zigbee2MQTT).
 *
 * Les deux paquets ne sont pas des dépendances de NeoHome : on les installe à part.
 *
 *   mkdir /tmp/catalog-src && cd /tmp/catalog-src && npm init -y
 *   npm install --ignore-scripts @zwave-js/config zigbee-herdsman-converters
 *   cd <dépôt> && npx tsx scripts/build-catalog.ts /tmp/catalog-src
 *
 * catalog/verified.json (appareils vérifiés) n'est jamais touché par ce script.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { CatalogFile, CatalogRecord } from "../src/catalog/catalog.js";
import { capabilitiesFromExposes, normalizeBrand, typeFromExposes, typeFromText, zigbeeId, zwaveId } from "../src/catalog/classify.js";

const src = resolve(process.argv[2] ?? "/tmp/catalog-src");
const out = resolve(process.argv[3] ?? "catalog/catalog.json");
const require = createRequire(join(src, "package.json"));
const clean = (s: unknown, max = 140) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** Descriptions réécrites à la main (nom commercial d'une autre plateforme domotique). */
const DESCRIPTIONS: Record<string, string> = { "zwave:0466:0001:0001": "Connect ZWA-2 USB Z-Wave stick" };

/* ---------------- Z-Wave ---------------- */

function zwave(): { version: string; items: CatalogRecord[] } {
  const JSON5 = require("json5") as { parse(text: string): unknown };
  const root = join(src, "node_modules/@zwave-js/config");
  const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;
  const dir = join(root, "config/devices");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        if (f !== "templates") walk(p);
      } else if (f.endsWith(".json")) files.push(p);
    }
  };
  walk(dir);
  const byId = new Map<string, CatalogRecord>();
  let skipped = 0;
  for (const file of files.sort()) {
    let j: { manufacturer?: unknown; manufacturerId?: string; label?: unknown; description?: unknown; devices?: Array<{ productType: string; productId: string }>; metadata?: { inclusion?: unknown } };
    try {
      j = JSON5.parse(readFileSync(file, "utf8")) as typeof j;
    } catch {
      skipped++;
      continue;
    }
    // Certaines fiches décrivent la marque ou la description selon le firmware : on prend la première valeur simple.
    const text = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? text((v.find((x) => typeof x === "string") ?? v[0]) as unknown) : v && typeof v === "object" && "value" in v ? text((v as { value: unknown }).value) : "");
    const first = j.devices?.[0];
    if (!j.manufacturerId || !first || !text(j.label)) {
      skipped++;
      continue;
    }
    const id = zwaveId(j.manufacturerId, first.productType, first.productId);
    const pairs = [...new Set((j.devices ?? []).map((d) => zwaveId(j.manufacturerId!, d.productType, d.productId).split(":").slice(2).join(":")))];
    const description = DESCRIPTIONS[id] ?? clean(text(j.description));
    const record: CatalogRecord = {
      id,
      p: "zwave",
      b: normalizeBrand(text(j.manufacturer) || "Inconnu"),
      m: clean(text(j.label), 60),
      d: description,
      t: typeFromText(`${description} ${text(j.label)}`),
      z: pairs,
    };
    const inclusion = clean(text(j.metadata?.inclusion), 600);
    if (inclusion) record.inc = inclusion;
    // Même produit décrit pour plusieurs plages de firmware : une seule fiche, on réunit les identifiants.
    const known = byId.get(id);
    if (known) {
      known.z = [...new Set([...(known.z ?? []), ...pairs])];
      if (!known.inc && record.inc) known.inc = record.inc;
    } else byId.set(id, record);
  }
  console.log(`Z-Wave JS ${version} : ${byId.size} fiches (${files.length} fichiers, ${skipped} ignorés)`);
  return { version, items: [...byId.values()] };
}

/* ---------------- Zigbee ---------------- */

interface Expose {
  type: string;
  name?: string;
  property?: string;
  features?: Expose[];
}
interface Definition {
  vendor: string;
  model: string;
  description: string;
  exposes: Expose[] | ((device: unknown, options: unknown) => Expose[]);
  whiteLabel?: Array<{ vendor: string; model: string; description?: string }>;
}

function zigbee(): { version: string; items: CatalogRecord[] } {
  const root = join(src, "node_modules/zigbee-herdsman-converters");
  const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;
  const zhc = require("zigbee-herdsman-converters") as { prepareDefinition(d: unknown): Definition };
  const dir = join(root, "dist/devices");
  const byId = new Map<string, CatalogRecord>();
  let failed = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".js") && x !== "index.js").sort()) {
    const mod = require(join(dir, f)) as { definitions?: unknown[]; default?: unknown[] };
    for (const raw of mod.definitions ?? mod.default ?? []) {
      let def: Definition;
      let exposes: Expose[];
      try {
        def = zhc.prepareDefinition(raw);
        exposes = typeof def.exposes === "function" ? def.exposes({ isDummyDevice: true }, {}) : def.exposes;
        if (!Array.isArray(exposes)) throw new Error("pas de capacités");
      } catch {
        failed++;
        continue;
      }
      const top = exposes.map((e) => e.type);
      const props = new Set(exposes.flatMap((e) => [e, ...(e.features ?? [])]).map((e) => e.property ?? e.name ?? "").filter(Boolean));
      const capabilities = capabilitiesFromExposes(top, props);
      const add = (vendor: string, model: string, description: string) => {
        const brand = normalizeBrand(vendor);
        const id = zigbeeId(brand, model);
        if (byId.has(id)) return;
        const d = clean(description);
        const record: CatalogRecord = { id, p: "zigbee", b: brand, m: clean(model, 60), d, t: typeFromExposes(top, props, d) };
        if (capabilities.length) record.c = capabilities;
        byId.set(id, record);
      };
      add(def.vendor, def.model, def.description);
      // Le même appareil vendu sous une autre marque.
      for (const w of def.whiteLabel ?? []) if (w.vendor && w.model) add(w.vendor, w.model, w.description ?? def.description);
    }
  }
  console.log(`Zigbee (zigbee-herdsman-converters ${version}) : ${byId.size} fiches (${failed} illisibles)`);
  return { version, items: [...byId.values()] };
}

const z = zwave();
const g = zigbee();
const file: CatalogFile = {
  generatedAt: new Date().toISOString().slice(0, 10),
  sources: { zwave: z.version, zigbee: g.version },
  items: [...z.items, ...g.items].sort((a, b) => a.id.localeCompare(b.id)),
};
writeFileSync(out, JSON.stringify(file).replace(/\},\{"id"/g, '},\n{"id"') + "\n");
console.log(`${file.items.length} fiches écrites dans ${out}`);
