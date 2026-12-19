import type { Device } from "../devices.js";
import type { Ingest } from "../ingest.js";
import type { Store } from "../store/db.js";
import { analyze, type BoilerReport, type BoilerThresholds } from "./boiler.js";
import { learnBurnerLaw, type BurnerLaw } from "./burnerLaw.js";

/**
 * Suit la chaudière en continu : relit la conso de sa prise, déduit l'état du brûleur
 * et publie le résultat comme un capteur virtuel « boiler » (utilisable dans les scénarios).
 */
export interface BoilerAlert {
  /** M'alerter si le brûleur n'a pas démarré depuis `hours` heures (prise alimentée). */
  enabled: boolean;
  hours: number;
  /** Seulement si une pièce demande de la chaleur. */
  onlyWhenDemand: boolean;
  /** M'alerter aussi si la chaudière n'a plus de courant. */
  noPower: boolean;
}

export const DEFAULT_ALERT: BoilerAlert = { enabled: true, hours: 2, onlyWhenDemand: true, noPower: true };

/** Réglage du thermostat de la chaudière (aquastat) et depuis quand : la loi du brûleur en dépend. */
export interface Aquastat {
  value: number | null;
  since: number | null;
  log: Array<{ at: number; value: number }>;
}

/** Fenêtre d'apprentissage de la loi du brûleur (au plus). */
export const LAW_DAYS = 30;

export class BoilerService {
  private cache: { at: number; report: BoilerReport } | null = null;
  /** Tête forcée ouverte par la règle de décharge : sa consigne haute n'est pas une demande de chaleur. */
  ignoreDemand: () => string | null = () => null;
  /** Sonde de la pièce de référence (température dedans pour la loi du brûleur). */
  insideRef: () => { deviceId: string; room: string } | null = () => null;
  private lawCache: { at: number; law: (BurnerLaw & { room: string }) | null } | null = null;

  constructor(
    private readonly store: Store,
    private readonly ingest: Ingest,
    private readonly devices: () => Device[],
    private readonly notify?: (title: string, message: string) => void,
  ) {}

  alert(): BoilerAlert {
    return { ...DEFAULT_ALERT, ...this.store.setting<Partial<BoilerAlert>>("boiler.alert", {}) };
  }

  setAlert(a: BoilerAlert) {
    this.store.setSetting("boiler.alert", a);
  }

  /** Alertes réglées par l'utilisateur ; une seule par incident, réarmée quand tout redevient normal. */
  private checkAlerts(r: BoilerReport, now: number) {
    if (!this.notify) return;
    const a = this.alert();
    const sent = this.store.setting<{ noStart?: number; noPower?: number }>("boiler.alertSent", {});
    const save = () => this.store.setSetting("boiler.alertSent", sent);
    const fmt = (ms: number) => {
      const h = Math.floor(ms / 3600e3);
      const m = Math.round((ms % 3600e3) / 60e3);
      return h ? `${h} h${m ? ` ${String(m).padStart(2, "0")}` : ""}` : `${m} min`;
    };
    // Pas de courant
    if (a.noPower && !r.powered && r.watts !== null) {
      if (!sent.noPower) {
        this.notify("Chaudière sans courant", "La prise de la chaudière ne reçoit plus de courant : la chaudière ne peut pas chauffer.");
        sent.noPower = now;
        save();
      }
    } else if (sent.noPower) {
      delete sent.noPower;
      save();
    }
    // Brûleur qui ne démarre pas
    const since = r.lastStartAt ?? now - 864e5;
    const late = a.enabled && r.powered && !r.burnerOn && now - since > a.hours * 3600e3 && (!a.onlyWhenDemand || this.demand(now));
    if (late) {
      if (!sent.noStart) {
        const d = r.lastStartAt ? fmt(now - r.lastStartAt) : "plus de 24 h";
        // Phrases entières, pour que l'appli puisse les traduire.
        this.notify("Brûleur à l'arrêt", a.onlyWhenDemand ? `Le brûleur n'a pas démarré depuis ${d} alors que la maison demande de la chaleur. Vérifie la chaudière (voyant de défaut, fioul ou gaz).` : `Le brûleur n'a pas démarré depuis ${d}. Vérifie la chaudière (voyant de défaut, fioul ou gaz).`);
        sent.noStart = now;
        save();
      }
    } else if (sent.noStart && (r.burnerOn || (r.lastStartAt ?? 0) > sent.noStart)) {
      delete sent.noStart;
      save();
    }
  }

