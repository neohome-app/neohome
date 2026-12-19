import type Database from "better-sqlite3";
import { EventEmitter } from "node:events";
import { stringify } from "yaml";
import { DeviceSchema, type Device, type DeviceKind, type IntegrationId } from "../devices.js";

export interface Room {
  id: string;
  name: string;
  floor: string | null;
  sort: number;
  icon?: string | null;
  color?: string | null;
}

/** Niveau de la maison (sous-sol, rez-de-chaussée, étage…) : un nom, un rang, et ses pièces. */
export interface Floor {
  name: string;
  sort: number;
  rooms: number;
}

export class RegistryError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "RegistryError";
  }
}

export function slugify(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "appareil";
}

/** Noms lisibles des pièces issues du registre YAML d'origine. */
const ROOM_NAMES: Record<string, string> = {
  "chambre-rdc": "Chambre RDC",
  "couloir-rdc": "Couloir RDC",
  entree: "Entrée",
  "sous-sol": "Sous-sol",
};
const roomLabel = (id: string) => ROOM_NAMES[id] ?? id.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());

interface DeviceRow {
  id: string;
  name: string;
  kind: string;
  room: string;
  integration: string;
  external_id: string | null;
  model: string | null;
  critical: number;
  sort: number | null;
  opening?: string | null;
  cover_like?: string | null;
}

export interface NewDevice {
  id?: string;
  name: string;
  kind: DeviceKind;
  room: string;
  integration: IntegrationId;
  externalId: string | null;
  model?: string;
  critical?: boolean;
}

/**
 * Registre des appareils et des pièces, en base. Il remplace le YAML écrit à la main :
 * on ajoute, renomme, déplace ou retire un appareil depuis l'interface.
 * Retirer un appareil le masque mais garde son historique.
 */
export class DeviceRepo extends EventEmitter<{ changed: [] }> {
  private cache: Device[] | null = null;

