import { EventEmitter } from "node:events";

/**
 * Administration du réseau Z-Wave via l'API MQTT de Z-Wave JS UI :
 * inclusion / exclusion (avec S2), ping, ré-interview, retrait d'un nœud mort.
 *
 * NeoHome reste en écoute seule pour tout le reste : ce module a sa propre
 * connexion et ne publie QUE sur `<prefix>/_CLIENTS/<gateway>/api/<fn>/set`,
 * pour les fonctions de la liste blanche ci-dessous.
 */
export const ADMIN_APIS = [
  "startInclusion",
  "stopInclusion",
  "startExclusion",
  "stopExclusion",
  "grantSecurityClasses",
  "validateDSK",
  "abortInclusion",
  "getNodes",
  "pingNode",
  "refreshInfo",
  "removeFailedNode",
  "refreshCCValues",
  "writeValue",
] as const;
export type AdminApi = (typeof ADMIN_APIS)[number];

/** Ordres qui ne modifient rien : pas journalisés. */
const QUIET: ReadonlySet<AdminApi> = new Set(["getNodes", "grantSecurityClasses", "validateDSK", "refreshCCValues"]);

export interface AdminTransport {
  readonly connected: boolean;
  publish(topic: string, payload: string): void;
  onMessage(handler: (topic: string, payload: Buffer) => void): void;
}

export interface ApiResult {
  success: boolean;
  message: string;
  result?: unknown;
}

export class AdminError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "AdminError";
  }
}

export interface NodeSummary {
  id: number;
  name: string | null;
  location: string | null;
  manufacturer: string | null;
  product: string | null;
  status: string | null;
  interviewStage: string | null;
  ready: boolean;
  security: string | null;
  battery: boolean;
  failed: boolean;
  controller: boolean;
  lastActive: number | null;
}

export type Phase = "idle" | "inclusion" | "exclusion";

/** Ce que l'interface attend d'un administrateur de réseau Z-Wave (MQTT de transition ou WebSocket direct). */
export interface NetworkAdmin {
  readonly enabled: boolean;
  readonly connected: boolean;
  state(): unknown;
  nodes(maxAgeMs?: number): Promise<NodeSummary[]>;
  startInclusion(pin?: string | null): Promise<void>;
  startExclusion(): Promise<void>;
  stop(reason?: string): Promise<void>;
  setPin(pin: string): void;
  ping(node: number): Promise<boolean>;
  reinterview(node: number): Promise<void>;
  /** Redemande à l'appareil les valeurs d'une classe (ex. 128 = batterie). Lecture seule. */
  refreshCC?(node: number, commandClass: number): Promise<void>;
  removeFailed(node: number): Promise<void>;
  close(): void;
}

export interface SessionEvent {
  t: number;
  level: "info" | "ok" | "warn" | "error";
  msg: string;
}

export interface Session {
  phase: Phase;
  startedAt: number | null;
  endsAt: number | null;
  /** 5 premiers chiffres du DSK (étiquette de l'appareil), pour l'inclusion S2 Authentifiée. */
  pin: string | null;
  granted: boolean;
  dskValidated: boolean;
  added: number[];
  removed: number[];
  events: SessionEvent[];
}

export interface AdminOptions {
  prefix: string;
  /** Nom du client passerelle, ex. « ZWAVE_GATEWAY-zwave-js-ui ». */
  gateway: string;
  enabled: boolean;
  timeoutMs?: number;
  /** Ordres longs (ping d'une vanne qui dort, retrait d'un nœud, liste complète). */
  slowTimeoutMs?: number;
  inclusionMs?: number;
  exclusionMs?: number;
  /** Cadence des relances (accord S2, code PIN) et du suivi des nœuds. */
  pollMs?: number;
  /** Après l'ajout d'un nœud : temps laissé pour la négociation S2 (code PIN). */
  inclusionGraceMs?: number;
  log?: (entry: { action: string; value: unknown; status: "ok" | "error" | "refused"; error?: string; node?: number }) => void;
  now?: () => number;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

export function summarizeNode(n: Record<string, unknown>): NodeSummary {
  return {
    id: Number(n.id),
    name: str(n.name),
    location: str(n.loc),
    manufacturer: str(n.manufacturer),
    product: str(n.productLabel) ?? str(n.productDescription),
    status: str(n.status),
    interviewStage: str(n.interviewStage),
    ready: n.ready === true,
    security: str(n.security) ?? (n.isSecure === true ? "sécurisé" : n.isSecure === false ? "non sécurisé" : null),
    battery: n.isListening === false,
    failed: n.failed === true,
    controller: n.isControllerNode === true,
    lastActive: typeof n.lastActive === "number" ? n.lastActive : null,
  };
}

export class ZwaveAdmin extends EventEmitter implements NetworkAdmin {
  private readonly base: string;
  private queue: Promise<unknown> = Promise.resolve();
  private pending: { fn: AdminApi; resolve: (r: ApiResult) => void } | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Dernier lancement (ou relance) de la recherche côté contrôleur. */
  private lastStartAt: number | null = null;
  private baseline = new Set<number>();
  private nodesCache: { at: number; nodes: NodeSummary[] } | null = null;
  readonly session: Session = { phase: "idle", startedAt: null, endsAt: null, pin: null, granted: false, dskValidated: false, added: [], removed: [], events: [] };

