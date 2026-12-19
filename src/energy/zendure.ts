/**
 * Batteries solaires Zendure (SolarFlow 800 / 800 Pro / 2400 AC, Hyper…) par l'API locale « zenSDK ».
 *
 * Documentation officielle : https://github.com/Zendure/zenSDK (README) et
 * https://github.com/Zendure/zenSDK/blob/main/docs/en_properties.md (liste des propriétés).
 *
 *  - GET  http://<ip>/properties/report  → { timestamp, messageId, sn, version, product, properties: {…}, packData: [{…}] }
 *  - POST http://<ip>/properties/write   ← { "sn": "<numéro de série>", "properties": { "acMode": 2 } }
 *  - Découverte mDNS : service `_zendure._tcp` (non utilisée ici : on donne l'adresse IP).
 *  - Depuis la norme EN 18031, l'API locale est coupée par défaut : l'activer dans l'appli Zendure
 *    (ajouter un « HEMS », puis quitter pour appliquer). Les requêtes reçues sont limitées à 512 octets.
 *
 * Propriétés utilisées (unités de la documentation) :
 *  electricLevel (% moyen), solarInputPower (W), outputHomePower (W vers la maison), gridInputPower (W pris au réseau
 *  pour charger), outputPackPower (W de charge des batteries), packInputPower (W de décharge), packNum,
 *  inputLimit / outputLimit (W, réglables), acMode (1-2, réglable), socSet / minSoc (réglables ; les relevés
 *  publiés par les utilisateurs montrent des dixièmes de % : 1000 = 100 %), packData[].maxTemp (0,1 K :
 *  °C = (maxTemp − 2731) / 10), packData[].batcur (complément à deux sur 16 bits, ÷ 10 → A).
 *  acMode n'est pas libellé par Zendure ; les intégrations communautaires utilisent 1 = charge (entrée AC),
 *  2 = décharge (sortie vers la maison).
 *  smartMode = 1 : les réglages ne sont pas écrits en mémoire flash (conseillé pour des changements fréquents).
 */

export const ZENDURE_DEVICE = "batterie-maison";

export interface ZenPack {
  sn: string;
  soc: number | null;
  /** 0 veille, 1 charge, 2 décharge. */
  state: number | null;
  powerW: number | null;
  tempC: number | null;
  currentA: number | null;
}

