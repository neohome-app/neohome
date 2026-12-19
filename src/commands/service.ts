import type { Device } from "../devices.js";
import type { PlanItem } from "../automation/scenes.js";
import { profileFor } from "../profiles.js";
import type { Store } from "../store/db.js";
import type { Action, ActionSet, CommandBackend, HeatMode, LightCaps, LightValue } from "./types.js";

export class CommandError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "CommandError";
  }
}

export type SceneId = "confort" | "eco" | "horsgel" | "arret";

export const SCENES: Record<SceneId, { label: string; mode: HeatMode; setpoint?: number; description: string }> = {
  confort: { label: "Confort", mode: "heat", setpoint: 19, description: "Toutes les pièces à 19 °C" },
  eco: { label: "Éco", mode: "heat", setpoint: 16, description: "Toutes les pièces à 16 °C" },
  horsgel: { label: "Hors-gel", mode: "heat", setpoint: 8, description: "Protection contre le gel, 8 °C" },
  arret: { label: "Arrêt", mode: "off", description: "Vannes en mode arrêt" },
};

export interface SceneResult {
  scene: SceneId;
  applied: Array<{ device: string; name: string }>;
  skipped: Array<{ device: string; name: string; reason: string }>;
  failed: Array<{ device: string; name: string; error: string }>;
}

export interface CommandServiceOptions {
  enabled: boolean;
  getDevice: (id: string) => Device | undefined;
  listDevices: () => Device[];
  /** Statut Z-Wave connu (« Dead »…) : on n'envoie rien à un appareil injoignable. */
  getStatus: (id: string) => string | null;
  /** Appelé après un ordre réussi (relecture de l'appareil). */
  afterSend?: (device: Device, action: Action) => void;
  /** Délai minimal entre deux ordres au même appareil. */
  minIntervalMs?: number;
  /** Pause entre deux appareils lors d'une scène (laisser respirer le réseau radio). */
  sceneDelayMs?: number;
}

/**
 * Point d'entrée unique des ordres : choix du moteur (le protocole de l'appareil),
 * contrôle de ce que l'appareil accepte, bornes, cadence, journal.
 */
export class CommandService {
  private actionsCache = new Map<string, ActionSet>();
  private lastSent = new Map<string, number>();

  constructor(
    private readonly store: Store,
    private readonly backends: CommandBackend[],
    private readonly opts: CommandServiceOptions,
  ) {}

  get enabled() {
    return this.opts.enabled;
  }

  backendFor(device: Device): CommandBackend | undefined {
    // Pilotage direct dès que le protocole de l'appareil est branché.
    const native = this.backends.find((b) => b.id === device.integration && (b as { connected?: boolean }).connected !== false);
    if (native) return native;
    // Z-Wave JS UI écouté par MQTT : ordres par son API MQTT.
    if (device.integration === "zwave") return this.backends.find((b) => b.id === "zwave-mqtt");
    return undefined;
  }

  /** Actions disponibles (mises en cache ; `refresh` pour les relire). */
  async actions(device: Device, refresh = false): Promise<ActionSet> {
    if (!refresh && this.actionsCache.has(device.id)) return this.actionsCache.get(device.id)!;
    const b = this.backendFor(device);
    const set = b ? await b.actionsFor(device) : {};
    this.actionsCache.set(device.id, set);
    return set;
  }

  cachedActions(id: string): ActionSet | undefined {
    return this.actionsCache.get(id);
  }

  async prefetch(): Promise<void> {
    for (const d of this.opts.listDevices()) {
      try {
        await this.actions(d, true);
      } catch {
        /* un équipement en erreur n'empêche pas les autres */
      }
    }
  }

