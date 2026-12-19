import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { EventEmitter } from "node:events";
import { networkInterfaces } from "node:os";
import type { Store } from "../store/db.js";
import { isLanIPv4 } from "./http.js";
import { decodeAnnounce, solicitation, TuyaError, TUYA_UDP_ENCRYPTED, TUYA_UDP_PLAIN, TUYA_UDP_SOLICIT, TUYA_VERSIONS, type TuyaAnnounce, type TuyaVersion } from "./tuya.js";
import { connectProject, freshProject, listProjectDevices, TUYA_REGIONS, type TuyaCloudDevice, type TuyaProject } from "./tuyaProject.js";

/**
 * Le lien entre NeoHome et les appareils Smart Life (ou Tuya Smart) de l'utilisateur :
 *  - son projet Tuya (Access ID et Access Secret), gardé d'une fois sur l'autre ;
 *  - liste des appareils du compte, avec leur clé locale (qui ne sort jamais du serveur) ;
 *  - écoute des annonces des appareils sur le réseau de la maison, pour connaître leur adresse
 *    et leur version de protocole.
 *
 * Le compte ne sert qu'à récupérer les clés : une fois un appareil ajouté, NeoHome lui parle
 * directement et n'a plus besoin du cloud Tuya.
 */

const ACCOUNT = "tuya.account";

export interface TuyaDeviceView {
  id: string;
  name: string;
  product: string;
  /** Vu sur le réseau de la maison : adresse et version de protocole. */
  host: string | null;
  version: string | null;
  /** Passe par une passerelle (Zigbee, Bluetooth) : pas pilotable directement. */
  sub: boolean;
}

/** Un lien gardé d'une ancienne version (autre que le projet Tuya) est ignoré : les appareils déjà ajoutés gardent leur clé. */
const isProject = (a: unknown): a is TuyaProject => (a as TuyaProject | null)?.kind === "project";

export interface TuyaHubState {
  connected: boolean;
  username: string | null;
  error: string | null;
  devices: TuyaDeviceView[];
  refreshedAt: number | null;
}

/** Écoute des annonces Tuya. Rend de quoi relancer un appel et de quoi tout fermer. */
export type TuyaListener = (onAnnounce: (a: TuyaAnnounce) => void) => { solicit: () => void; close: () => void };

export interface TuyaHubOptions {
  store: Store;
  fetch?: typeof fetch;
  listen?: TuyaListener;
  now?: () => number;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}

