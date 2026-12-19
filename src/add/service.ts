import type { Catalog } from "../catalog/catalog.js";
import type { Device, DeviceKind } from "../devices.js";
import type { MatterBridge } from "../matter/bridge.js";
import type { WifiManager } from "../wifi/manager.js";
import type { ZigbeeNetworks } from "../zigbee/networks.js";
import type { ZwaveNetwork } from "../zwave/zjs/network.js";

/**
 * « Ajouter un appareil » sans demander le protocole : une seule recherche met à l'écoute
 * tout ce que la maison sait écouter (Z-Wave, Zigbee, Wi-Fi) et rend une seule liste
 * d'appareils trouvés, avec le type deviné et un nom proposé.
 */

export type AddProtocol = "zwave" | "zigbee" | "wifi" | "matter";

export const KIND_LABELS: Record<DeviceKind, string> = {
  trv: "Tête de radiateur",
  thermostat: "Thermostat",
  "boiler-plug": "Prise de la chaudière",
  plug: "Prise",
  switch: "Interrupteur",
  light: "Éclairage",
  cover: "Volet roulant",
  sensor: "Capteur",
  contact: "Détecteur d'ouverture",
  motion: "Détecteur de mouvement",
  leak: "Détecteur de fuite d'eau",
  smoke: "Détecteur de fumée",
  repeater: "Répéteur",
  controller: "Contrôleur",
  camera: "Caméra",
  meter: "Compteur électrique",
  "ev-charger": "Borne de recharge",
  "home-battery": "Batterie solaire",
  boiler: "Chaudière",
  gate: "Porte de garage",
  button: "Bouton sans fil",
  other: "Appareil",
};

export interface FoundDevice {
  /** « zwave:23 », « zigbee:0x00124b… », « wifi:shellyplug-ab12 », « matter:4 ». */
  ref: string;
  protocol: AddProtocol;
  /** Marque et modèle, ou à défaut ce que l'appareil annonce. */
  title: string;
  kind: DeviceKind;
  kindLabel: string;
  suggestedName: string;
  /** L'appareil a fini de se présenter : on peut le ranger dans une pièce. */
  ready: boolean;
  /** Arrivé pendant cette recherche (sinon : déjà connu, jamais rangé). */
  fresh: boolean;
  catalog: { id: string; level: "verified" | "compatible" } | null;
  note: string | null;
}

export interface RadioState {
  /** La maison sait écouter ce type d'appareil. */
  available: boolean;
  listening: boolean;
  error: string | null;
}

export interface AddState {
  active: boolean;
  startedAt: number | null;
  endsAt: number | null;
  radios: Record<AddProtocol, RadioState>;
  /** Un appareil Z-Wave attend son code (5 premiers chiffres de l'étiquette). */
  needsPin: boolean;
  found: FoundDevice[];
  /**
   * À dire tout de suite après un code Matter : un appareil de ce modèle est déjà relié, ou celui-ci est
   * connu mais ne répond plus. null la plupart du temps.
   */
  notice: string | null;
}

export class AddError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface AddDeps {
  zwave?: ZwaveNetwork;
  zigbee?: ZigbeeNetworks;
  matter?: MatterBridge;
  wifi?: WifiManager;
  catalog: Catalog;
  devices: () => Device[];
  now?: () => number;
  /** Durée d'une recherche (4 min : celle de l'écoute Z-Wave et Zigbee). */
  durationMs?: number;
}

interface ZwaveSessionView {
  phase: string;
  endsAt: number | null;
  added: number[];
  hasPin: boolean;
  waitingPin?: boolean;
}

export class AddService {
  private session: { startedAt: number; endsAt: number; protocols: AddProtocol[] } | null = null;
  /** Ce que le dernier code Matter a appris (vaut pour la recherche en cours). */
  private notice: string | null = null;
  private errors: Partial<Record<AddProtocol, string>> = {};
  private readonly now: () => number;

  constructor(private readonly deps: AddDeps) {
    this.now = deps.now ?? Date.now;
  }

  /* ---------------- Recherche ---------------- */

