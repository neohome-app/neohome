export type HeatMode = "off" | "heat" | "eco" | "boost";

export interface Entity {
  key: string;
  label: string;
  category: "primary" | "control" | "sensor" | "diagnostic" | "config" | string;
  enabled: boolean;
  writable: boolean;
  type: string;
  unit?: string;
  min?: number;
  max?: number;
  states?: Record<string, string>;
  value: unknown;
  time: number | null;
}

export interface Device {
  id: string;
  name: string;
  kind: string;
  room: string;
  integration: string;
  externalId: string | null;
  nodeId: number | null;
  model?: string;
  critical: boolean;
  /** Rang de sa carte dans la page de sa pièce, quand on les a rangées à la main. */
  sort?: number;
  status: string | null;
  lastSeen: number | null;
  readings: Record<string, unknown>;
  readingsAt: Record<string, number>;
  /** Variation de la batterie sur la dernière heure (vrais relevés). */
  batteryTrend?: { delta: number; from: number } | null;
  sources: Record<string, string>;
  spark: Array<[number, number]>;
  controls: { setpoint?: { min: number; max: number; step: number }; modes?: HeatMode[]; power?: boolean; light?: { brightness: boolean; kelvin?: { min: number; max: number }; color: boolean }; cover?: { stop: boolean }; pulse?: boolean };
  profile: { id: string; label: string; modeLabels: Partial<Record<HeatMode, string>>; notes: string[]; externalSensor: boolean } | null;
  entities: Entity[];
  /** Volet : forme de l'ouverture, et ce que NeoHome sait de sa course (mesuré, jamais inventé). */
  opening?: CoverShape;
  /** Volet dessiné à la taille de cet autre volet. */
  coverLike?: string;
  cover?: { shape: CoverShape; heightPct?: number; from?: "set" | "like" | "name" | "measured" | "default"; shapeSet: boolean; travelS: number | null; live: boolean; motion: "opening" | "closing" | null };
}

/** Porte-fenêtre, fenêtre, petite fenêtre. */
export type CoverShape = "door" | "window" | "small";

/** Un appareil en un coup d'œil, pour la carte de sa pièce. */
export interface Glance {
  id: string;
  name: string;
  icon: "light" | "plug" | "camera" | "presence" | "sensor" | "heat" | "boiler" | "cover" | "door" | "leak" | "other";
  /** Allumé, quelqu'un, ouvert, en chauffe… ; null quand l'appareil n'a pas d'état de ce genre. */
  on: boolean | null;
  offline: boolean;
  /** Se commande d'un appui depuis la carte. */
  toggle: boolean;
  /** Toujours sous tension par nature (prise de la chaudière) : ne compte pas parmi « ce qui est allumé ». */
  steady?: boolean;
  text: string;
}

export interface Room {
  id: string;
  name: string;
  floor: string | null;
  sort: number;
  icon?: string | null;
  color?: string | null;
  temperature: number | null;
  temperatureAt: number | null;
  setpoint: number | null;
  humidity: number | null;
  heating: boolean;
  valve: number | null;
  devices: number;
  heaters: number;
  issues: Array<{ device: string; name: string; kind: "dead" | "battery" }>;
  stale: boolean;
  glance?: Glance[];
  /** Quelqu'un dans la pièce ; null sans détecteur de présence. */
  presence?: boolean | null;
}

export interface SceneAction {
  target: { type: "all" | "floor" | "room" | "device"; id?: string };
  heat?: { preset?: "frost"; mode?: HeatMode; setpoint?: number };
  power?: boolean;
}
export interface Scene {
  id: string;
  name: string;
  icon: string;
  color: string;
  description: string;
  actions: SceneAction[];
}

export interface BoilerSummary {
  phase: "off" | "standby" | "ignition" | "burn";
  burnerOn: boolean;
  health: "ok" | "short-cycling" | "no-heat" | "ignition-failures" | "off" | "unknown";
  headline: string;
  detail: string;
  watts: number | null;
  plugOn: boolean | null;
  since: number | null;
  today: { cycles: number; burnMinutes: number; avgCycleMinutes: number; failedIgnitions: number };
  lastHour: { cycles: number; burnMinutes: number; dutyPct: number; starts: number[] };
  /** Du courant arrive à la chaudière. */
  powered: boolean;
  verdict: string;
  lastStartAt: number | null;
  consumption: { idleW: number | null; activeW: number | null };
  plugId: string | null;
}

export interface Notification {
  at: number;
  title: string;
  message: string;
  source: string;
  level: string;
  read?: boolean;
  /** Où l'alerte est partie : téléphones abonnés, téléphones joints, webhook. */
  delivery?: { subscribed: number; phones: number; failed: number; webhook?: boolean };
}

export interface HomeData {
  site: { name: string; latitude?: number; longitude?: number; elevation?: number; address?: string; heating?: "fioul" | "gaz" | "pac" | "electrique" | "bois" | "autre" };
  /** La maison a un plan 3D (fichier house3d.json sur son serveur). */
  house3d?: boolean;
  now: number;
  outside: { temperature: number; humidity: number | null; apparent: number | null; code: number; isDay?: boolean; at: number } | null;
  today: { tmin: number; tmax: number; code: number; precipProb: number | null; sunrise: number | null; sunset: number | null } | null;
  boiler: BoilerSummary | null;
  indoor: number | null;
  /** Les niveaux de la maison, dans l'ordre choisi (les pièces arrivent déjà rangées). */
  floors?: string[];
  rooms: Room[];
  scenes: Scene[];
  lastScene: { id: string; at: number } | null;
  notifications: { unread: number; latest: Notification[] };
  control: { enabled: boolean; zwave: string };
}