  constructor(private readonly db: Database.Database) {
    super();
    db.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        floor TEXT,
        sort INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        room TEXT NOT NULL REFERENCES rooms(id),
        integration TEXT NOT NULL,
        external_id TEXT,
        model TEXT,
        critical INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        removed_at INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS devices_external
        ON devices(integration, external_id) WHERE external_id IS NOT NULL AND removed_at IS NULL;
    `);
    // Pièces : icône et couleur (ajoutées après coup).
    const cols = (db.prepare("PRAGMA table_info(rooms)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes("icon")) db.exec("ALTER TABLE rooms ADD COLUMN icon TEXT");
    if (!cols.includes("color")) db.exec("ALTER TABLE rooms ADD COLUMN color TEXT");
    // Rang des cartes d'appareils dans la page de leur pièce (vide tant qu'on ne les a pas rangées).
    const dcols = (db.prepare("PRAGMA table_info(devices)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!dcols.includes("sort")) db.exec("ALTER TABLE devices ADD COLUMN sort INTEGER");
    // Volets : ce qu'ils ferment (porte-fenêtre, fenêtre, petite fenêtre), vide tant qu'on n'a pas choisi.
    if (!dcols.includes("opening")) db.exec("ALTER TABLE devices ADD COLUMN opening TEXT");
    if (!dcols.includes("cover_like")) db.exec("ALTER TABLE devices ADD COLUMN cover_like TEXT");
    // Niveaux : longtemps un simple texte sur chaque pièce, maintenant une liste ordonnée.
    db.exec("CREATE TABLE IF NOT EXISTS floors (name TEXT PRIMARY KEY, sort INTEGER NOT NULL DEFAULT 0)");
    this.adoptFloors();
  }

  /** Tout niveau cité par une pièce existe dans la liste, à la suite des autres (dans l'ordre des pièces). */
  private adoptFloors() {
    const missing = this.db
      .prepare("SELECT floor AS name, MIN(sort) AS first FROM rooms WHERE floor IS NOT NULL AND floor <> '' AND floor NOT IN (SELECT name FROM floors) GROUP BY floor ORDER BY first, floor")
      .all() as Array<{ name: string }>;
    if (!missing.length) return;
    let sort = (this.db.prepare("SELECT COALESCE(MAX(sort), -1) + 1 AS s FROM floors").get() as { s: number }).s;
    const ins = this.db.prepare("INSERT OR IGNORE INTO floors (name, sort) VALUES (?, ?)");
    for (const f of missing) ins.run(f.name, sort++);
  }

  /** Les niveaux dans l'ordre choisi, avec leur nombre de pièces. */
  floors(): Floor[] {
    return this.db
      .prepare("SELECT f.name, f.sort, (SELECT COUNT(*) FROM rooms r WHERE r.floor = f.name) AS rooms FROM floors f ORDER BY f.sort, f.name")
      .all() as Floor[];
  }

  addFloor(name: string): Floor {
    const clean = name.trim();
    if (!clean) throw new RegistryError("Le nom du niveau est vide");
    if (this.floorTaken(clean)) throw new RegistryError(`Le niveau « ${clean} » existe déjà`, 409);
    const sort = (this.db.prepare("SELECT COALESCE(MAX(sort), -1) + 1 AS s FROM floors").get() as { s: number }).s;
    this.db.prepare("INSERT INTO floors (name, sort) VALUES (?, ?)").run(clean, sort);
    this.changed();
    return { name: clean, sort, rooms: 0 };
  }

  /** « Étage » et « étage » sont le même niveau (SQLite ne compare sans casse que l'ASCII). */
  private floorTaken(name: string, except?: string): boolean {
    const key = name.toLocaleLowerCase("fr");
    return this.floors().some((f) => f.name !== except && f.name.toLocaleLowerCase("fr") === key);
  }

  private requireFloor(name: string) {
    if (!this.db.prepare("SELECT 1 FROM floors WHERE name = ?").get(name)) throw new RegistryError(`Niveau inconnu : ${name}`, 404);
  }

  /** Renomme un niveau ; ses pièces suivent. */
  renameFloor(name: string, next: string): void {
    this.requireFloor(name);
    const clean = next.trim();
    if (!clean) throw new RegistryError("Le nom du niveau est vide");
    if (clean === name) return;
    if (this.floorTaken(clean, name)) throw new RegistryError(`Le niveau « ${clean} » existe déjà`, 409);
    this.db.transaction(() => {
      this.db.prepare("UPDATE floors SET name = ? WHERE name = ?").run(clean, name);
      this.db.prepare("UPDATE rooms SET floor = ? WHERE floor = ?").run(clean, name);
    })();
    this.changed();
  }

  removeFloor(name: string): void {
    this.requireFloor(name);
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM rooms WHERE floor = ?").get(name) as { n: number }).n;
    if (n) throw new RegistryError(`Le niveau contient encore ${n} pièce(s) : déplace-les ou supprime-les d'abord`, 409);
    this.db.prepare("DELETE FROM floors WHERE name = ?").run(name);
    this.changed();
  }

  /**
   * Nouvel ordre des niveaux et / ou des pièces : la liste donnée d'abord, le reste à la suite sans changer d'ordre.
   * `devices` : l'ordre des cartes d'appareils d'une pièce (seuls les appareils cités changent de rang).
   */
  reorder(order: { floors?: string[]; rooms?: string[]; devices?: string[] }): void {
    this.db.transaction(() => {
      if (order.devices) {
        const set = this.db.prepare("UPDATE devices SET sort = ? WHERE id = ? AND removed_at IS NULL");
        [...new Set(order.devices)].forEach((id, i) => set.run(i, id));
      }
      if (order.floors) {
        const rest = this.floors().map((f) => f.name).filter((n) => !order.floors!.includes(n));
        const set = this.db.prepare("UPDATE floors SET sort = ? WHERE name = ?");
        [...new Set(order.floors), ...rest].forEach((name, i) => set.run(i, name));
      }
      if (order.rooms) {
        const rest = this.rooms().map((r) => r.id).filter((id) => !order.rooms!.includes(id));
        const set = this.db.prepare("UPDATE rooms SET sort = ? WHERE id = ?");
        [...new Set(order.rooms), ...rest].forEach((id, i) => set.run(i, id));
      }
    })();
    this.changed();
  }

  private changed() {
    this.cache = null;
    this.emit("changed");
  }

  isEmpty(): boolean {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM devices").get() as { n: number }).n === 0;
  }