  /** `zigbeeNetwork` : n'ouvrir l'appairage que sur ce réseau Zigbee (« principal », « garage »…). */
  async start(only?: AddProtocol, zigbeeNetwork?: string): Promise<AddState> {
    const { zwave, zigbee, wifi } = this.deps;
    const wanted: AddProtocol[] = only ? [only] : ["zwave", "zigbee", "wifi"];
    this.errors = {};
    const started: AddProtocol[] = [];

    if (wanted.includes("zwave") && zwave) {
      const phase = this.zwaveSession()?.phase;
      if (!zwave.client.connected) this.errors.zwave = "La clé Z-Wave ne répond pas.";
      else if (phase === "exclusion") this.errors.zwave = "Un retrait d'appareil est en cours : attends qu'il se termine.";
      else {
        try {
          if (phase !== "inclusion") await zwave.startInclusion(null);
          started.push("zwave");
        } catch (err) {
          this.errors.zwave = (err as Error).message;
        }
      }
    }
    if (wanted.includes("zigbee") && zigbee) {
      const s = zigbee.state();
      if (!s.connected || !s.bridgeOnline) this.errors.zigbee = "La clé Zigbee ne répond pas.";
      else {
        try {
          zigbee.permitJoin(240, zigbeeNetwork);
          started.push("zigbee");
        } catch (err) {
          this.errors.zigbee = (err as Error).message;
        }
      }
    }
    if (wanted.includes("wifi") && wifi) {
      // La recherche Wi-Fi dure quelques secondes : on ne la fait pas attendre.
      void wifi.scan().catch((err: Error) => {
        this.errors.wifi = err.message;
      });
      started.push("wifi");
    }
    if (!started.length) {
      const reason = Object.values(this.errors)[0];
      throw new AddError(reason ?? "Aucune clé radio n'est branchée sur NeoHome : rien à écouter.", 409);
    }
    const t = this.now();
    this.session = { startedAt: t, endsAt: t + (this.deps.durationMs ?? 4 * 60_000), protocols: started };
    return this.state();
  }

  async stop(): Promise<AddState> {
    const { zwave, zigbee } = this.deps;
    if (zwave && this.zwaveSession()?.phase === "inclusion") await zwave.stop("Arrêtée").catch(() => {});
    if (zigbee?.state().permitJoin.active) {
      try {
        zigbee.stopJoin();
      } catch {
        /* la clé ne répond plus : rien à arrêter */
      }
    }
    this.session = null;
    return this.state();
  }

  /** Appairage Matter : l'appareil ne s'écoute pas, il se désigne par son code (QR ou 11 chiffres). */
  matterCode(code: string): AddState {
    if (!this.deps.matter) throw new AddError("Matter n'est pas branché sur cette maison", 409);
    this.notice = this.deps.matter.commission(code);
    const t = this.now();
    const endsAt = t + (this.deps.durationMs ?? 4 * 60_000);
    if (!this.session) this.session = { startedAt: t, endsAt, protocols: ["matter"] };
    else if (!this.session.protocols.includes("matter")) this.session = { ...this.session, endsAt: Math.max(this.session.endsAt, endsAt), protocols: [...this.session.protocols, "matter"] };
    return this.state();
  }

  /** Code demandé par un appareil Z-Wave sécurisé (5 premiers chiffres de son étiquette). */
  pin(pin: string): AddState {
    if (!this.deps.zwave) throw new AddError("Pas de clé Z-Wave", 409);
    this.deps.zwave.setPin(pin);
    return this.state();
  }

  /* ---------------- État ---------------- */

  private zwaveSession(): ZwaveSessionView | null {
    return (this.deps.zwave?.state().session as ZwaveSessionView | undefined) ?? null;
  }

  state(): AddState {
    const { zwave, zigbee, wifi, matter } = this.deps;
    const t = this.now();
    if (this.session && t >= this.session.endsAt) this.session = null;
    if (!this.session) this.notice = null;
    const zs = this.zwaveSession();
    const zg = zigbee?.state();
    const wf = wifi?.state();
    const mine = (p: AddProtocol) => Boolean(this.session?.protocols.includes(p));
    const radios: AddState["radios"] = {
      zwave: { available: Boolean(zwave), listening: mine("zwave") && zs?.phase === "inclusion", error: this.errors.zwave ?? null },
      zigbee: { available: Boolean(zigbee), listening: mine("zigbee") && Boolean(zg?.permitJoin.active), error: this.errors.zigbee ?? null },
      wifi: { available: Boolean(wifi), listening: mine("wifi") && Boolean(wf?.scanning), error: this.errors.wifi ?? null },
      matter: { available: Boolean(matter?.connected), listening: Boolean(matter?.state().commissioning.active), error: this.errors.matter ?? null },
    };
    return {
      active: this.session !== null,
      startedAt: this.session?.startedAt ?? null,
      endsAt: this.session?.endsAt ?? null,
      radios,
      needsPin: Boolean(zs && zs.phase === "inclusion" && zs.waitingPin && !zs.hasPin),
      found: this.found(),
      notice: this.notice,
    };
  }

  found(): FoundDevice[] {
    const list = [...this.zwaveFound(), ...this.zigbeeFound(), ...this.matterFound(), ...this.wifiFound()];
    return list.sort((a, b) => Number(b.fresh) - Number(a.fresh) || a.title.localeCompare(b.title, "fr"));
  }

