/**
 * Mises à jour automatiques, la nuit — une option, éteinte par défaut.
 *
 * Rien de nouveau côté droits : en mode « automatique », NeoHome dépose vers 4 h la même demande que le
 * bouton « Mettre à jour ». C'est le service système (neohome-update, root) qui installe, vérifie que le
 * nouveau NeoHome répond, et revient à la version précédente sinon. Sans `sudo neohome-setup --maj`, il
 * n'y a personne pour prendre la demande : le mode automatique ne fait alors rien.
 *
 * Après une mise à jour automatique, une notification dit ce qui s'est passé : personne n'était devant l'écran.
 *
 * En mode « à la main », personne ne va regarder ses réglages pour savoir s'il y a du neuf (demande de
 * 16/12) : NeoHome l'annonce lui-même, une fois par version, par une notification (téléphone,
 * page Alertes). L'appli web montre en plus un message à l'administrateur (voir UpdateNotice.svelte).
 */
import type { UpdateCheck, UpdateStatus } from "./update.js";

export type UpdateMode = "manual" | "auto";

/** Heure de la maison où l'on regarde s'il y a du neuf : après la sauvegarde de 3 h 30, avant le lever. */
export const AUTO_UPDATE_HOUR = 4;

/** En mode « à la main », on regarde s'il y a du neuf au plus toutes les six heures… */
export const ANNOUNCE_EVERY_MS = 6 * 60 * 60 * 1000;
/** … et seulement de jour, heure de la maison : pas de notification à 3 h du matin pour une mise à jour. */
export const ANNOUNCE_HOURS = { from: 8, to: 21 } as const;

const K = { mode: "update.mode", day: "update.autoDay", at: "update.autoAt", to: "update.autoTo", told: "update.autoTold", announced: "update.announced", checkedAt: "update.announceCheckedAt" } as const;

export function updateMode(v: unknown): UpdateMode {
  return v === "auto" ? "auto" : "manual";
}

export interface AutoUpdateDeps {
  getSetting: (key: string) => unknown;
  setSetting: (key: string, value: unknown) => void;
  now: () => number;
  /** Fuseau de la maison (« Europe/Paris »). */
  tz: () => string;
  /** Y a-t-il une version plus récente sur le rayon ? (lecture seule) */
  check: () => Promise<UpdateCheck>;
  /** État écrit par le service de mise à jour. */
  status: () => UpdateStatus;
  /** Le service système prend-il les demandes ? (`sudo neohome-setup --maj` fait) */
  canApply: () => boolean;
  /** Dépose la demande de mise à jour (le fichier que systemd surveille). */
  request: (to: string | null) => void;
  notify: (n: { title: string; message: string; level: "info" | "alert" }) => void;
  audit?: (what: string, detail: string) => void;
}

export type AutoTick = "off" | "wait" | "already" | "inactive" | "none" | "skipped" | "started";
export type Announce = "auto" | "wait" | "none" | "already" | "told";

const short = (v: string | undefined | null) => (v ? (v.split(".").pop() ?? v) : "?");

export class AutoUpdate {
  constructor(private deps: AutoUpdateDeps) {}

  mode(): UpdateMode {
    return updateMode(this.deps.getSetting(K.mode));
  }

  setMode(mode: UpdateMode) {
    this.deps.setSetting(K.mode, mode);
  }

  /** Heure (0–23) et jour (AAAA-MM-JJ) à l'horloge de la maison. */
  private local(): { hour: number; day: string } {
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: this.deps.tz(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(this.deps.now()));
    const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
    return { hour: Number(get("hour")), day: `${get("year")}-${get("month")}-${get("day")}` };
  }