  constructor(
    private readonly transport: AdminTransport,
    private readonly opts: AdminOptions,
  ) {
    super();
    this.base = `${opts.prefix.replace(/\/+$/, "")}/_CLIENTS/${opts.gateway}`;
    transport.onMessage((topic, payload) => this.onMessage(topic, payload));
  }

  /** Topics à écouter : réponses de l'API et événements du contrôleur. */
  static topics(prefix: string, gateway: string): string[] {
    const p = prefix.replace(/\/+$/, "");
    return [`${p}/_CLIENTS/${gateway}/api/+`, `${p}/_EVENTS/${gateway}/controller/+`];
  }

  get enabled() {
    return this.opts.enabled;
  }
  get connected() {
    return this.transport.connected;
  }
  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  private event(level: SessionEvent["level"], msg: string) {
    this.session.events.push({ t: this.now(), level, msg });
    if (this.session.events.length > 60) this.session.events.splice(0, this.session.events.length - 60);
    this.emit("change", this.state());
  }

  private onMessage(topic: string, payload: Buffer) {
    if (topic.startsWith(`${this.base}/api/`)) {
      const fn = topic.slice(this.base.length + 5);
      if (!this.pending || this.pending.fn !== fn) return;
      let r: ApiResult;
      try {
        const j = JSON.parse(payload.toString("utf8")) as Partial<ApiResult>;
        r = { success: j.success === true, message: String(j.message ?? ""), result: j.result };
      } catch {
        r = { success: false, message: "Réponse illisible" };
      }
      const p = this.pending;
      this.pending = null;
      p.resolve(r);
      return;
    }
    // Événements du contrôleur (si « Send Z-Wave events » est actif dans Z-Wave JS UI).
    const m = /\/_EVENTS\/[^/]+\/controller\/(.+)$/.exec(topic);
    if (!m) return;
    const name = m[1]!;
    let data: unknown[] = [];
    try {
      const j = JSON.parse(payload.toString("utf8")) as { data?: unknown[] };
      data = Array.isArray(j.data) ? j.data : [];
    } catch {
      /* événement sans données */
    }
    const node = data[0] && typeof data[0] === "object" ? Number((data[0] as { id?: unknown }).id) : NaN;
    if (name === "node added" && Number.isInteger(node)) this.markAdded(node);
    else if (name === "node removed" && Number.isInteger(node)) this.markRemoved(node);
    else if (/inclusion|exclusion/.test(name)) {
      this.event("info", `Contrôleur : ${name}`);
      this.relaunchIfTimedOut(name);
    }
  }

  /**
   * Le contrôleur coupe une recherche au bout d'environ 1 minute, alors que la fenêtre annoncée
   * dans NeoHome dure plusieurs minutes : tant qu'elle n'est pas écoulée et que rien n'est arrivé,
   * on relance. Un arrêt plus rapide veut dire qu'un appareil a répondu : on ne relance pas.
   */
  private relaunchIfTimedOut(name: string) {
    const phase = this.session.phase;
    const stopped = /stopped|stop/.test(name);
    if (!stopped || (phase !== "inclusion" && phase !== "exclusion") || !/inclusion|exclusion/.test(name)) return;
    if (!name.includes(phase)) return;
    const now = this.now();
    const ran = now - (this.lastStartAt ?? now);
    const left = (this.session.endsAt ?? 0) - now;
    if (ran < 50_000 || left < 15_000) return;
    if (phase === "inclusion" && this.session.added.length) return;
    if (phase === "exclusion" && this.session.removed.length) return;
    this.lastStartAt = now;
    void this.call(phase === "inclusion" ? "startInclusion" : "startExclusion", phase === "inclusion" ? [0, {}] : []).then((r) => {
      if (r.success) this.event("info", "Recherche relancée : le contrôleur coupe toutes les minutes, tu peux encore cliquer");
    });
  }