  private validate(device: Device, set: ActionSet, a: Action): Action {
    // Une porte à impulsion ne se commande que par impulsion : un « marche » laissé collé
    // reviendrait à garder le doigt sur son bouton.
    if (device.kind === "gate" && a.action !== "pulse") throw new CommandError(`${device.name} se commande par impulsion`, 409);
    if (a.action === "pulse") {
      if (!set.pulse) throw new CommandError(`${device.name} ne se commande pas par impulsion`, 409);
      return { action: "pulse", value: true };
    }
    if (a.action === "setpoint") {
      if (!set.setpoint) throw new CommandError("Cet appareil n'a pas de consigne réglable", 409);
      if (typeof a.value !== "number" || !Number.isFinite(a.value)) throw new CommandError("Consigne invalide");
      const { min, max, step } = set.setpoint;
      if (a.value < min || a.value > max) throw new CommandError(`Consigne hors limites (${min} à ${max} °C)`);
      return { action: "setpoint", value: Math.round(a.value / step) * step };
    }
    if (a.action === "mode") {
      if (!set.modes?.includes(a.value)) throw new CommandError(`Mode « ${a.value} » non disponible sur ${device.name}`, 409);
      return a;
    }
    if (a.action === "light") return { action: "light", value: cleanLight(device, set.light, a.value) };
    if (a.action === "cover") {
      if (!set.cover) throw new CommandError(`${device.name} n'est pas un volet que NeoHome pilote`, 409);
      const v = a.value as { position?: unknown; stop?: unknown } | null;
      if (v && typeof v === "object" && v.stop === true) {
        if (!set.cover.stop) throw new CommandError(`${device.name} ne sait pas s'arrêter en cours de route`, 409);
        return { action: "cover", value: { stop: true } };
      }
      if (!v || typeof v.position !== "number" || !Number.isFinite(v.position)) throw new CommandError("Position de volet invalide (de 0, fermé, à 100, ouvert)");
      return { action: "cover", value: { position: Math.min(100, Math.max(0, Math.round(v.position))) } };
    }
    if (!set.power) throw new CommandError("Cet appareil ne se met pas en marche ou à l'arrêt", 409);
    if (typeof a.value !== "boolean") throw new CommandError("Valeur marche/arrêt invalide");
    return a;
  }

  async send(deviceId: string, action: Action, origin = "interface"): Promise<{ device: string; action: Action; at: number }> {
    const device = this.opts.getDevice(deviceId);
    if (!device) throw new CommandError("Appareil inconnu", 404);
    const backend = this.backendFor(device);
    const log = (status: "ok" | "error" | "refused", error?: string) =>
      this.store.logCommand({ deviceId, action: action.action, value: action.value, backend: backend?.id ?? "aucun", origin, status, error });

    try {
      if (!this.opts.enabled) throw new CommandError("Pilotage désactivé sur le Pi (COMMANDS_ENABLED)", 403);
      if (!backend) throw new CommandError(`Pas encore de pilotage pour ${device.name} (${device.integration})`, 409);
      // Une porte qui bouge sans personne pour la regarder peut blesser : jamais par un scénario ou une scène.
      if ((device.kind === "gate" || action.action === "pulse") && origin !== "interface") throw new CommandError(`${device.name} ne se commande qu'à la main, depuis l'appli`, 403);
      if (/dead/i.test(this.opts.getStatus(deviceId) ?? "")) throw new CommandError(`${device.name} ne répond pas : ordre non envoyé`, 409);
      const last = this.lastSent.get(deviceId) ?? 0;
      // Une lumière se règle par touches successives (luminosité, couleur, extinction), et un volet
      // doit pouvoir s'arrêter juste après être parti : cadence plus serrée.
      const minGap = this.opts.minIntervalMs ?? 1500;
      const isLight = action.action === "light" || action.action === "cover" || Boolean(this.actionsCache.get(deviceId)?.light);
      if (Date.now() - last < (isLight ? Math.min(LIGHT_INTERVAL_MS, minGap) : minGap)) throw new CommandError("Un ordre vient d'être envoyé à cet appareil, réessaie dans un instant", 429);
      const clean = this.validate(device, await this.actions(device), action);
      this.lastSent.set(deviceId, Date.now());
      await backend.send(device, clean);
      log("ok");
      this.opts.afterSend?.(device, clean);
      return { device: deviceId, action: clean, at: Date.now() };
    } catch (err) {
      const e = err instanceof CommandError ? err : new CommandError(`Échec de l'envoi : ${(err as Error).message}`, 502);
      log(e.status === 502 ? "error" : "refused", e.message);
      throw e;
    }
  }