  aquastat(): Aquastat {
    return { value: null, since: null, log: [], ...this.store.setting<Partial<Aquastat>>("boiler.aquastat", {}) };
  }

  /** Nouveau réglage du thermostat de la chaudière : la loi du brûleur repart de cette date. */
  setAquastat(value: number, since = Date.now()): Aquastat {
    const prev = this.aquastat();
    const next: Aquastat = { value, since, log: [...prev.log, { at: since, value }].sort((a, b) => a.at - b.at).slice(-20) };
    this.store.setSetting("boiler.aquastat", next);
    this.lawCache = null;
    return next;
  }

  /**
   * Loi du brûleur apprise depuis le dernier réglage du thermostat de la chaudière (30 jours au plus) :
   * minutes de flamme et allumages par heure pour tenir le confort, selon la température dehors.
   */
  law(now = Date.now(), maxAgeMs = 10 * 60_000): (BurnerLaw & { room: string }) | null {
    if (this.lawCache && now - this.lawCache.at < maxAgeMs && now >= this.lawCache.at) return this.lawCache.law;
    const from = Math.max(now - LAW_DAYS * 864e5, this.aquastat().since ?? 0);
    const series = (id: string, key: string) => {
      const before = this.store.lastPointBefore(id, key, from);
      return [...(before ? [before] : []), ...this.store.historyPoints(id, key, from)];
    };
    const ref = this.insideRef();
    const comfort = this.store.setting<Record<string, number>>("heating.presets", {}).comfort ?? 20;
    let law: (BurnerLaw & { room: string }) | null = null;
    try {
      const l = ref ? learnBurnerLaw({ burner: series("boiler", "burnerOn").map(([t, v]) => [t, v ? 1 : 0]), outside: series("outside", "temperature"), inside: series(ref.deviceId, "temperature"), from, to: now, comfort }) : null;
      law = l && ref ? { ...l, room: ref.room } : null;
    } catch {
      law = null;
    }
    this.lawCache = { at: now, law };
    return law;
  }

  plug(): Device | undefined {
    return this.devices().find((d) => d.kind === "boiler-plug");
  }

  /** Une vanne demande-t-elle de la chaleur ? (température récente sous la consigne) */
  demand(now = Date.now()): boolean {
    const ignored = this.ignoreDemand();
    for (const d of this.devices()) {
      if ((d.kind !== "trv" && d.kind !== "thermostat") || d.id === ignored) continue;
      const r = new Map(this.store.readingsFor(d.id).map((x) => [x.key, x]));
      const t = r.get("temperature");
      const sp = r.get("setpoint");
      const mode = r.get("mode")?.value;
      if (typeof t?.value !== "number" || typeof sp?.value !== "number" || mode === 0) continue;
      if (now - t.time > 6 * 3600e3) continue;
      if (t.value < sp.value - 0.5) return true;
    }
    return false;
  }

  report(maxAgeMs = 20_000, now = Date.now()): BoilerReport | null {
    if (this.cache && now - this.cache.at < maxAgeMs) return this.cache.report;
    const plug = this.plug();
    if (!plug) return null;
    const points = this.store.historyPoints(plug.id, "powerW", now - 14 * 864e5);
    const on = this.store.readingsFor(plug.id).find((r) => r.key === "on")?.value;
    const manual = this.store.setting<BoilerThresholds | null>("boiler.thresholds", null);
    const report = analyze({ points, plugOn: typeof on === "boolean" ? on : null, demand: this.demand(now), now, thresholds: manual ?? undefined });
    this.cache = { at: now, report };
    return report;
  }

  /** Recalcule et publie l'état (capteur virtuel « boiler »). */
  publish(now = Date.now()) {
    const r = this.report(0, now);
    if (!r) return null;
    this.checkAlerts(r, now);
    const put = (key: string, value: unknown) => this.ingest.recordReading("boiler", key, value, now, "neohome");
    const prev = new Map(this.store.readingsFor("boiler").map((x) => [x.key, x.value]));
    // On ne republie que ce qui change, pour ne pas gonfler l'historique.
    for (const [key, value] of Object.entries({ phase: r.phase, burnerOn: r.burnerOn, powered: r.powered, health: r.health, headline: r.headline, detail: r.detail })) {
      if (prev.get(key) !== value) put(key, value);
    }
    return r;
  }
}