export interface ZenState {
  sn: string;
  product: string | null;
  time: number;
  soc: number | null;
  solarW: number | null;
  homeOutputW: number | null;
  gridInputW: number | null;
  batteryChargeW: number | null;
  batteryDischargeW: number | null;
  /** + en charge, − en décharge. */
  batteryW: number | null;
  packCount: number | null;
  packs: ZenPack[];
  packTempMaxC: number | null;
  inputLimitW: number | null;
  outputLimitW: number | null;
  acMode: number | null;
  minSocPct: number | null;
  socSetPct: number | null;
  smartMode: number | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
/**
 * socSet (70-100 %) et minSoc (0-50 %) : en % selon la doc, en dixièmes de % sur les appareils récents
 * (socSet 1000, minSoc 100). Une valeur hors de la plage en % trahit les dixièmes, pour les deux.
 */
const socScale = (p: Record<string, unknown>) => ((num(p.socSet) ?? 0) > 100 || (num(p.minSoc) ?? 0) > 50 ? 10 : 1);
const pct = (v: unknown, scale: number) => {
  const n = num(v);
  return n === null ? null : n / scale;
};
const kelvin10ToC = (v: unknown) => {
  const n = num(v);
  return n === null ? null : Math.round(n - 2731) / 10;
};
const signed16 = (v: unknown) => {
  const n = num(v);
  if (n === null) return null;
  return (n > 0x7fff ? n - 0x10000 : n) / 10;
};

/** Lit la réponse de GET /properties/report. */
export function parseReport(json: unknown, now = Date.now()): ZenState {
  const o = (json ?? {}) as { sn?: string; product?: string; timestamp?: number; properties?: Record<string, unknown>; packData?: Array<Record<string, unknown>> };
  const p = o.properties ?? {};
  const ts = num(o.timestamp);
  // Horodatage en secondes ; s'il est absurde (horloge non réglée), heure de réception.
  const time = ts !== null && Math.abs(ts * 1000 - now) < 864e5 ? ts * 1000 : now;
  const packs: ZenPack[] = (o.packData ?? []).map((d) => ({ sn: String(d.sn ?? ""), soc: num(d.socLevel), state: num(d.state), powerW: num(d.power), tempC: kelvin10ToC(d.maxTemp), currentA: signed16(d.batcur) }));
  const charge = num(p.outputPackPower);
  const discharge = num(p.packInputPower);
  const temps = packs.map((x) => x.tempC).filter((t): t is number => t !== null);
  return {
    sn: String(o.sn ?? ""),
    product: o.product ?? null,
    time,
    soc: num(p.electricLevel),
    solarW: num(p.solarInputPower),
    homeOutputW: num(p.outputHomePower),
    gridInputW: num(p.gridInputPower),
    batteryChargeW: charge,
    batteryDischargeW: discharge,
    batteryW: charge === null && discharge === null ? null : (charge ?? 0) - (discharge ?? 0),
    packCount: num(p.packNum) ?? (packs.length || null),
    packs,
    packTempMaxC: temps.length ? Math.max(...temps) : null,
    inputLimitW: num(p.inputLimit),
    outputLimitW: num(p.outputLimit),
    acMode: num(p.acMode),
    minSocPct: pct(p.minSoc, socScale(p)),
    socSetPct: pct(p.socSet, socScale(p)),
    smartMode: num(p.smartMode),
  };
}

/** Lectures NeoHome (clé → valeur) tirées d'un relevé. */
export function readingsOf(s: ZenState): Record<string, number> {
  const out: Record<string, number> = {};
  const put = (k: string, v: number | null) => {
    if (v !== null) out[k] = v;
  };
  put("soc", s.soc);
  put("solarW", s.solarW);
  put("homeOutputW", s.homeOutputW);
  put("gridInputW", s.gridInputW);
  put("batteryW", s.batteryW);
  put("packCount", s.packCount);
  put("packTempMaxC", s.packTempMaxC);
  put("inputLimitW", s.inputLimitW);
  put("outputLimitW", s.outputLimitW);
  put("acMode", s.acMode);
  return out;
}

/** Corps exact d'une écriture zenSDK. */
export function writeBody(sn: string, properties: Record<string, number>) {
  return { sn, properties };
}

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class ZendureError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

export function normalizeHost(h: string): string {
  const t = h.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(t) ? t : `http://${t}`;
}

/** Client d'un appareil Zendure (une adresse IP). */
export class ZendureClient {
  readonly base: string;
  constructor(
    host: string,
    private readonly fetcher: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }),
  ) {
    this.base = normalizeHost(host);
  }

  async report(): Promise<unknown> {
    let res;
    try {
      res = await this.fetcher(`${this.base}/properties/report`);
    } catch (err) {
      throw new ZendureError(`Zendure injoignable à ${this.base} (${(err as Error).message}). L'API locale est-elle activée (HEMS) ?`);
    }
    if (!res.ok) throw new ZendureError(`Zendure ${this.base} : erreur ${res.status}`);
    return res.json();
  }

  async write(sn: string, properties: Record<string, number>): Promise<unknown> {
    const body = JSON.stringify(writeBody(sn, properties));
    if (Buffer.byteLength(body) > 512) throw new ZendureError("Écriture trop longue pour l'appareil (512 octets au plus)", 400);
    const res = await this.fetcher(`${this.base}/properties/write`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    if (!res.ok) throw new ZendureError(`Zendure ${this.base} : écriture refusée (${res.status})`);
    return res.json().catch(() => ({}));
  }
}

interface Battery {
  host: string;
  deviceId: string;
  client: ZendureClient;
  state: ZenState | null;
  lastOk: number | null;
  lastError: string | null;
}

export interface ZendureDeps {
  hosts: string[];
  /** Enregistre une lecture (Ingest : historique, temps réel). */
  record: (deviceId: string, key: string, value: unknown, time: number) => void;
  fetcher?: Fetch;
  /** Premier relevé réussi d'une batterie : l'ajouter au registre. */
  onNewBattery?: (b: { deviceId: string; host: string; product: string | null; sn: string }) => void;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
  now?: () => number;
}

