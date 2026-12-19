import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITY_LABELS, CATALOG_TYPES, TYPE_LABELS, brandKey, fold, normalizeBrand, zigbeeId, zwaveId, type CatalogProtocol, type CatalogType } from "./classify.js";

/** Une fiche telle qu'elle est écrite dans catalog/catalog.json (clés courtes : le fichier compte des milliers de fiches). */
export interface CatalogRecord {
  id: string;
  p: CatalogProtocol;
  /** Marque normalisée. */
  b: string;
  /** Référence commerciale. */
  m: string;
  /** Libellé court (en anglais dans les bases d'origine). */
  d: string;
  t: CatalogType;
  /** Capacités (codes de CAPABILITY_LABELS). */
  c?: string[];
  /** Z-Wave : toutes les paires « type:produit » couvertes par la fiche. */
  z?: string[];
  /** Z-Wave : notice d'inclusion du fabricant (en anglais). */
  inc?: string;
}

export interface CatalogFile {
  generatedAt: string;
  sources: { zwave: string | null; zigbee: string | null };
  items: CatalogRecord[];
}

/** Appareil réellement appairé et utilisé avec NeoHome (catalog/verified.json, jamais écrasé par un réimport). */
export interface VerifiedEntry {
  id: string;
  since: string;
  notes?: string;
  /** Procédure d'appairage en clair, écrite par nous. */
  pairing?: string;
}

export interface CatalogCard {
  id: string;
  protocol: CatalogProtocol;
  brand: string;
  model: string;
  description: string;
  type: CatalogType;
  typeLabel: string;
  level: "verified" | "compatible";
}

export interface CatalogDetail extends CatalogCard {
  capabilities: string[];
  pairing: { steps: string[]; ours: string | null; manufacturer: string | null };
  notes: string | null;
  verifiedSince: string | null;
}

export interface CatalogQuery {
  q?: string;
  brand?: string;
  type?: string;
  protocol?: string;
  verified?: boolean;
  offset?: number;
  limit?: number;
}

/** Procédure générale, quand on n'a rien de plus précis pour ce modèle. */
export const GENERIC_PAIRING: Record<CatalogProtocol, string[]> = {
  zwave: [
    "Appuie sur « Ajouter cet appareil » : NeoHome se met à l'écoute.",
    "Sur l'appareil, appuie 3 fois rapidement sur son bouton (pour la plupart des modèles).",
    "S'il a déjà servi ailleurs, il faut d'abord le sortir de son ancienne installation (Réseau → Retirer un appareil).",
  ],
  zigbee: [
    "Appuie sur « Ajouter cet appareil » : NeoHome se met à l'écoute.",
    "Sur l'appareil, garde le bouton appuyé environ 5 secondes, jusqu'à ce que son voyant clignote.",
    "Pour une ampoule : allume-la et éteins-la plusieurs fois de suite jusqu'à ce qu'elle clignote.",
  ],
};

interface Indexed {
  r: CatalogRecord;
  hay: string;
  brandKey: string;
  verified: VerifiedEntry | undefined;
}

export class Catalog {
  readonly generatedAt: string;
  readonly sources: CatalogFile["sources"];
  private readonly items: Indexed[];
  private readonly byId = new Map<string, Indexed>();
  private readonly byZwave = new Map<string, Indexed>();

  constructor(file: CatalogFile, verified: VerifiedEntry[] = []) {
    this.generatedAt = file.generatedAt;
    this.sources = file.sources;
    const v = new Map(verified.map((e) => [e.id, e]));
    this.items = file.items.map((r) => ({ r, hay: fold(`${r.b} ${r.m} ${r.d} ${TYPE_LABELS[r.t]}`), brandKey: brandKey(r.b), verified: v.get(r.id) }));
    // Vérifiés d'abord, puis marque et référence.
    this.items.sort((a, b) => Number(Boolean(b.verified)) - Number(Boolean(a.verified)) || a.r.b.localeCompare(b.r.b, "fr") || a.r.m.localeCompare(b.r.m, "fr"));
    for (const it of this.items) {
      this.byId.set(it.r.id, it);
      if (it.r.p === "zwave") {
        const manufacturer = it.r.id.split(":")[1]!;
        for (const pair of it.r.z ?? []) this.byZwave.set(`${manufacturer}:${pair}`, it);
      }
    }
  }

  get size() {
    return this.items.length;
  }

  private card(it: Indexed): CatalogCard {
    const r = it.r;
    return { id: r.id, protocol: r.p, brand: r.b, model: r.m, description: r.d, type: r.t, typeLabel: TYPE_LABELS[r.t], level: it.verified ? "verified" : "compatible" };
  }