  /** Migration initiale depuis le YAML : pièces et appareils, dans l'ordre du fichier. */
  importDevices(devices: Device[]): void {
    const now = Date.now();
    const insRoom = this.db.prepare("INSERT OR IGNORE INTO rooms (id, name, floor, sort) VALUES (?, ?, NULL, ?)");
    const insDev = this.db.prepare(
      `INSERT OR IGNORE INTO devices (id, name, kind, room, integration, external_id, model, critical, created_at, updated_at)
       VALUES (@id, @name, @kind, @room, @integration, @externalId, @model, @critical, @now, @now)`,
    );
    this.db.transaction(() => {
      let sort = 0;
      for (const d of devices) {
        insRoom.run(d.room, roomLabel(d.room), sort++);
        insDev.run({
          id: d.id,
          name: d.name,
          kind: d.kind,
          room: d.room,
          integration: d.integration,
          externalId: d.externalId,
          model: d.model ?? null,
          critical: d.critical ? 1 : 0,
          now,
        });
      }
    })();
    this.changed();
  }

  private toDevice(r: DeviceRow): Device {
    return DeviceSchema.parse({
      id: r.id,
      name: r.name,
      kind: r.kind,
      room: r.room,
      integration: r.integration,
      externalId: r.external_id,
      nodeId: null,
      model: r.model ?? undefined,
      critical: r.critical === 1,
      ...(r.sort !== null && r.sort !== undefined ? { sort: r.sort } : {}),
      ...(r.opening === "door" || r.opening === "window" || r.opening === "small" ? { opening: r.opening } : {}),
      ...(r.cover_like ? { coverLike: r.cover_like } : {}),
    });
  }

  list(): Device[] {
    this.cache ??= (
      this.db
        .prepare(
          `SELECT d.* FROM devices d JOIN rooms r ON r.id = d.room
           WHERE d.removed_at IS NULL ORDER BY d.created_at, d.rowid`,
        )
        .all() as DeviceRow[]
    ).map((r) => this.toDevice(r));
    return this.cache;
  }

  get(id: string): Device | undefined {
    return this.list().find((d) => d.id === id);
  }

  rooms(): Array<Room & { devices: number }> {
    return this.db
      .prepare(
        `SELECT r.id, r.name, r.floor, r.sort, r.icon, r.color,
                (SELECT COUNT(*) FROM devices d WHERE d.room = r.id AND d.removed_at IS NULL) AS devices
         FROM rooms r ORDER BY r.sort, r.name`,
      )
      .all() as Array<Room & { devices: number }>;
  }

  private requireRoom(id: string) {
    if (!this.db.prepare("SELECT 1 FROM rooms WHERE id = ?").get(id)) throw new RegistryError(`Pièce inconnue : ${id}`, 404);
  }

  addRoom(name: string, level: string | null = null): Room {
    const floor = level?.trim() || null;
    const clean = name.trim();
    if (!clean) throw new RegistryError("Le nom de la pièce est vide");
    let id = slugify(clean);
    for (let i = 2; this.db.prepare("SELECT 1 FROM rooms WHERE id = ?").get(id); i++) id = `${slugify(clean)}-${i}`;
    const sort = (this.db.prepare("SELECT COALESCE(MAX(sort), -1) + 1 AS s FROM rooms").get() as { s: number }).s;
    this.db.prepare("INSERT INTO rooms (id, name, floor, sort) VALUES (?, ?, ?, ?)").run(id, clean, floor, sort);
    this.adoptFloors();
    this.changed();
    return { id, name: clean, floor, sort };
  }

  updateRoom(id: string, patch: { name?: string; floor?: string | null; sort?: number; icon?: string | null; color?: string | null }): void {
    this.requireRoom(id);
    if (patch.name !== undefined && !patch.name.trim()) throw new RegistryError("Le nom de la pièce est vide");
    if (patch.icon !== undefined) this.db.prepare("UPDATE rooms SET icon = ? WHERE id = ?").run(patch.icon, id);
    if (patch.color !== undefined) this.db.prepare("UPDATE rooms SET color = ? WHERE id = ?").run(patch.color, id);
    this.db
      .prepare("UPDATE rooms SET name = COALESCE(?, name), floor = CASE WHEN ? THEN ? ELSE floor END, sort = COALESCE(?, sort) WHERE id = ?")
      .run(patch.name?.trim() ?? null, patch.floor !== undefined ? 1 : 0, patch.floor?.trim() || null, patch.sort ?? null, id);
    if (patch.floor) this.adoptFloors();
    this.changed();
  }