export type Role = "admin" | "member" | "guest" | "tablet";
export type Scope = "admin" | "member" | "guest";

export interface AuthUser {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  scope: Scope;
  rooms: string[];
  bounds: { min: number; max: number };
  validFrom: number | null;
  validTo: number | null;
}

export interface AuthInfo {
  mode: "builtin" | "proxy";
  loggedIn: boolean;
  setupDone: boolean;
  /** Mode builtin sans aucun compte : il faut créer l'administrateur. */
  needsAdmin: boolean;
  /** Ancien mot de passe unique à donner pour créer l'administrateur. */
  legacyPassword: boolean;
  site: string;
  user: AuthUser | null;
  error: string | null;
}

export interface UserView {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  scope: Scope;
  status: "invited" | "active" | "expired" | "revoked";
  createdAt: number;
  lastLoginAt: number | null;
  validFrom: number | null;
  validTo: number | null;
  rooms: string[];
  bounds: { min: number; max: number };
  linkExpiresAt: number | null;
}

/** Vue d'un invité (ou d'une tablette « invité ») : ses pièces seulement. */
export interface GuestHomeData {
  guest: true;
  site: { name: string };
  now: number;
  outside: { temperature: number | null; code: number | null; isDay: boolean } | null;
  rooms: Array<{
    id: string;
    name: string;
    icon: string | null;
    temperature: number | null;
    temperatureAt: number | null;
    humidity: number | null;
    heating: boolean;
    setpoint: number | null;
    preset: "comfort" | "eco" | "night" | "frost" | null;
    override: { until: number; setpoint: number | null; preset: string | null } | null;
  }>;
  bounds: { min: number; max: number };
  presets: { comfort: number; eco: number } | null;
  validFrom: number | null;
  validTo: number | null;
  control: boolean;
}

export type HealthLevel = "ok" | "info" | "warn" | "alert";
export interface HealthItem {
  id: string;
  group: "appareils" | "liaisons" | "systeme";
  level: HealthLevel;
  title: string;
  detail: string;
  action?: string;
  href?: string;
}
export interface HealthReport {
  at: number;
  level: HealthLevel;
  issues: number;
  summary: string;
  items: HealthItem[];
  batteries: Array<{ deviceId: string; name: string; room: string; what: string; value: number; rechargeable: boolean; urgent: boolean }>;
  system: { version: string; sha: string | null; startedAt: number; uptimeMs: number; dbBytes: number | null; disk: { free: number; total: number } | null; lastBackupAt: number | null };
}

/** Réserve de fioul (GET /api/fuel). */
export interface FuelReading {
  id: string;
  at: number;
  liters: number;
  kind: "reading" | "refill";
  note?: string;
}
export interface FuelReport {
  now: number;
  status: "empty" | "no-rate" | "ok" | "soon" | "reserve";
  summary: string;
  level: { liters: number; pct: number | null; anchor: FuelReading; burnHoursSince: number } | null;
  rate: { value: number | null; source: "learned" | "override" | "none"; learned: { value: number; from: number; to: number; liters: number; hours: number } | null };
  perDay: { d3: number | null; d7: number | null };
  daysLeft: { reserve: number | null; empty: number | null };
  dates: { reserve: number | null; empty: number | null };
  weather: {
    used: boolean;
    k: number | null;
    indoorC: number | null;
    days: number;
    forecastDays: number;
    note: string;
    /** Modèle de chauffe : heures de brûleur = base + k × degrés-heures (dedans − marge − dehors lissé). */
    model?: {
      base: number;
      hoursPerDegreeHour: number;
      litersPerDegreeDay: number;
      margin: number;
      storage: number;
      tauHours: number | null;
      r2: number;
      windows: number;
      spread: number;
      confidence: number;
      normalsDays: number;
      mode: string;
    } | null;
  };
  series: { estimate: Array<[number, number]>; projection: Array<[number, number]> };
  daily: Array<{ day: string; burnHours: number; liters: number | null }>;
  readings: FuelReading[];
  settings: { capacity: number | null; reserve: number; alertDays: number; rateOverride: number | null };
  lastEntryAt: number | null;
  stale: boolean;
  burnerSince: number | null;
  alert: { sentAt: number | null };
}

/** Page « Avancé » d'un appareil : blocs et lignes composés par le serveur. */
export interface AdvancedRow {
  label: string;
  value: string;
  time?: number;
  detail?: string;
  mono?: boolean;
}
export interface AdvancedSection {
  id: string;
  title: string;
  note?: string;
  /** Libellés bruts (clé d'une valeur, caractéristique…) : ni traduits, ni mis en forme. */
  raw?: boolean;
  rows: AdvancedRow[];
}
export interface AdvancedView {
  device: string;
  name: string;
  at: number;
  sections: AdvancedSection[];
  /** La fiche en texte, pour « Copier pour le support ». */
  text: string;
}
