import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { ZwaveValue } from "../zwave/parse.js";

export interface StoredValue {
  nodeId: number;
  commandClass: number;
  endpoint: number;
  property: string;
  propertyKey: string;
  value: unknown;
  time: number;
}

export interface EntityRow {
  deviceId?: string;
  key: string;
  label: string;
  category: string;
  enabled: boolean;
  writable: boolean;
  type: string;
  unit?: string;
  min?: number;
  max?: number;
  states?: Record<string, string>;
  ref: unknown;
}

function toEntity(r: Record<string, unknown>): EntityRow {
  return {
    deviceId: r.device_id as string,
    key: r.key as string,
    label: r.label as string,
    category: r.category as string,
    enabled: r.enabled === 1,
    writable: r.writable === 1,
    type: r.type as string,
    unit: (r.unit as string | null) ?? undefined,
    min: (r.min as number | null) ?? undefined,
    max: (r.max as number | null) ?? undefined,
    states: r.states_json ? (JSON.parse(r.states_json as string) as Record<string, string>) : undefined,
    ref: JSON.parse(r.ref_json as string),
  };
}

export interface RawEvent {
  id: number;
  receivedAt: number;
  topic: string;
  payload: string;
  retained: boolean;
}

/**
 * Persistance locale :
 *  - `raw_events` : journal brut de tout ce qui passe sur MQTT (rétention limitée),
 *    indispensable tant qu'on découvre le format exact des topics ;
 *  - `zwave_state` : dernière valeur connue par (nœud, CC, endpoint, propriété).
 */
export class Store {
  readonly db: Database.Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 10000");
    this.migrate();
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS raw_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        received_at INTEGER NOT NULL,
        topic TEXT NOT NULL,
        payload TEXT NOT NULL,
        retained INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS raw_events_received_at ON raw_events(received_at);
      CREATE INDEX IF NOT EXISTS raw_events_topic ON raw_events(topic);

      CREATE TABLE IF NOT EXISTS zwave_state (
        node_id INTEGER NOT NULL,
        command_class INTEGER NOT NULL,
        endpoint INTEGER NOT NULL,
        property TEXT NOT NULL,
        property_key TEXT NOT NULL DEFAULT '',
        value_json TEXT NOT NULL,
        time INTEGER NOT NULL,
        PRIMARY KEY (node_id, command_class, endpoint, property, property_key)
      );

      CREATE TABLE IF NOT EXISTS node_status (
        node_id INTEGER PRIMARY KEY,
        status TEXT NOT NULL,
        time INTEGER NOT NULL
      );

      -- Dernière lecture « métier » par appareil, toutes sources confondues
      -- (zwave, zigbee, wifi…). La plus récente gagne.
      CREATE TABLE IF NOT EXISTS readings (
        device_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        time INTEGER NOT NULL,
        source TEXT NOT NULL,
        PRIMARY KEY (device_id, key)
      );

      -- Historique des valeurs numériques (températures, consignes, piles…).
      CREATE TABLE IF NOT EXISTS history (
        device_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value REAL NOT NULL,
        time INTEGER NOT NULL,
        PRIMARY KEY (device_id, key, time)
      );

      -- Journal de chaque ordre envoyé à un appareil.
      CREATE TABLE IF NOT EXISTS commands (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        device_id TEXT NOT NULL,
        action TEXT NOT NULL,
        value_json TEXT NOT NULL,
        backend TEXT NOT NULL,
        origin TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS commands_at ON commands(at);

      -- Entités d'un appareil : chaque information ou commande qu'il expose,
      -- découverte automatiquement, que l'utilisateur garde ou masque.
      CREATE TABLE IF NOT EXISTS entities (
        device_id TEXT NOT NULL,
        key TEXT NOT NULL,
        label TEXT NOT NULL,
        category TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        writable INTEGER NOT NULL DEFAULT 0,
        type TEXT NOT NULL DEFAULT 'any',
        unit TEXT,
        min REAL,
        max REAL,
        states_json TEXT,
        ref_json TEXT NOT NULL,
        sort INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (device_id, key)
      );

      -- Scènes (ambiances) : une liste de cibles (pièce, étage, appareil) et de réglages.
      CREATE TABLE IF NOT EXISTS scenes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT 'sparkles',
        color TEXT NOT NULL DEFAULT '#6E56CF',
        description TEXT NOT NULL DEFAULT '',
        actions_json TEXT NOT NULL,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- Scénarios : déclencheur → conditions → actions.
      CREATE TABLE IF NOT EXISTS automations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        definition_json TEXT NOT NULL,
        last_run_at INTEGER,
        last_status TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS automation_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        automation_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        detail TEXT
      );
      CREATE INDEX IF NOT EXISTS automation_runs_at ON automation_runs(automation_id, at);