  removeRoom(id: string): void {
    this.requireRoom(id);
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM devices WHERE room = ? AND removed_at IS NULL").get(id) as { n: number }).n;
    if (n) throw new RegistryError(`La pièce contient encore ${n} appareil(s) : déplace-les d'abord`, 409);
    this.db.prepare("DELETE FROM rooms WHERE id = ? AND NOT EXISTS (SELECT 1 FROM devices WHERE room = ?)").run(id, id);
    this.changed();
  }

  add(input: NewDevice): Device {
    this.requireRoom(input.room);
    if (!input.name.trim()) throw new RegistryError("Le nom de l'appareil est vide");
    if (input.externalId !== null) {
      const dup = this.list().find((d) => d.integration === input.integration && d.externalId === input.externalId);
      if (dup) throw new RegistryError(`Cet appareil est déjà enregistré : « ${dup.name} »`, 409);
    }
    const base = slugify(input.id ?? input.name);
    let id = base;
    for (let i = 2; this.db.prepare("SELECT 1 FROM devices WHERE id = ?").get(id); i++) id = `${base}-${i}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO devices (id, name, kind, room, integration, external_id, model, critical, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name.trim(), input.kind, input.room, input.integration, input.externalId, input.model ?? null, input.critical ? 1 : 0, now, now);
    this.changed();
    return this.get(id)!;
  }

  update(
    id: string,
    patch: { name?: string; room?: string; kind?: DeviceKind; critical?: boolean; model?: string | null; externalId?: string | null; opening?: "door" | "window" | "small" | null; coverLike?: string | null },
  ): Device {
    const d = this.get(id);
    if (!d) throw new RegistryError("Appareil inconnu", 404);
    if (patch.externalId !== undefined && patch.externalId !== null) {
      const dup = this.list().find((o) => o.id !== id && o.integration === d.integration && o.externalId === patch.externalId);
      if (dup) throw new RegistryError(`${patch.externalId} est déjà utilisé par « ${dup.name} »`, 409);
    }
    if (patch.room) this.requireRoom(patch.room);
    if (patch.name !== undefined && !patch.name.trim()) throw new RegistryError("Le nom de l'appareil est vide");
    if (patch.coverLike) {
      const twin = this.get(patch.coverLike);
      if (!twin || twin.kind !== "cover" || twin.id === id) throw new RegistryError("Choisis un autre volet de la maison");
    }
    this.db
      .prepare(
        `UPDATE devices SET name = COALESCE(?, name), room = COALESCE(?, room), kind = COALESCE(?, kind),
           critical = COALESCE(?, critical), model = CASE WHEN ? THEN ? ELSE model END, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.name?.trim() ?? null,
        patch.room ?? null,
        patch.kind ?? null,
        patch.critical === undefined ? null : patch.critical ? 1 : 0,
        patch.model !== undefined ? 1 : 0,
        patch.model ?? null,
        Date.now(),
        id,
      );
    // Rattachement à un autre nœud (après une ré-inclusion).
    if (patch.externalId !== undefined) this.db.prepare("UPDATE devices SET external_id = ? WHERE id = ?").run(patch.externalId, id);
    // Forme d'un volet : null revient à la forme devinée d'après son nom.
    if (patch.opening !== undefined) this.db.prepare("UPDATE devices SET opening = ? WHERE id = ?").run(patch.opening, id);
    if (patch.coverLike !== undefined) this.db.prepare("UPDATE devices SET cover_like = ? WHERE id = ?").run(patch.coverLike, id);
    this.changed();
    return this.get(id)!;
  }

  /** Retire l'appareil du registre ; son historique reste en base. */
  remove(id: string): void {
    if (!this.get(id)) throw new RegistryError("Appareil inconnu", 404);
    this.db.prepare("UPDATE devices SET removed_at = ?, updated_at = ? WHERE id = ?").run(Date.now(), Date.now(), id);
    this.changed();
  }

  /** Export lisible (sauvegarde, relecture), au format du YAML d'origine. */
  toYaml(site: unknown): string {
    const rooms = this.rooms();
    return stringify({
      site,
      rooms: rooms.map((r) => ({ id: r.id, name: r.name, floor: r.floor ?? undefined })),
      devices: this.list().map((d) => ({
        id: d.id,
        name: d.name,
        kind: d.kind,
        room: d.room,
        integration: d.integration,
        externalId: d.externalId,
        model: d.model,
        critical: d.critical || undefined,
        opening: d.opening,
        coverLike: d.coverLike,
      })),
    });
  }
}