  private zwaveFound(): FoundDevice[] {
    const net = this.deps.zwave;
    if (!net) return [];
    const st = net.state();
    const owned = new Set(this.deps.devices().map((d) => d.nodeId).filter((n): n is number => n !== null));
    const added = new Set((st.session as ZwaveSessionView).added);
    const out: FoundDevice[] = [];
    for (const n of st.nodes.nodes) {
      if (n.controller || owned.has(n.id)) continue;
      const fresh = added.has(n.id);
      // Un vieux nœud muet jamais rangé n'a rien à faire dans « appareils trouvés ».
      if (!fresh && n.failed) continue;
      const raw = net.client.nodes.get(n.id);
      const card = raw?.manufacturerId !== undefined && raw.productType !== undefined && raw.productId !== undefined ? this.deps.catalog.findZwave(raw.manufacturerId, raw.productType, raw.productId) : null;
      const kind = n.kind as DeviceKind;
      out.push({
        ref: `zwave:${n.id}`,
        protocol: "zwave",
        title: [n.manufacturer, n.product].filter(Boolean).join(" ") || (card ? `${card.brand} ${card.model}` : "Appareil Z-Wave"),
        kind,
        kindLabel: KIND_LABELS[kind] ?? KIND_LABELS.other,
        suggestedName: n.suggestedName || KIND_LABELS[kind] || "Appareil",
        ready: n.ready,
        fresh,
        catalog: card ? { id: card.id, level: card.level } : null,
        note: n.ready ? null : "Il se présente à NeoHome : encore quelques secondes (jusqu'à une minute pour un appareil à pile).",
      });
    }
    return out;
  }

  private zigbeeFound(): FoundDevice[] {
    const bridge = this.deps.zigbee;
    if (!bridge) return [];
    return bridge
      .state()
      .devices.filter((d) => !d.owner)
      .map((d): FoundDevice => {
        const card = d.vendor && d.model ? this.deps.catalog.findZigbee(d.vendor, d.model) : null;
        const ready = d.interviewCompleted && !d.interviewing;
        return {
          ref: `zigbee:${d.ieee}`,
          protocol: "zigbee",
          title: [d.vendor, d.model].filter(Boolean).join(" ") || d.description || "Appareil Zigbee",
          kind: d.kind,
          kindLabel: KIND_LABELS[d.kind] ?? KIND_LABELS.other,
          suggestedName: KIND_LABELS[d.kind] ?? "Appareil",
          ready,
          fresh: d.isNew,
          catalog: card ? { id: card.id, level: card.level } : null,
          note: !ready ? "Il se présente à NeoHome : encore quelques secondes." : d.supported ? null : "Modèle pas encore reconnu : il sera ajouté avec ce qu'il annonce.",
        };
      });
  }

  private matterFound(): FoundDevice[] {
    const matter = this.deps.matter;
    if (!matter) return [];
    return matter
      .state()
      .nodes.filter((n) => !n.owner && !n.bridge)
      .map((n): FoundDevice => ({
        ref: `matter:${n.nodeId}`,
        protocol: "matter",
        title: n.title,
        kind: n.kind,
        kindLabel: KIND_LABELS[n.kind] ?? KIND_LABELS.other,
        suggestedName: KIND_LABELS[n.kind] ?? "Appareil",
        ready: true,
        fresh: n.isNew,
        catalog: null,
        note: n.available ? null : "Il ne répond pas pour l'instant.",
      }));
  }

  private wifiFound(): FoundDevice[] {
    const wifi = this.deps.wifi;
    if (!wifi) return [];
    const st = wifi.state();
    const since = this.session?.startedAt ?? Number.POSITIVE_INFINITY;
    // Tuya : le nom du produit suffit (« LSC Power Plug… »), la marque Tuya ne dit rien à l'utilisateur.
    const brand = { shelly: "Shelly", esphome: "ESPHome", wiz: "WiZ", tuya: "", homekit: "" } as const;
    const out: FoundDevice[] = [];
    for (const d of st.discovered) {
      if (d.known) continue;
      const kind: DeviceKind = d.type === "wiz" ? "light" : "other";
      out.push({
        ref: `wifi:${d.id}`,
        protocol: "wifi",
        title: [brand[d.type], d.model].filter(Boolean).join(" ") || d.name,
        kind,
        kindLabel: d.type === "wiz" ? "Ampoule" : `Appareil ${brand[d.type]}`,
        suggestedName: d.name,
        ready: true,
        fresh: d.seenAt >= since,
        catalog: null,
        note: null,
      });
    }
    for (const d of st.devices) {
      if (d.owner) continue;
      out.push({
        ref: `wifi:${d.id}`,
        protocol: "wifi",
        title: [brand[d.type], d.model].filter(Boolean).join(" ") || d.name,
        kind: d.kind,
        kindLabel: KIND_LABELS[d.kind] ?? KIND_LABELS.other,
        suggestedName: d.name,
        ready: true,
        fresh: false,
        catalog: null,
        note: d.online === false ? "Il ne répond pas pour l'instant." : null,
      });
    }
    return out;
  }
}