      -- Réglages de l'installation (nom, position, notifications, compte…).
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      -- Valeurs annexes (météo, Linky) indexées par clé.
      CREATE TABLE IF NOT EXISTS extras (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        time INTEGER NOT NULL
      );

      -- Téléphones et navigateurs abonnés aux alertes (Web Push).
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        label TEXT,
        user_agent TEXT,
        created_at INTEGER NOT NULL,
        last_ok_at INTEGER,
        last_error TEXT
      );

      -- Comptes (mode builtin) : personnes et tablettes murales.
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        status TEXT NOT NULL,
        password_hash TEXT,
        created_at INTEGER NOT NULL,
        last_login_at INTEGER,
        valid_from INTEGER,
        valid_to INTEGER,
        rooms_json TEXT,
        min_temp REAL,
        max_temp REAL,
        tablet_scope TEXT
      );

      -- Sessions ouvertes : seule l'empreinte SHA-256 du jeton est gardée.
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_seen_at INTEGER,
        user_agent TEXT
      );
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

      -- Liens à usage unique : invitation, nouveau mot de passe, tablette.
      CREATE TABLE IF NOT EXISTS user_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        purpose TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );

      -- Journal des comptes (invitations, révocations, connexions refusées), affiché dans l'activité.
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        why TEXT NOT NULL
      );
    `);
    // Alertes sur téléphone : rattachées au compte qui s'est abonné (supprimées s'il est révoqué).
    const pushCols = this.db.prepare("PRAGMA table_info(push_subscriptions)").all() as Array<{ name: string }>;
    if (!pushCols.some((c) => c.name === "user_id")) this.db.exec("ALTER TABLE push_subscriptions ADD COLUMN user_id TEXT");
  }

  /** Enregistre une lecture si elle est plus récente que celle connue. Renvoie true si elle a été prise. */
  upsertReading(deviceId: string, key: string, value: unknown, time: number, source: string): boolean {
    const changes = this.db
      .prepare(
        `INSERT INTO readings (device_id, key, value_json, time, source) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(device_id, key) DO UPDATE SET
           value_json = excluded.value_json, time = excluded.time, source = excluded.source
         WHERE excluded.time > readings.time
            OR (excluded.time = readings.time AND excluded.value_json <> readings.value_json)`,
      )
      .run(deviceId, key, JSON.stringify(value), time, source).changes;
    const numeric = typeof value === "boolean" ? (value ? 1 : 0) : value;
    if (typeof numeric === "number" && Number.isFinite(numeric)) {
      this.db.prepare("INSERT OR IGNORE INTO history (device_id, key, value, time) VALUES (?, ?, ?, ?)").run(deviceId, key, numeric, time);
    }
    return changes > 0;
  }

  /** Écrit des points d'historique en remplaçant ceux de même date (données corrigées a posteriori, ex. Enedis). */
  upsertHistory(deviceId: string, key: string, points: Array<[number, number]>): number {
    const stmt = this.db.prepare("INSERT OR REPLACE INTO history (device_id, key, value, time) VALUES (?, ?, ?, ?)");
    const run = this.db.transaction((pts: Array<[number, number]>) => {
      for (const [t, v] of pts) stmt.run(deviceId, key, v, t);
      return pts.length;
    });
    return run(points);
  }

  /** Ajoute des points d'historique en une transaction (doublons ignorés). Renvoie le nombre ajouté. */
  insertHistory(deviceId: string, key: string, points: Array<[number, number]>): number {
    const stmt = this.db.prepare("INSERT OR IGNORE INTO history (device_id, key, value, time) VALUES (?, ?, ?, ?)");
    const run = this.db.transaction((pts: Array<[number, number]>) => {
      let n = 0;
      for (const [t, v] of pts) n += stmt.run(deviceId, key, v, t).changes;
      return n;
    });
    return run(points);
  }

  readingsFor(deviceId: string): Array<{ key: string; value: unknown; time: number; source: string }> {
    const rows = this.db
      .prepare("SELECT key, value_json, time, source FROM readings WHERE device_id = ?")
      .all(deviceId) as Array<{ key: string; value_json: string; time: number; source: string }>;
    return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value_json), time: r.time, source: r.source }));
  }

  historyPoints(deviceId: string, key: string, since: number): Array<[number, number]> {
    const rows = this.db
      .prepare("SELECT time, value FROM history WHERE device_id = ? AND key = ? AND time >= ? ORDER BY time")
      .all(deviceId, key, since) as Array<{ time: number; value: number }>;
    return rows.map((r) => [r.time, r.value]);
  }

  /** Dernière valeur connue avant `before`, pour démarrer une courbe proprement. */
  lastPointBefore(deviceId: string, key: string, before: number): [number, number] | null {
    const row = this.db
      .prepare("SELECT time, value FROM history WHERE device_id = ? AND key = ? AND time < ? ORDER BY time DESC LIMIT 1")
      .get(deviceId, key, before) as { time: number; value: number } | undefined;
    return row ? [row.time, row.value] : null;
  }

  logCommand(c: { deviceId: string; action: string; value: unknown; backend: string; origin: string; status: "ok" | "error" | "refused"; error?: string }): number {
    return Number(
      this.db
        .prepare("INSERT INTO commands (at, device_id, action, value_json, backend, origin, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(Date.now(), c.deviceId, c.action, JSON.stringify(c.value ?? null), c.backend, c.origin, c.status, c.error ?? null).lastInsertRowid,
    );
  }

  recentCommands(limit = 50): Array<{ id: number; at: number; deviceId: string; action: string; value: unknown; backend: string; origin: string; status: string; error: string | null }> {
    const rows = this.db.prepare("SELECT * FROM commands ORDER BY id DESC LIMIT ?").all(limit) as Array<{
      id: number; at: number; device_id: string; action: string; value_json: string; backend: string; origin: string; status: string; error: string | null;
    }>;
    return rows.map((r) => ({ id: r.id, at: r.at, deviceId: r.device_id, action: r.action, value: JSON.parse(r.value_json), backend: r.backend, origin: r.origin, status: r.status, error: r.error }));
  }

  /* ---------- Réglages ---------- */

  setting<T>(key: string, fallback: T): T {
    const r = this.db.prepare("SELECT value_json FROM settings WHERE key = ?").get(key) as { value_json: string } | undefined;
    return r ? (JSON.parse(r.value_json) as T) : fallback;
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare("INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json")
      .run(key, JSON.stringify(value));
  }

  /* ---------- Entités ---------- */

  entities(deviceId: string): EntityRow[] {
    const rows = this.db.prepare("SELECT * FROM entities WHERE device_id = ? ORDER BY sort, key").all(deviceId) as Array<Record<string, unknown>>;
    return rows.map(toEntity);
  }

  allEntities(): EntityRow[] {
    return (this.db.prepare("SELECT * FROM entities ORDER BY device_id, sort").all() as Array<Record<string, unknown>>).map(toEntity);
  }

  /** Remplace les entités découvertes, en gardant les choix déjà faits par l'utilisateur. */
  saveEntities(deviceId: string, specs: EntityRow[], keepChoices = true): void {
    const prev = new Map(this.entities(deviceId).map((e) => [e.key, e]));
    const ins = this.db.prepare(
      `INSERT INTO entities (device_id, key, label, category, enabled, writable, type, unit, min, max, states_json, ref_json, sort)
       VALUES (@deviceId, @key, @label, @category, @enabled, @writable, @type, @unit, @min, @max, @states, @ref, @sort)
       ON CONFLICT(device_id, key) DO UPDATE SET label = excluded.label, category = excluded.category, enabled = excluded.enabled,
         writable = excluded.writable, type = excluded.type, unit = excluded.unit, min = excluded.min, max = excluded.max,
         states_json = excluded.states_json, ref_json = excluded.ref_json, sort = excluded.sort`,
    );
    this.db.transaction(() => {
      specs.forEach((e, i) => {
        const old = keepChoices ? prev.get(e.key) : undefined;
        ins.run({
          deviceId,
          key: e.key,
          label: e.label,
          category: e.category,
          enabled: (old ? old.enabled : e.enabled) ? 1 : 0,
          writable: e.writable ? 1 : 0,
          type: e.type,
          unit: e.unit ?? null,
          min: e.min ?? null,
          max: e.max ?? null,
          states: e.states ? JSON.stringify(e.states) : null,
          ref: JSON.stringify(e.ref),
          sort: i,
        });
      });
    })();
  }

  setEntityEnabled(deviceId: string, key: string, enabled: boolean): boolean {
    return this.db.prepare("UPDATE entities SET enabled = ? WHERE device_id = ? AND key = ?").run(enabled ? 1 : 0, deviceId, key).changes > 0;
  }

  /** Efface toutes les données d'un appareil (entités, lectures, historique). */
  deleteDeviceData(deviceId: string): void {
    this.db.transaction(() => {
      for (const t of ["entities", "readings", "history"]) this.db.prepare(`DELETE FROM ${t} WHERE device_id = ?`).run(deviceId);
    })();
  }

  extra<T = unknown>(key: string): { value: T; time: number } | null {
    const r = this.db.prepare("SELECT value_json, time FROM extras WHERE key = ?").get(key) as { value_json: string; time: number } | undefined;
    return r ? { value: JSON.parse(r.value_json) as T, time: r.time } : null;
  }

  setExtra(key: string, value: unknown, time: number): void {
    this.db
      .prepare(
        `INSERT INTO extras (key, value_json, time) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, time = excluded.time`,
      )
      .run(key, JSON.stringify(value), time);
  }

  extras(): Record<string, { value: unknown; time: number }> {
    const rows = this.db.prepare("SELECT key, value_json, time FROM extras").all() as Array<{
      key: string;
      value_json: string;
      time: number;
    }>;
    return Object.fromEntries(rows.map((r) => [r.key, { value: JSON.parse(r.value_json), time: r.time }]));
  }

  recordRaw(topic: string, payload: string, retained: boolean, receivedAt = Date.now()): void {
    this.db
      .prepare("INSERT INTO raw_events (received_at, topic, payload, retained) VALUES (?, ?, ?, ?)")
      .run(receivedAt, topic, payload, retained ? 1 : 0);
  }

  /**
   * Range un message « photo » : un état complet que son émetteur renvoie sans arrêt (la liste des appareils
   * du pont Zigbee, 40 Ko à chaque fois). On n'en garde que la dernière copie par sujet : les empiler n'apprend
   * rien et faisait grossir la base de plusieurs Mo par jour (maison d'essai, déc. 2026 : 737 copies de la même liste).
   */
  recordRawLatest(topic: string, payload: string, retained: boolean, receivedAt = Date.now()): void {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM raw_events WHERE topic = ?").run(topic);
      this.recordRaw(topic, payload, retained, receivedAt);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  upsertValue(v: ZwaveValue): void {
    if (v.nodeId === null || v.commandClass === null) return;
    this.db
      .prepare(
        `INSERT INTO zwave_state (node_id, command_class, endpoint, property, property_key, value_json, time)
         VALUES (@nodeId, @cc, @endpoint, @property, @propertyKey, @value, @time)
         ON CONFLICT(node_id, command_class, endpoint, property, property_key)
         DO UPDATE SET value_json = excluded.value_json, time = excluded.time
         WHERE excluded.time >= zwave_state.time`,
      )
      .run({
        nodeId: v.nodeId,
        cc: v.commandClass,
        endpoint: v.endpoint,
        property: v.property,
        propertyKey: v.propertyKey ?? "",
        value: JSON.stringify(v.value ?? null),
        time: v.time,
      });
  }

  upsertNodeStatus(nodeId: number, status: unknown, time: number): void {
    this.db
      .prepare(
        `INSERT INTO node_status (node_id, status, time) VALUES (?, ?, ?)
         ON CONFLICT(node_id) DO UPDATE SET status = excluded.status, time = excluded.time`,
      )
      .run(nodeId, String(status), time);
  }

  valuesForNode(nodeId: number): StoredValue[] {
    const rows = this.db
      .prepare(
        `SELECT node_id, command_class, endpoint, property, property_key, value_json, time
         FROM zwave_state WHERE node_id = ? ORDER BY command_class, endpoint, property`,
      )
      .all(nodeId) as Array<{
      node_id: number;
      command_class: number;
      endpoint: number;
      property: string;
      property_key: string;
      value_json: string;
      time: number;
    }>;
    return rows.map((r) => ({
      nodeId: r.node_id,
      commandClass: r.command_class,
      endpoint: r.endpoint,
      property: r.property,
      propertyKey: r.property_key,
      value: JSON.parse(r.value_json),
      time: r.time,
    }));
  }

  nodeStatus(nodeId: number): { status: string; time: number } | null {
    const row = this.db.prepare("SELECT status, time FROM node_status WHERE node_id = ?").get(nodeId) as
      | { status: string; time: number }
      | undefined;
    return row ?? null;
  }

  /** Un nœud qui a quitté le réseau Z-Wave : on oublie son état et ses dernières valeurs (les appareils ne sont pas touchés). */
  forgetNode(nodeId: number): void {
    this.db.prepare("DELETE FROM node_status WHERE node_id = ?").run(nodeId);
    this.db.prepare("DELETE FROM zwave_state WHERE node_id = ?").run(nodeId);
  }

  knownNodeIds(): number[] {
    const rows = this.db
      .prepare("SELECT DISTINCT node_id FROM zwave_state UNION SELECT node_id FROM node_status ORDER BY 1")
      .all() as Array<{ node_id: number }>;
    return rows.map((r) => r.node_id);
  }

  /** Topics vus, avec compteur et dernier passage : sert à cartographier la passerelle. */
  topicSummary(limit = 500): Array<{ topic: string; count: number; lastSeen: number; lastPayload: string }> {
    return this.db
      .prepare(
        `SELECT topic, COUNT(*) AS count, MAX(received_at) AS lastSeen,
                (SELECT payload FROM raw_events r2 WHERE r2.topic = r.topic ORDER BY id DESC LIMIT 1) AS lastPayload
         FROM raw_events r GROUP BY topic ORDER BY topic LIMIT ?`,
      )
      .all(limit) as Array<{ topic: string; count: number; lastSeen: number; lastPayload: string }>;
  }

  recentRaw(limit = 100): RawEvent[] {
    const rows = this.db
      .prepare("SELECT id, received_at, topic, payload, retained FROM raw_events ORDER BY id DESC LIMIT ?")
      .all(limit) as Array<{ id: number; received_at: number; topic: string; payload: string; retained: number }>;
    return rows.map((r) => ({
      id: r.id,
      receivedAt: r.received_at,
      topic: r.topic,
      payload: r.payload,
      retained: r.retained === 1,
    }));
  }

  purgeRaw(olderThanMs: number): number {
    return this.db.prepare("DELETE FROM raw_events WHERE received_at < ?").run(Date.now() - olderThanMs).changes;
  }

  close(): void {
    this.db.close();
  }
}