  /** Appel brut à l'API Z-Wave JS UI (liste blanche, un appel à la fois). */
  call(fn: AdminApi, args: unknown[] = [], opts: { node?: number; slow?: boolean } = {}): Promise<ApiResult> {
    const run = async (): Promise<ApiResult> => {
      const log = (status: "ok" | "error" | "refused", error?: string) => {
        if (!QUIET.has(fn)) this.opts.log?.({ action: fn, value: args.length ? args : null, status, error, node: opts.node });
      };
      if (!ADMIN_APIS.includes(fn)) {
        log("refused", "hors liste blanche");
        throw new AdminError(`Ordre Z-Wave non autorisé : ${fn}`, 403);
      }
      if (!this.opts.enabled) {
        log("refused", "désactivé");
        throw new AdminError("Administration Z-Wave désactivée sur le Pi (ZWAVE_ADMIN_ENABLED)", 403);
      }
      if (!this.transport.connected) {
        log("error", "MQTT déconnecté");
        throw new AdminError("Pas de connexion MQTT avec Z-Wave JS UI", 503);
      }
      const r = await new Promise<ApiResult>((resolve) => {
        const t = setTimeout(() => {
          if (this.pending?.fn === fn) this.pending = null;
          resolve({ success: false, message: "Pas de réponse de Z-Wave JS UI" });
        }, opts.slow ? (this.opts.slowTimeoutMs ?? 60_000) : (this.opts.timeoutMs ?? 15_000));
        this.pending = {
          fn,
          resolve: (res) => {
            clearTimeout(t);
            resolve(res);
          },
        };
        this.transport.publish(`${this.base}/api/${fn}/set`, JSON.stringify({ args }));
      });
      log(r.success ? "ok" : "error", r.success ? undefined : r.message);
      return r;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  private async must(fn: AdminApi, args: unknown[] = [], opts: { node?: number; slow?: boolean } = {}) {
    const r = await this.call(fn, args, opts);
    if (!r.success) throw new AdminError(`Z-Wave JS UI : ${r.message || "échec"}`, 502);
    return r.result;
  }

  /* ---------- Nœuds ---------- */

  async nodes(maxAgeMs = 0): Promise<NodeSummary[]> {
    if (this.nodesCache && this.now() - this.nodesCache.at <= maxAgeMs) return this.nodesCache.nodes;
    const res = await this.must("getNodes", [], { slow: true });
    const list = (Array.isArray(res) ? res : []).filter((n): n is Record<string, unknown> => !!n && typeof n === "object").map(summarizeNode);
    list.sort((a, b) => a.id - b.id);
    this.nodesCache = { at: this.now(), nodes: list };
    return list;
  }

  cachedNodes() {
    return this.nodesCache;
  }

  async ping(node: number): Promise<boolean> {
    this.checkNode(node);
    const r = await this.must("pingNode", [node], { node, slow: true });
    return r === true;
  }

  async refreshCC(node: number, commandClass: number): Promise<void> {
    this.checkNode(node);
    await this.must("refreshCCValues", [node, commandClass], { node, slow: true });
  }

  async reinterview(node: number): Promise<void> {
    this.checkNode(node);
    await this.must("refreshInfo", [node], { node, slow: true });
  }

  /** Écrit une valeur sur un nœud (ex. marche / arrêt d'une prise : Binary Switch, CC 37, `targetValue`). */
  async writeValue(node: number, commandClass: number, property: string, value: unknown, endpoint = 0): Promise<void> {
    this.checkNode(node);
    await this.must("writeValue", [{ nodeId: node, commandClass, endpoint, property }, value], { node });
  }

  /** Retire un nœud que le contrôleur considère comme mort (l'appareil n'est plus là). */
  async removeFailed(node: number): Promise<void> {
    this.checkNode(node);
    await this.must("removeFailedNode", [node], { node, slow: true });
    this.markRemoved(node);
  }

  private checkNode(node: number) {
    if (!Number.isInteger(node) || node < 2 || node > 4000) throw new AdminError("Numéro de nœud invalide");
  }

  /* ---------- Inclusion / exclusion ---------- */

  state() {
    return {
      enabled: this.opts.enabled,
      connected: this.transport.connected,
      session: { ...this.session, pin: this.session.pin ? "•••••" : null, hasPin: Boolean(this.session.pin) },
      nodes: this.nodesCache,
    };
  }

  private reset(phase: Phase, durationMs: number) {
    this.addedAt = null;
    Object.assign(this.session, {
      phase,
      startedAt: this.now(),
      endsAt: this.now() + durationMs,
      granted: false,
      dskValidated: false,
      added: [],
      removed: [],
      events: [],
    });
  }

  async startInclusion(pin?: string | null): Promise<void> {
    if (this.session.phase !== "idle") throw new AdminError(`Une ${this.session.phase} est déjà en cours`, 409);
    if (pin) this.setPin(pin);
    else this.session.pin = null;
    await this.snapshotBaseline();
    // Stratégie 0 = « Default » : S2 si l'appareil le demande, sinon S0 / non sécurisé.
    await this.must("startInclusion", [0, {}]);
    this.lastStartAt = this.now();
    this.reset("inclusion", this.opts.inclusionMs ?? 4 * 60_000);
    this.event("info", "Inclusion lancée : fais un triple-clic sur l'appareil");
    this.loop();
  }

  async startExclusion(): Promise<void> {
    if (this.session.phase !== "idle") throw new AdminError(`Une ${this.session.phase} est déjà en cours`, 409);
    await this.snapshotBaseline();
    await this.must("startExclusion", []);
    this.lastStartAt = this.now();
    this.reset("exclusion", this.opts.exclusionMs ?? 3 * 60_000);
    this.event("info", "Exclusion lancée : fais un triple-clic sur l'appareil");
    this.loop();
  }

  async stop(reason = "Arrêtée", sendStop = true): Promise<void> {
    const phase = this.session.phase;
    if (phase === "idle") return;
    this.session.phase = "idle";
    this.session.endsAt = this.now();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const r = sendStop
      ? await this.call(phase === "inclusion" ? "stopInclusion" : "stopExclusion").catch((e: Error) => ({ success: false, message: e.message }))
      : { success: true, message: "" };
    this.event(r.success ? "info" : "warn", `${phase === "inclusion" ? "Inclusion" : "Exclusion"} ${reason.toLowerCase()}${r.success ? "" : ` (${r.message})`}`);
    // Dernier relevé, pour voir l'interview avancer.
    void this.nodes().catch(() => {});
  }

  setPin(pin: string) {
    const clean = pin.replace(/\D/g, "");
    if (clean.length !== 5) throw new AdminError("Le code S2 fait 5 chiffres (début du DSK sur l'étiquette)");
    this.session.pin = clean;
    if (this.session.phase === "inclusion") this.event("info", "Code S2 enregistré");
  }

  private async snapshotBaseline() {
    const list = await this.nodes();
    this.baseline = new Set(list.map((n) => n.id));
  }

  private addedAt: number | null = null;

  private markAdded(node: number) {
    if (this.session.added.includes(node)) return;
    this.session.added.push(node);
    this.addedAt ??= this.now();
    this.event("ok", `Nouveau nœud ${node} ajouté au réseau 🎉 (interview en cours)`);
  }

  private markRemoved(node: number) {
    if (this.session.removed.includes(node)) return;
    this.session.removed.push(node);
    this.event("ok", `Nœud ${node} retiré du réseau`);
  }

  /** Une étape de suivi : relances S2, détection des nœuds ajoutés / retirés, fin de fenêtre. */
  async tick(): Promise<void> {
    const s = this.session;
    if (s.phase === "idle") return;

    if (s.phase === "inclusion") {
      // Z-Wave JS UI attend qu'on accorde les clés S2 ; on accorde ce que l'appareil demande.
      if (!s.granted) {
        const r = await this.call("grantSecurityClasses", [{ securityClasses: [0, 1, 2, 7], clientSideAuth: false }]).catch(() => null);
        if (r?.success) {
          s.granted = true;
          this.event("ok", "Sécurité S2 accordée");
          if (!s.pin) this.event("warn", "Si l'appareil demande un code : saisis les 5 premiers chiffres du DSK");
        }
      }
      if (s.granted && !s.dskValidated && s.pin) {
        const r = await this.call("validateDSK", [s.pin]).catch(() => null);
        if (r?.success) {
          s.dskValidated = true;
          this.event("ok", "Code S2 accepté");
        }
      }
    }

    try {
      const list = await this.nodes();
      const ids = new Set(list.map((n) => n.id));
      for (const id of ids) if (!this.baseline.has(id)) this.markAdded(id);
      for (const id of this.baseline) if (!ids.has(id)) this.markRemoved(id);
    } catch {
      /* Z-Wave JS UI occupé pendant l'inclusion : on réessaiera */
    }

    if (s.phase === "inclusion" && s.added.length) {
      // zwave-js arrête lui-même l'inclusion après un appareil, puis négocie la sécurité :
      // on reste à l'écoute le temps de répondre (clés S2, code), sans renvoyer d'arrêt.
      const grace = this.opts.inclusionGraceMs ?? 90_000;
      if (s.dskValidated || this.now() - (this.addedAt ?? this.now()) >= grace) {
        await this.stop("Terminée", false);
        return;
      }
    }
    if (s.phase === "exclusion" && s.removed.length) {
      await this.stop("Terminée", false);
      return;
    }
    if (s.endsAt !== null && this.now() >= s.endsAt && !s.added.length) await this.stop("Expirée (délai écoulé)");
  }

  private loop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      try {
        await this.tick();
      } finally {
        if (this.session.phase !== "idle") this.loop();
      }
    }, this.opts.pollMs ?? 2_500);
  }

  close() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