  search(query: CatalogQuery = {}): { total: number; items: CatalogCard[] } {
    const words = fold(query.q ?? "").split(" ").filter(Boolean);
    const brand = query.brand ? brandKey(query.brand) : null;
    const matches = this.items.filter((it) => {
      if (query.protocol && it.r.p !== query.protocol) return false;
      if (query.type && it.r.t !== query.type) return false;
      if (brand && it.brandKey !== brand) return false;
      if (query.verified && !it.verified) return false;
      return words.every((w) => it.hay.includes(w));
    });
    // La référence exacte ou son début passe devant (« snzb » → SNZB-02D avant une description qui le cite).
    if (words.length) {
      const first = words.join(" ");
      const rank = (it: Indexed) => {
        const model = fold(it.r.m);
        if (model === first) return 0;
        if (model.startsWith(first)) return 1;
        if (fold(it.r.b) === first) return 2;
        return 3;
      };
      const order = new Map(matches.map((it, i) => [it, i]));
      matches.sort((a, b) => Number(Boolean(b.verified)) - Number(Boolean(a.verified)) || rank(a) - rank(b) || order.get(a)! - order.get(b)!);
    }
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.min(Math.max(1, query.limit ?? 30), 100);
    return { total: matches.length, items: matches.slice(offset, offset + limit).map((it) => this.card(it)) };
  }

  /** Marques et types présents, pour les filtres. */
  facets() {
    const brands = new Map<string, { key: string; name: string; count: number }>();
    const types = new Map<CatalogType, number>();
    const protocols: Record<CatalogProtocol, number> = { zwave: 0, zigbee: 0 };
    let verified = 0;
    for (const it of this.items) {
      const b = brands.get(it.brandKey) ?? { key: it.brandKey, name: it.r.b, count: 0 };
      b.count++;
      brands.set(it.brandKey, b);
      types.set(it.r.t, (types.get(it.r.t) ?? 0) + 1);
      protocols[it.r.p]++;
      if (it.verified) verified++;
    }
    return {
      total: this.items.length,
      verified,
      protocols,
      brands: [...brands.values()].sort((a, b) => a.name.localeCompare(b.name, "fr")),
      types: CATALOG_TYPES.filter((t) => types.has(t)).map((t) => ({ type: t, label: TYPE_LABELS[t], count: types.get(t)! })),
    };
  }

  get(id: string): CatalogDetail | null {
    const it = this.byId.get(id);
    if (!it) return null;
    return {
      ...this.card(it),
      capabilities: (it.r.c ?? []).map((c) => CAPABILITY_LABELS[c]).filter((l): l is string => Boolean(l)),
      pairing: { steps: GENERIC_PAIRING[it.r.p], ours: it.verified?.pairing ?? null, manufacturer: it.r.inc ?? null },
      notes: it.verified?.notes ?? null,
      verifiedSince: it.verified?.since ?? null,
    };
  }

  /** Fiche d'un appareil Z-Wave à partir de ce qu'il annonce à l'appairage. */
  findZwave(manufacturerId: number, productType: number, productId: number): CatalogCard | null {
    const id = zwaveId(manufacturerId, productType, productId);
    const [, manufacturer, type, product] = id.split(":");
    const it = this.byId.get(id) ?? this.byZwave.get(`${manufacturer}:${type}:${product}`);
    return it ? this.card(it) : null;
  }

  /** Fiche d'un appareil Zigbee à partir de la marque et de la référence données par Zigbee2MQTT. */
  findZigbee(vendor: string, model: string): CatalogCard | null {
    const it = this.byId.get(zigbeeId(normalizeBrand(vendor), model));
    return it ? this.card(it) : null;
  }
}

/** Dossier catalog/ livré avec NeoHome (à la racine du dépôt, copié dans l'image). */
export const CATALOG_DIR = fileURLToPath(new URL("../../catalog/", import.meta.url));

/** Lit le catalogue livré avec NeoHome. Absent ou illisible : catalogue vide, l'ajout marche quand même. */
export function loadCatalog(configDir: string = CATALOG_DIR, log?: (msg: string) => void): Catalog {
  const empty: CatalogFile = { generatedAt: "", sources: { zwave: null, zigbee: null }, items: [] };
  const read = <T>(name: string, fallback: T): T => {
    const file = join(configDir, name);
    if (!existsSync(file)) return fallback;
    try {
      return JSON.parse(readFileSync(file, "utf8")) as T;
    } catch (err) {
      log?.(`Catalogue : ${name} illisible (${(err as Error).message})`);
      return fallback;
    }
  };
  return new Catalog(read<CatalogFile>("catalog.json", empty), read<VerifiedEntry[]>("verified.json", []));
}