  /**
   * Applique un plan (issu d'une scène ou d'un scénario) appareil par appareil :
   * hors-gel adapté au modèle, consigne bornée, appareils muets sautés.
   */
  async applyPlan(plan: PlanItem[], origin: string): Promise<{
    applied: Array<{ device: string; name: string; what: string }>;
    skipped: Array<{ device: string; name: string; reason: string }>;
    failed: Array<{ device: string; name: string; error: string }>;
  }> {
    if (!this.opts.enabled) throw new CommandError("Pilotage désactivé sur le Pi (COMMANDS_ENABLED)", 403);
    const res = { applied: [] as Array<{ device: string; name: string; what: string }>, skipped: [] as Array<{ device: string; name: string; reason: string }>, failed: [] as Array<{ device: string; name: string; error: string }> };
    const pause = () => new Promise((r) => setTimeout(r, this.opts.sceneDelayMs ?? 400));
    for (const item of plan) {
      const d = item.device;
      if (/dead/i.test(this.opts.getStatus(d.id) ?? "")) {
        res.skipped.push({ device: d.id, name: d.name, reason: "ne répond pas" });
        continue;
      }
      try {
        const set = await this.actions(d);
        const profile = profileFor(d);
        let mode: HeatMode | undefined = item.mode;
        let setpoint = item.setpoint;
        const what: string[] = [];
        if (item.frost) {
          // Hors-gel : 8 °C, ou le mode hors-gel du modèle s'il ne descend pas si bas (Fibaro).
          if (set.setpoint && set.setpoint.min <= 8) {
            mode = set.modes?.includes("heat") ? "heat" : undefined;
            setpoint = 8;
          } else if (profile?.offIsFrostProtection && set.modes?.includes("off")) {
            mode = "off";
            setpoint = undefined;
          } else if (set.setpoint) setpoint = set.setpoint.min;
        } else if (setpoint !== undefined && set.setpoint && setpoint < set.setpoint.min) {
          if (profile?.offIsFrostProtection && set.modes?.includes("off") && setpoint <= 8) {
            mode = "off";
            setpoint = undefined;
          } else setpoint = set.setpoint.min;
        } else if (setpoint !== undefined && set.setpoint && setpoint > set.setpoint.max) setpoint = set.setpoint.max;
        if (mode && !set.modes?.includes(mode)) mode = undefined;
        if (setpoint !== undefined && !set.setpoint) setpoint = undefined;
        const power = item.power !== undefined && set.power ? item.power : undefined;
        if (!mode && setpoint === undefined && power === undefined) {
          res.skipped.push({ device: d.id, name: d.name, reason: "réglage non disponible sur ce modèle" });
          continue;
        }
        if (mode) {
          this.lastSent.delete(d.id);
          await this.send(d.id, { action: "mode", value: mode }, origin);
          what.push(mode === "off" && profile?.offIsFrostProtection ? "hors-gel" : `mode ${mode}`);
          await pause();
        }
        if (setpoint !== undefined) {
          this.lastSent.delete(d.id);
          await this.send(d.id, { action: "setpoint", value: setpoint }, origin);
          what.push(`${setpoint} °C`);
          await pause();
        }
        if (power !== undefined) {
          this.lastSent.delete(d.id);
          await this.send(d.id, { action: "power", value: power }, origin);
          what.push(power ? "allumée" : "coupée");
        }
        res.applied.push({ device: d.id, name: d.name, what: what.join(", ") });
      } catch (err) {
        res.failed.push({ device: d.id, name: d.name, error: (err as Error).message });
      }
    }
    return res;
  }