export class TuyaHub extends EventEmitter<{ change: []; announce: [TuyaAnnounce] }> {
  private account: TuyaProject | null;
  private error: string | null = null;
  private cloud = new Map<string, TuyaCloudDevice>();
  private seen = new Map<string, TuyaAnnounce>();
  private refreshedAt: number | null = null;
  private listener: ReturnType<TuyaListener> | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: TuyaHubOptions) {
    super();
    this.now = opts.now ?? Date.now;
    const saved = opts.store.setting<unknown>(ACCOUNT, null);
    this.account = isProject(saved) ? saved : null;
  }

  start() {
    this.listener ??= this.opts.listen?.((a) => this.onAnnounce(a)) ?? null;
    if (this.account) void this.refresh().catch(() => {});
  }

  stop() {
    this.listener?.close();
    this.listener = null;
  }

  private onAnnounce(a: TuyaAnnounce) {
    if (!isLanIPv4(a.ip)) return;
    const prev = this.seen.get(a.id);
    this.seen.set(a.id, a);
    if (!prev || prev.ip !== a.ip || prev.version !== a.version) {
      this.emit("announce", a);
      if (this.cloud.has(a.id)) this.emit("change");
    }
  }

  state(): TuyaHubState {
    const a = this.account;
    return {
      connected: a !== null,
      username: a ? `Projet Tuya · ${TUYA_REGIONS.find((r) => r.id === a.region)?.label ?? a.region}` : null,
      error: this.error,
      devices: [...this.cloud.values()]
        .map((d) => ({ id: d.id, name: d.name, product: d.productName || d.category, host: this.seen.get(d.id)?.ip ?? null, version: this.seen.get(d.id)?.version ?? null, sub: d.sub }))
        .sort((a, b) => a.name.localeCompare(b.name, "fr")),
      refreshedAt: this.refreshedAt,
    };
  }

  /**
   * Relie le projet Tuya de l'utilisateur (Access ID et Access Secret, recopiés de iot.tuya.com),
   * puis lit ses appareils. Le secret reste sur le serveur.
   */
  async linkProject(accessId: string, accessSecret: string): Promise<TuyaHubState> {
    this.error = null;
    const project = await connectProject(accessId, accessSecret, { fetch: this.opts.fetch, now: this.now }).catch(offline);
    this.account = project;
    this.opts.store.setSetting(ACCOUNT, project);
    this.opts.log?.("info", `Tuya : projet ${project.accessId.slice(0, 6)}… relié (${project.region})`);
    this.emit("change");
    try {
      return await this.refresh();
    } catch (e) {
      this.error = (e as Error).message;
      this.emit("change");
      return this.state();
    }
  }

  /** Oublie le compte. Les appareils déjà ajoutés gardent leur clé et continuent de marcher. */
  logout() {
    this.account = null;
    this.cloud.clear();
    this.error = null;
    this.refreshedAt = null;
    this.opts.store.setSetting(ACCOUNT, null);
    this.emit("change");
  }

  /** Le jeton d'accès dure deux heures : on en redemande un avec l'Access ID et le secret. */
  private async fresh(): Promise<TuyaProject> {
    const a = this.account;
    if (!a) throw new TuyaError("Aucun projet Tuya relié.", 409);
    const p = await freshProject(a, { fetch: this.opts.fetch, now: this.now }).catch(offline);
    if (p !== a) {
      this.account = p;
      this.opts.store.setSetting(ACCOUNT, p);
    }
    return p;
  }

  /** Relit les appareils du compte (un appareil ré-appairé dans l'appli change de clé). */
  async refresh(): Promise<TuyaHubState> {
    const account = await this.fresh();
    const devices = await listProjectDevices(account, { fetch: this.opts.fetch, now: this.now }).catch(offline);
    this.cloud = new Map(devices.map((d) => [d.id, d]));
    this.refreshedAt = this.now();
    // Projet relié mais vide : presque toujours l'appli Smart Life pas encore reliée au projet.
    this.error = devices.length === 0 ? "Le projet est bien relié, mais il ne voit aucun appareil : fais l'étape 3 (relier l'appli Smart Life au projet), puis « Chercher mes appareils »." : null;
    this.listener?.solicit();
    this.emit("change");
    return this.state();
  }

  /** Tout ce qu'il faut pour parler à un appareil du compte : adresse, version, clé. */
  resolve(id: string): { devId: string; key: string; host: string; versions: TuyaVersion[]; name: string; model: string } {
    const d = this.cloud.get(id);
    if (!d) throw new TuyaError("Cet appareil n'est pas dans le projet Tuya relié.", 404);
    if (d.sub) throw new TuyaError(`${d.name} passe par une passerelle : NeoHome ne peut pas lui parler directement.`, 409);
    if (d.localKey.length !== 16) throw new TuyaError(`Le projet Tuya n'a pas donné de clé locale pour ${d.name}.`, 409);
    const a = this.seen.get(id);
    if (!a) throw new TuyaError(`${d.name} ne s'est pas signalé sur le réseau de NeoHome. Vérifie qu'il est allumé et sur le même réseau Wi-Fi.`, 404);
    const announced = (TUYA_VERSIONS as readonly string[]).includes(a.version) ? [a.version as TuyaVersion] : [];
    return { devId: d.id, key: d.localKey, host: a.ip, versions: [...announced, ...TUYA_VERSIONS.filter((v) => !announced.includes(v))], name: d.name, model: d.productName || "Tuya" };
  }
}

/** Une panne de réseau (pas une réponse du cloud) devient un message qui dit quoi vérifier. */
function offline(e: unknown): never {
  if (e instanceof TuyaError) throw e;
  throw new TuyaError("Le cloud Tuya est injoignable : vérifie que NeoHome a accès à Internet.", 502);
}

/**
 * Écoute réelle : ports UDP 6666 et 6667 (annonces spontanées) et 7000 (réponses à notre appel,
 * pour les appareils 3.5 qui ne s'annoncent plus seuls). Un port déjà pris par un autre
 * logiciel Tuya sur la machine est simplement ignoré.
 */
export function createTuyaListener(opts: { log?: (level: "info" | "warn" | "error", msg: string) => void; solicitMs?: number } = {}): TuyaListener {
  return (onAnnounce) => {
    let caller: UdpSocket | null = null;
    const solicit = () => {
      if (!caller) return;
      for (const a of Object.values(networkInterfaces()).flatMap((l) => l ?? [])) {
        if (a.family !== "IPv4" || a.internal) continue;
        const ip = a.address.split(".").map(Number);
        const mask = a.netmask.split(".").map(Number);
        const broadcast = ip.map((o, i) => (o | (~mask[i]! & 0xff)) & 0xff).join(".");
        caller.send(solicitation(a.address), TUYA_UDP_SOLICIT, broadcast, () => {});
      }
    };
    const sockets = [TUYA_UDP_PLAIN, TUYA_UDP_ENCRYPTED, TUYA_UDP_SOLICIT].map((port) => {
      const s = createSocket({ type: "udp4", reuseAddr: true });
      s.on("message", (buf) => {
        const a = decodeAnnounce(buf);
        if (a) onAnnounce(a);
      });
      s.on("error", (e) => opts.log?.("warn", `Tuya : port UDP ${port} indisponible (${e.message})`));
      s.bind(port, () => {
        if (port !== TUYA_UDP_SOLICIT) return;
        s.setBroadcast(true);
        caller = s;
        solicit();
      });
      s.unref();
      return s;
    });
    const timer = setInterval(solicit, opts.solicitMs ?? 60_000);
    timer.unref();
    return {
      solicit,
      close: () => {
        clearInterval(timer);
        for (const s of sockets) {
          try {
            s.close();
          } catch {
            /* déjà fermé */
          }
        }
      },
    };
  };
}