/** Relève les batteries toutes les 30 s et donne des aides pour les régler. */
export class ZendureService {
  private readonly batteries: Battery[];
  private timer: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: ZendureDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.batteries = deps.hosts
      .map((h) => h.trim())
      .filter(Boolean)
      .map((host, i) => ({ host, deviceId: i === 0 ? ZENDURE_DEVICE : `${ZENDURE_DEVICE}-${i + 1}`, client: new ZendureClient(host, deps.fetcher), state: null, lastOk: null, lastError: null }));
  }

  get enabled() {
    return this.batteries.length > 0;
  }

  async poll(): Promise<void> {
    await Promise.all(
      this.batteries.map(async (b) => {
        try {
          const s = parseReport(await b.client.report(), this.now());
          const first = !b.state;
          b.state = s;
          b.lastOk = this.now();
          b.lastError = null;
          for (const [k, v] of Object.entries(readingsOf(s))) this.deps.record(b.deviceId, k, v, s.time);
          if (first) {
            this.deps.log?.("info", `Zendure : ${s.product ?? "batterie"} ${s.sn} relevée à ${b.host}`);
            try {
              this.deps.onNewBattery?.({ deviceId: b.deviceId, host: b.host, product: s.product, sn: s.sn });
            } catch {
              /* registre : facultatif */
            }
          }
        } catch (err) {
          if (b.lastError !== (err as Error).message) this.deps.log?.("warn", (err as Error).message);
          b.lastError = (err as Error).message;
        }
      }),
    );
  }

  start(intervalMs = 30_000) {
    if (!this.enabled || this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private battery(deviceId?: string): Battery {
    const b = deviceId ? this.batteries.find((x) => x.deviceId === deviceId) : this.batteries[0];
    if (!b) throw new ZendureError("Aucune batterie Zendure configurée (ZENDURE_HOSTS)", 404);
    return b;
  }

  /** Écrit des propriétés (le numéro de série vient du dernier relevé). */
  async write(properties: Record<string, number>, deviceId?: string) {
    const b = this.battery(deviceId);
    if (!b.state) await this.poll();
    if (!b.state?.sn) throw new ZendureError(`Numéro de série inconnu : la batterie ${b.host} n'a pas encore répondu`, 409);
    const r = await b.client.write(b.state.sn, properties);
    void this.poll();
    return r;
  }

  /** Puissance maximale envoyée à la maison (W). */
  setOutputLimit(watts: number, deviceId?: string) {
    return this.write({ outputLimit: Math.max(0, Math.round(watts)) }, deviceId);
  }
  /** Puissance maximale de charge depuis le réseau (W). */
  setInputLimit(watts: number, deviceId?: string) {
    return this.write({ inputLimit: Math.max(0, Math.round(watts)) }, deviceId);
  }
  /** Sens de l'onduleur : charge (1) ou décharge vers la maison (2). */
  setAcMode(mode: "charge" | "discharge", deviceId?: string) {
    return this.write({ acMode: mode === "charge" ? 1 : 2 }, deviceId);
  }
  /** smartMode 1 : réglages gardés en mémoire vive seulement (pas d'usure de la flash). */
  setSmartMode(on: boolean, deviceId?: string) {
    return this.write({ smartMode: on ? 1 : 0 }, deviceId);
  }

  /** Ce que l'interface affiche. */
  summary() {
    const list = this.batteries.map((b) => ({ deviceId: b.deviceId, host: b.host, ok: b.lastError === null && b.state !== null, lastOk: b.lastOk, lastError: b.lastError, ...(b.state ?? {}) }));
    const states = this.batteries.map((b) => b.state).filter((s): s is ZenState => s !== null);
    const sum = (f: (s: ZenState) => number | null) => (states.some((s) => f(s) !== null) ? states.reduce((a, s) => a + (f(s) ?? 0), 0) : null);
    // Charge moyenne pondérée par le nombre de modules.
    const weights = states.filter((s) => s.soc !== null).map((s) => [s.soc!, s.packCount ?? 1] as const);
    const w = weights.reduce((a, [, n]) => a + n, 0);
    return {
      enabled: this.enabled,
      batteries: list,
      totals: {
        soc: w ? Math.round(weights.reduce((a, [soc, n]) => a + soc * n, 0) / w) : null,
        solarW: sum((s) => s.solarW),
        homeOutputW: sum((s) => s.homeOutputW),
        batteryW: sum((s) => s.batteryW),
        gridInputW: sum((s) => s.gridInputW),
      },
    };
  }
}