  /**
   * À appeler régulièrement (toutes les 10 minutes). Une seule tentative par nuit ; un dépôt injoignable
   * ne compte pas comme une tentative (on réessaie dans l'heure).
   */
  async tick(): Promise<AutoTick> {
    this.report();
    if (this.mode() !== "auto") {
      await this.announce();
      return "off";
    }
    const { hour, day } = this.local();
    if (hour !== AUTO_UPDATE_HOUR) return "wait";
    if (this.deps.getSetting(K.day) === day) return "already";
    const done = () => this.deps.setSetting(K.day, day);
    if (!this.deps.canApply()) {
      done();
      return "inactive";
    }
    const status = this.deps.status();
    if (status.phase === "updating" || status.phase === "checking") return "wait";
    const check = await this.deps.check();
    if (check.error) return "wait";
    if (!check.updateAvailable) {
      done();
      return "none";
    }
    // Cette version a déjà été essayée et n'a pas démarré : on ne la retente pas chaque nuit.
    if ((status.phase === "rolledback" || status.phase === "failed") && status.to && status.to === check.latest) {
      done();
      return "skipped";
    }
    done();
    this.deps.setSetting(K.at, this.deps.now());
    this.deps.setSetting(K.to, check.latest);
    this.deps.request(check.latest);
    this.deps.audit?.("Mise à jour automatique lancée", `${check.current} → ${check.latest ?? "dernière version"}`);
    return "started";
  }

  /**
   * Mode « à la main » : annonce une version disponible, une seule fois par version. De jour, et sans
   * relire le dépôt à chaque passage. En mode automatique, rien : l'installation de la nuit s'annonce elle-même.
   */
  async announce(): Promise<Announce> {
    if (this.mode() === "auto") return "auto";
    const now = this.deps.now();
    const { hour } = this.local();
    if (hour < ANNOUNCE_HOURS.from || hour >= ANNOUNCE_HOURS.to) return "wait";
    const last = this.deps.getSetting(K.checkedAt);
    if (typeof last === "number" && now - last < ANNOUNCE_EVERY_MS && now >= last) return "wait";
    const status = this.deps.status();
    if (status.phase === "updating" || status.phase === "checking") return "wait";
    const check = await this.deps.check();
    // Dépôt injoignable : on réessaie dans une heure, pas dans six.
    this.deps.setSetting(K.checkedAt, check.error ? now - ANNOUNCE_EVERY_MS + 60 * 60 * 1000 : now);
    if (check.error || !check.updateAvailable || !check.latest) return "none";
    if (this.deps.getSetting(K.announced) === check.latest) return "already";
    const how = this.deps.canApply() ? "Pour l'installer : Réglages → Système → Mettre à jour." : "Pour l'installer, sur la machine : sudo apt update && sudo apt install --only-upgrade neohome";
    this.deps.notify({ level: "info", title: "Mise à jour de NeoHome disponible", message: `La version ${short(check.latest)} est prête. ${how}` });
    this.deps.setSetting(K.announced, check.latest);
    return "told";
  }

  /** Dit une fois, par notification, comment s'est finie la dernière mise à jour automatique. */
  report() {
    const at = this.deps.getSetting(K.at);
    if (typeof at !== "number" || this.deps.getSetting(K.told) === at) return;
    const s = this.deps.status();
    // Le service date à la seconde : une seconde de marge.
    if ((s.at ?? 0) + 999 < at) return;
    if (s.phase === "ok") this.deps.notify({ level: "info", title: "NeoHome s'est mis à jour", message: `Version ${short(s.to)} installée cette nuit, tout répond.` });
    else if (s.phase === "rolledback") this.deps.notify({ level: "alert", title: "Mise à jour automatique annulée", message: `La version ${short(s.to)} n'a pas démarré : NeoHome est revenu à la version précédente. Elle ne sera pas retentée.` });
    else if (s.phase === "failed") this.deps.notify({ level: "alert", title: "Mise à jour automatique en échec", message: s.message ?? "La mise à jour de cette nuit a échoué." });
    else return;
    this.deps.setSetting(K.told, at);
  }
}