  /** Applique une scène à toutes les vannes joignables. */
  async applyScene(id: SceneId, origin = "interface"): Promise<SceneResult> {
    const scene = SCENES[id];
    if (!scene) throw new CommandError("Scène inconnue", 404);
    if (!this.opts.enabled) throw new CommandError("Pilotage désactivé sur le Pi (COMMANDS_ENABLED)", 403);
    const res: SceneResult = { scene: id, applied: [], skipped: [], failed: [] };
    const trvs = this.opts.listDevices().filter((d) => d.kind === "trv" || d.kind === "thermostat");
    const pause = () => new Promise((r) => setTimeout(r, this.opts.sceneDelayMs ?? 400));

    for (const d of trvs) {
      if (/dead/i.test(this.opts.getStatus(d.id) ?? "")) {
        res.skipped.push({ device: d.id, name: d.name, reason: "ne répond pas" });
        continue;
      }
      try {
        const set = await this.actions(d);
        const profile = profileFor(d);
        let mode: HeatMode | null = set.modes?.includes(scene.mode) ? scene.mode : null;
        let setpoint = scene.setpoint !== undefined && set.setpoint ? scene.setpoint : undefined;
        // Consigne trop basse pour ce modèle (Fibaro : 10 °C min) : son mode arrêt fait le hors-gel.
        if (setpoint !== undefined && set.setpoint && setpoint < set.setpoint.min) {
          if (profile?.offIsFrostProtection && set.modes?.includes("off")) {
            mode = "off";
            setpoint = undefined;
          } else {
            setpoint = set.setpoint.min;
          }
        }
        if (!mode && setpoint === undefined) {
          res.skipped.push({ device: d.id, name: d.name, reason: "mode non disponible" });
          continue;
        }
        if (mode) {
          this.lastSent.delete(d.id);
          await this.send(d.id, { action: "mode", value: mode }, `scène ${id} · ${origin}`);
          await pause();
        }
        if (setpoint !== undefined) {
          this.lastSent.delete(d.id);
          await this.send(d.id, { action: "setpoint", value: setpoint }, `scène ${id} · ${origin}`);
          await pause();
        }
        res.applied.push({ device: d.id, name: d.name });
      } catch (err) {
        res.failed.push({ device: d.id, name: d.name, error: (err as Error).message });
      }
    }
    return res;
  }
}

const LIGHT_INTERVAL_MS = 150;

/** Vérifie un réglage de lumière contre ce que l'appareil sait faire, et le borne. */
export function cleanLight(device: { name: string }, caps: LightCaps | undefined, v: LightValue): LightValue {
  if (!caps) throw new CommandError(`${device.name} n'est pas une lumière réglable`, 409);
  if (!v || typeof v !== "object") throw new CommandError("Réglage de lumière invalide");
  const out: LightValue = {};
  if (v.on !== undefined) {
    if (typeof v.on !== "boolean") throw new CommandError("Valeur marche/arrêt invalide");
    out.on = v.on;
  }
  if (v.brightness !== undefined) {
    if (!caps.brightness) throw new CommandError(`${device.name} ne règle pas sa luminosité`, 409);
    if (typeof v.brightness !== "number" || !Number.isFinite(v.brightness)) throw new CommandError("Luminosité invalide");
    out.brightness = Math.min(100, Math.max(1, Math.round(v.brightness)));
  }
  if (v.kelvin !== undefined && v.color !== undefined) throw new CommandError("Choisis un blanc ou une couleur, pas les deux");
  if (v.kelvin !== undefined) {
    if (!caps.kelvin) throw new CommandError(`${device.name} ne règle pas son blanc`, 409);
    if (typeof v.kelvin !== "number" || !Number.isFinite(v.kelvin)) throw new CommandError("Blanc invalide");
    out.kelvin = Math.min(caps.kelvin.max, Math.max(caps.kelvin.min, Math.round(v.kelvin / 10) * 10));
  }
  if (v.color !== undefined) {
    if (!caps.color) throw new CommandError(`${device.name} ne fait pas de couleur`, 409);
    if (typeof v.color !== "string" || !/^#[0-9a-f]{6}$/i.test(v.color)) throw new CommandError("Couleur invalide (attendu : #rrggbb)");
    out.color = v.color.toLowerCase();
  }
  if (Object.keys(out).length === 0) throw new CommandError("Aucun réglage de lumière donné");
  return out;
}
