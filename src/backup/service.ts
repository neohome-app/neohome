import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import type { Store } from "../store/db.js";
import { houseTz } from "../tz.js";
import { isGzip, isSqlite, pack, readTree, unpack, type Entry } from "./archive.js";
import { BACKUP_NAME, DESTINATION_LABEL, DestinationConfig, dropboxFinish, dropboxStart, googleDevicePoll, googleDeviceStart, makeDestination, SECRET_FIELDS, type Destination } from "./destinations.js";
import { toDelete } from "./retention.js";

/**
 * Sauvegardes : chaque nuit (et à la demande), une archive complète de l'installation —
 * base NeoHome, configuration, et ce qui est monté dans le dossier « extra » (clés et dossier du
 * réseau Z-Wave, réglages de l'installation) —, chiffrée si une phrase secrète est réglée.
 * Gardée sur la machine (7 jours, 4 semaines, 6 mois) et envoyée vers les destinations choisies
 * (dossier / clé USB, WebDAV, S3, SFTP, Dropbox), toujours chiffrée hors de la machine.
 *
 * Format chiffré « NHB1 » : 4 octets "NHB1" | sel 16 | iv 12 | tag 16 | données AES-256-GCM.
 * Clé = scrypt(phrase, sel). Données : archive .tgz (anciennes sauvegardes : base SQLite seule).
 * Restaurer une machine neuve : `node dist/tools/restore-backup.js fichier dossier [phrase]`
 * (ou NEOHOME_RESTORE=fichier avec install.sh).
 */

export const BackupSettings = z.object({
  enabled: z.boolean().default(true),
  /** Heure de la sauvegarde quotidienne (heure de Paris). */
  at: z.string().regex(/^\d{2}:\d{2}$/).default("03:30"),
  /** Phrase secrète de chiffrement (vide = pas de chiffrement, et aucun envoi hors de la machine). */
  passphrase: z.string().max(200).default(""),
  destinations: z.array(DestinationConfig).max(10).default([]),
});
export type BackupSettings = z.infer<typeof BackupSettings>;

export interface BackupResult {
  at: number;
  file: string;
  bytes: number;
  encrypted: boolean;
  /** Fichiers de l'archive (hors base) : config, clés Z-Wave… */
  extras: string[];
  /** Par destination (id) : « ok » ou le message d'erreur. */
  remote: Record<string, string>;
  /** Fichiers à sauvegarder mais illisibles (droits) : ils manquent dans l'archive. */
  skipped?: string[];
}

const MAGIC = Buffer.from("NHB1");
const MASK = "••••••";

/** Avancement d'une sauvegarde en cours : étape `step` sur `steps`. */
export interface BackupProgress {
  step: number;
  steps: number;
  /** copie de la maison, chiffrement, enregistrement (sans phrase secrète), envoi vers `target`. */
  stage: "copy" | "encrypt" | "save" | "upload";
  target?: string;
  startedAt: number;
}

export function encrypt(data: Buffer, passphrase: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}

export const isEncrypted = (b: Buffer) => b.subarray(0, 4).equals(MAGIC);

export function decrypt(blob: Buffer, passphrase: string): Buffer {
  if (!isEncrypted(blob)) throw new Error("Ce fichier n'est pas une sauvegarde NeoHome chiffrée");
  const salt = blob.subarray(4, 20);
  const iv = blob.subarray(20, 32);
  const tag = blob.subarray(32, 48);
  const key = scryptSync(passphrase, salt, 32);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  try {
    return Buffer.concat([d.update(blob.subarray(48)), d.final()]);
  } catch {
    throw new Error("Phrase secrète incorrecte ou fichier abîmé");
  }
}

/** Contenu d'une sauvegarde (chiffrée ou non, archive ou ancienne base seule). */
export function openBackup(blob: Buffer, passphrase?: string): { db: Buffer; files: Entry[] } {
  let data = blob;
  if (isEncrypted(data)) {
    if (!passphrase) throw new Error("Cette sauvegarde est chiffrée : il faut sa phrase secrète");
    data = decrypt(data, passphrase);
  }
  if (isSqlite(data)) return { db: data, files: [] };
  if (!isGzip(data)) throw new Error("Ce fichier n'est pas une sauvegarde NeoHome");
  const entries = unpack(data);
  const db = entries.find((e) => e.name === "neohome.db");
  if (!db) throw new Error("Archive sans base NeoHome");
  return { db: db.data, files: entries.filter((e) => e !== db) };
}

/** Vérifie qu'une base restaurée s'ouvre, est intègre et ressemble à une base NeoHome. */
function checkDb(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    const ok = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
    if (ok !== "ok") throw new Error(`Base abîmée (${ok})`);
    db.prepare("SELECT key FROM settings LIMIT 1").all();
  } catch (e) {
    throw new Error(`Cette sauvegarde ne contient pas une base NeoHome utilisable : ${(e as Error).message}`);
  } finally {
    db.close();
    for (const ext of ["-wal", "-shm"]) rmSync(path + ext, { force: true });
  }
}

/**
 * Au démarrage, avant d'ouvrir la base : applique une restauration préparée depuis l'interface.
 * L'ancienne base est gardée dans backups/avant-restauration-….db.
 */
export function applyPendingRestore(dbPath: string, now = Date.now()): boolean {
  const pending = join(dirname(dbPath), "restore-pending.db");
  if (!existsSync(pending)) return false;
  const dir = join(dirname(dbPath), "backups");
  mkdirSync(dir, { recursive: true });
  if (existsSync(dbPath)) {
    // Verse le journal WAL dans la base avant de la mettre de côté.
    try {
      const cur = new Database(dbPath);
      cur.pragma("wal_checkpoint(TRUNCATE)");
      cur.close();
    } catch {
      // base illisible : on la garde telle quelle
    }
    copyFileSync(dbPath, join(dir, `avant-restauration-${new Date(now).toISOString().slice(0, 19).replace(/[-:T]/g, "")}-${process.pid}.db`));
  }
  for (const ext of ["-wal", "-shm"]) rmSync(dbPath + ext, { force: true });
  renameSync(pending, dbPath);
  return true;
}

/** Installation par paquet Debian : où vivent les réglages et les réseaux radio. */
export const PACKAGE_ETC = "/etc/neohome";
export const PACKAGE_VAR = "/var/lib/neohome";
/** Les dossiers repris dans chaque sauvegarde, et remis en place par  sudo neohome-setup --restore . */
export const PACKAGE_PARTS = ["etc", "zwave", "zigbee", "matter"] as const;
export type PackagePart = (typeof PACKAGE_PARTS)[number];
export const packagePath = (part: PackagePart, root = "/"): string => join(root, part === "etc" ? PACKAGE_ETC : join(PACKAGE_VAR, part));

/**
 * Sur une installation par paquet (le dossier de la base est /var/lib/neohome/data), ce qui part dans
 * chaque sauvegarde en plus de la base : sans la clé du réseau Zigbee, les clés S0/S2 du Z-Wave et le
 * dossier Matter, une machine neuve devrait réappairer tous les appareils.
 * Ailleurs (Docker, développement) : rien, c'est BACKUP_EXTRA_DIR qui décide.
 */
export function packageSources(dataDir: string, root = "/"): Array<{ name: string; dir: string }> {
  if (dataDir !== join(root, PACKAGE_VAR, "data")) return [];
  return PACKAGE_PARTS.map((name) => ({ name, dir: packagePath(name, root) })).filter((s) => existsSync(s.dir));
}

export interface BackupOptions {
  store: Store;
  /** Dossier de la base (data/) : les sauvegardes vont dans data/backups. */
  dataDir: string;
  /** Fichiers de configuration à inclure (config/devices.yaml…). */
  configFiles?: string[];
  /** Dossier dont tout le contenu part dans l'archive sous extra/ (clés et dossier Z-Wave, .env…). */
  extraDir?: string;
  /**
   * Dossiers de l'installation par paquet, chacun sous extra/<nom>/ : réglages (/etc/neohome), réseau
   * Z-Wave, réseau Zigbee (clé du réseau, appareils appairés), Matter. Voir packageSources().
   */
  extraDirs?: Array<{ name: string; dir: string }>;
  /** Clé de l'app Dropbox proposée par défaut. */
  dropboxAppKey?: string;
  /** Client OAuth Google « TV et appareils à saisie limitée » proposé par défaut (Google Drive). */
  googleClientId?: string;
  googleClientSecret?: string;
  version?: string;
  http?: typeof fetch;
  now?: () => number;
  /** Alerte (notification) quand une sauvegarde ou un envoi échoue. */
  onAlert?: (title: string, message: string) => void;
  /** Fabrique de destinations (tests). */
  destination?: (c: DestinationConfig) => Destination;
  /**
   * Envoi automatique hors de la machine permis (abonnement NeoHome Confort, ou pas de service d'abonnement).
   * Absent : toujours permis. Les destinations déjà réglées avant cette règle continuent toujours.
   */
  envoiPermis?: () => boolean;
}

/** Les sauvegardes envoyées automatiquement hors de la machine font partie de Confort (décision du 21/12/2026). */
export const RESERVE_CONFORT =
  "Les sauvegardes automatiques hors de la machine font partie de NeoHome Confort (Réglages → Abonnement). Sans abonnement, NeoHome garde ses sauvegardes sur la machine : tu peux les télécharger ici et les copier où tu veux, et restaurer reste toujours possible.";
const NON_ENVOYEE = "non envoyée : réservé à NeoHome Confort";

export class BackupService {
  private timer: NodeJS.Timeout | null = null;
  private lastDay = "";
  private running = false;
  private stage: BackupProgress | null = null;
  private dropboxPending = new Map<string, { verifier: string; appKey: string; at: number }>();
  private googlePending = new Map<string, { deviceCode: string; clientId: string; clientSecret: string; until: number; name: string; folder: string }>();
  private readonly store: Store;
  private readonly dataDir: string;
  private readonly now: () => number;

  constructor(private readonly o: BackupOptions) {
    this.store = o.store;
    this.dataDir = o.dataDir;
    this.now = o.now ?? (() => Date.now());
    // Une seule fois : les destinations déjà réglées avant la règle « Confort » gardent leurs envois.
    if (this.store.setting<string[] | null>("backup.avantConfort", null) === null) this.store.setSetting("backup.avantConfort", this.settings().destinations.map((d) => d.id));
  }

  /** L'abonnement permet d'envoyer vers une nouvelle destination. */
  private envoiOk() {
    return !this.o.envoiPermis || this.o.envoiPermis();
  }

  /** Cette destination peut recevoir des envois automatiques. */
  private permis(id: string) {
    return this.envoiOk() || (this.store.setting<string[]>("backup.avantConfort", []) ?? []).includes(id);
  }

  private dest(c: DestinationConfig) {
    return (this.o.destination ?? ((x) => makeDestination(x, this.o.http ?? fetch)))(c);
  }

  /** Réglages, avec reprise des anciens (un WebDAV et un dossier). */
  settings(): BackupSettings {
    const raw = { ...(this.store.setting<Record<string, unknown>>("backup.settings", {}) ?? {}) };
    const dests = Array.isArray(raw.destinations) ? [...(raw.destinations as unknown[])] : [];
    const wd = raw.webdav as { url?: string; user?: string; password?: string } | undefined;
    // Anciennes destinations : on n'y supprime rien (l'historique déjà envoyé reste) tant que l'utilisateur ne l'active pas.
    if (wd?.url) dests.push({ id: "webdav", type: "webdav", name: "WebDAV", url: wd.url, user: wd.user ?? "", password: wd.password ?? "", prune: false });
    if (typeof raw.copyDir === "string" && raw.copyDir) dests.push({ id: "dossier", type: "folder", name: "Dossier", path: raw.copyDir, prune: false });
    delete raw.webdav;
    delete raw.copyDir;
    return BackupSettings.parse({ ...raw, destinations: dests });
  }

  /** Réglages sans les secrets, pour l'interface. */
  publicSettings() {
    const s = this.settings();
    return {
      ...s,
      passphrase: s.passphrase ? MASK : "",
      hasPassphrase: Boolean(s.passphrase),
      dropboxAppKey: this.o.dropboxAppKey ?? "",
      // Sans Confort : l'interface le dit, et propose le téléchargement à la place.
      confort: this.envoiOk(),
      googleDefault: Boolean(this.o.googleClientId),
      destinations: s.destinations.map((d) => {
        const out: Record<string, unknown> = { ...d, label: DESTINATION_LABEL[d.type], reserve: !this.permis(d.id) };
        for (const k of SECRET_FIELDS) if (k in d) out[k] = (d as Record<string, unknown>)[k] ? MASK : "";
        if (d.type === "dropbox" || d.type === "gdrive") out.connected = Boolean(d.refreshToken);
        // La clé ou le client utilisé est celui livré avec NeoHome : l'interface le dit, au lieu d'afficher une valeur technique.
        if (d.type === "dropbox") out.builtin = Boolean(d.appKey) && d.appKey === this.o.dropboxAppKey;
        if (d.type === "gdrive") out.builtin = Boolean(d.clientId) && d.clientId === this.o.googleClientId;
        return out;
      }),
    };
  }

  /** Destination envoyée par l'interface : les secrets masqués reprennent la valeur enregistrée. */
  private unmask(input: unknown, current: DestinationConfig[]): DestinationConfig {
    const raw = { ...(input as Record<string, unknown>) };
    if (raw.type === "sftp" && typeof raw.port === "string") raw.port = Number(raw.port);
    const prev = current.find((d) => d.id === raw.id) as Record<string, unknown> | undefined;
    // Les secrets enregistrés ne repartent que vers la même cible (pas vers une autre adresse saisie depuis).
    const TARGET = ["type", "url", "endpoint", "bucket", "host", "port", "user", "accessKey", "appKey", "clientId"];
    const sameTarget = prev !== undefined && TARGET.every((k) => raw[k] === undefined || prev[k] === undefined || String(raw[k]) === String(prev[k]));
    for (const k of SECRET_FIELDS) if (raw[k] === MASK || raw[k] === undefined) raw[k] = sameTarget ? (prev?.[k] ?? "") : "";
    // L'empreinte SFTP apprise : gardée pour le même serveur, oubliée si l'hôte ou le port change.
    if (raw.type === "sftp") raw.hostKey = prev && prev.host === raw.host && Number(prev.port) === Number(raw.port ?? 22) ? (prev.hostKey ?? "") : "";
    if ((raw.type === "dropbox" || raw.type === "gdrive") && prev && sameTarget && !raw.account) raw.account = prev.account;
    // Dossier Google : son identifiant suit le dossier tant que son nom ne change pas. Renommé dans la fenêtre,
    // on l'oublie : NeoHome retrouvera (ou créera) le dossier de ce nom au prochain envoi.
    if (raw.type === "gdrive") raw.folderId = prev && sameTarget && String(raw.folder ?? prev.folder) === String(prev.folder) ? (prev.folderId ?? "") : "";
    return DestinationConfig.parse(raw);
  }

  save(input: unknown) {
    const cur = this.settings();
    const raw = (input ?? {}) as Record<string, unknown>;
    const passphrase = raw.passphrase === MASK || raw.passphrase === undefined ? cur.passphrase : String(raw.passphrase);
    const destinations = Array.isArray(raw.destinations) ? raw.destinations.map((d) => this.unmask(d, cur.destinations)) : cur.destinations;
    if (destinations.some((d) => d.enabled) && !passphrase) {
      throw new Error("Règle d'abord une phrase secrète : les sauvegardes envoyées hors de la machine sont toujours chiffrées (elles contiennent les clés de ton réseau Z-Wave).");
    }
    // Allumer une nouvelle destination demande Confort ; l'enregistrer éteinte reste possible.
    if (destinations.some((d) => d.enabled && !this.permis(d.id) && !cur.destinations.some((c) => c.id === d.id && c.enabled))) throw new Error(RESERVE_CONFORT);
    const next = BackupSettings.parse({ enabled: raw.enabled ?? cur.enabled, at: raw.at ?? cur.at, passphrase, destinations });
    this.store.setSetting("backup.settings", next);
    return this.publicSettings();
  }

  private dir() {
    const d = join(this.dataDir, "backups");
    mkdirSync(d, { recursive: true });
    return d;
  }

  history(): Array<{ file: string; at: number; bytes: number }> {
    if (!existsSync(join(this.dataDir, "backups"))) return [];
    return readdirSync(this.dir())
      .filter((f) => BACKUP_NAME.test(f))
      .map((f) => {
        const st = statSync(join(this.dir(), f));
        return { file: f, at: st.mtimeMs, bytes: st.size };
      })
      .sort((a, b) => b.file.localeCompare(a.file));
  }

  last(): BackupResult | null {
    return this.store.setting<BackupResult | null>("backup.last", null);
  }

  private stamp() {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", { timeZone: houseTz(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .formatToParts(new Date(this.now()))
        .map((x) => [x.type, x.value]),
    );
    return `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}`;
  }

  /** Copie cohérente de la base, sans le journal brut des messages radio (il peut peser des Go et se reconstitue). */
  private async dbCopy(stamp: string) {
    const tmp = join(this.dir(), `.tmp-${stamp}.db`);
    await this.store.db.backup(tmp);
    const copy = new Database(tmp);
    try {
      copy.exec("DELETE FROM raw_events; VACUUM;");
    } finally {
      copy.close();
    }
    const raw = readFileSync(tmp);
    rmSync(tmp, { force: true });
    return raw;
  }

  /** Date du dernier envoi réussi vers chaque destination encore réglée. */
  sent(): Record<string, number> {
    const all = this.store.setting<Record<string, number>>("backup.sent", {});
    const ids = new Set(this.settings().destinations.map((d) => d.id));
    return Object.fromEntries(Object.entries(all).filter(([id, at]) => ids.has(id) && typeof at === "number"));
  }

  /** Où en est la sauvegarde en cours (null : aucune). L'interface en fait une barre de progression. */
  progress(): BackupProgress | null {
    return this.stage;
  }

  /** Annonce l'étape, puis rend la main un instant : une page qui demande « où en es-tu ? » reçoit sa réponse. */
  private async enter(step: number, steps: number, stage: BackupProgress["stage"], target?: string) {
    this.stage = { step, steps, stage, ...(target ? { target } : {}), startedAt: this.stage?.startedAt ?? this.now() };
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  /** Fait une sauvegarde maintenant : archive, chiffrement, rotation, envois. */
  async run(): Promise<BackupResult> {
    if (this.running) throw Object.assign(new Error("Une sauvegarde est déjà en cours"), { status: 409 });
    this.running = true;
    try {
      const s = this.settings();
      const stamp = this.stamp();
      // Étapes annoncées : la copie, le chiffrement (ou l'enregistrement), puis un envoi par destination active.
      const targets = s.passphrase ? s.destinations.filter((d) => d.enabled && this.permis(d.id)) : [];
      const steps = 2 + targets.length;
      await this.enter(1, steps, "copy");
      const entries: Entry[] = [{ name: "neohome.db", data: await this.dbCopy(stamp) }];
      for (const f of this.o.configFiles ?? []) if (existsSync(f)) entries.push({ name: `config/${basename(f)}`, data: readFileSync(f) });
      const skipped: string[] = [];
      if (this.o.extraDir) entries.push(...readTree(this.o.extraDir, "extra", undefined, skipped));
      for (const src of this.o.extraDirs ?? []) entries.push(...readTree(src.dir, `extra/${src.name}`, undefined, skipped));
      const extras = entries.slice(1).map((e) => e.name);
      entries.unshift({ name: "manifest.json", data: Buffer.from(JSON.stringify({ format: 2, at: this.now(), version: this.o.version ?? null, layout: this.o.extraDirs?.length ? "paquet" : "docker", files: entries.map((e) => e.name) }, null, 2)) });
      const archive = pack(entries);
      const encrypted = Boolean(s.passphrase);
      await this.enter(2, steps, encrypted ? "encrypt" : "save");
      const data = encrypted ? encrypt(archive, s.passphrase) : archive;
      const name = `neohome-${stamp}.${encrypted ? "nhb" : "tgz"}`;
      // Deux sauvegardes dans la même minute (restauration juste après une autre) : on garde la première.
      if (!existsSync(join(this.dir(), name))) writeFileSync(join(this.dir(), name), data);
      // Sur la machine : 7 jours, 4 semaines, 6 mois.
      for (const old of toDelete(this.history().map((h) => h.file))) rmSync(join(this.dir(), old), { force: true });

      const remote: Record<string, string> = {};
      const sentNow: string[] = [];
      const learned: Array<[string, Partial<DestinationConfig>]> = [];
      for (const c of s.destinations.filter((d) => d.enabled)) {
        if (!this.permis(c.id)) {
          remote[c.id] = NON_ENVOYEE;
          continue;
        }
        if (!encrypted) {
          remote[c.id] = "non envoyée : règle une phrase secrète";
          continue;
        }
        const d = this.dest(c);
        await this.enter(3 + targets.indexOf(c), steps, "upload", c.name || DESTINATION_LABEL[c.type]);
        try {
          await d.upload(name, data);
          remote[c.id] = "ok";
          sentNow.push(c.id);
          try {
            if (c.prune) for (const old of toDelete(await d.list())) await d.remove(old);
          } catch {
            // le ménage réessaiera la prochaine fois
          }
        } catch (err) {
          remote[c.id] = (err as Error).message;
        }
        const l = d.learned?.();
        if (l && Object.keys(l).length) learned.push([c.id, l]);
      }
      if (learned.length) this.remember(learned);

      const res: BackupResult = { at: this.now(), file: name, bytes: data.length, encrypted, extras, remote, skipped };
      this.store.setSetting("backup.last", res);
      // Date du dernier envoi réussi, par destination : elle reste vraie quand l'envoi suivant échoue.
      if (sentNow.length) this.store.setSetting("backup.sent", { ...this.sent(), ...Object.fromEntries(sentNow.map((id) => [id, res.at])) });
      // Repère lu par la page Santé.
      writeFileSync(join(this.dataDir, "last-backup.json"), JSON.stringify({ at: res.at, file: `data/backups/${name}` }));
      // Une destination réservée à Confort n'est pas une panne : pas d'alerte chaque nuit.
      const failed = s.destinations.filter((c) => remote[c.id] && remote[c.id] !== "ok" && remote[c.id] !== NON_ENVOYEE);
      if (failed.length) {
        this.o.onAlert?.("Sauvegarde : envoi impossible", `La sauvegarde est faite sur la machine, mais pas sur ${failed.map((c) => `${c.name || DESTINATION_LABEL[c.type]} (${remote[c.id]})`).join(", ")}. Vérifie Réglages → Sauvegardes.`);
      }
      return res;
    } finally {
      this.running = false;
      this.stage = null;
    }
  }

  private remember(learned: Array<[string, Partial<DestinationConfig>]>) {
    const s = this.settings();
    const destinations = s.destinations.map((d) => {
      const l = learned.find(([id]) => id === d.id)?.[1];
      return l ? DestinationConfig.parse({ ...d, ...l }) : d;
    });
    this.store.setSetting("backup.settings", { ...s, destinations });
  }

  /** Teste une destination (telle que saisie dans l'interface, secrets masqués compris). */
  async test(input: unknown) {
    const c = this.unmask(input, this.settings().destinations);
    const d = this.dest(c);
    await d.test();
    const l = d.learned?.();
    if (l && Object.keys(l).length && this.settings().destinations.some((x) => x.id === c.id)) this.remember([[c.id, l]]);
    return { ok: true, ...(l ?? {}) };
  }

  /** Dropbox, étape 1 : l'adresse où l'utilisateur autorise NeoHome, puis copie le code. */
  dropboxStart(id: string, appKey?: string) {
    if (!this.permis(id)) throw new Error(RESERVE_CONFORT);
    const key = (appKey || this.o.dropboxAppKey || "").trim();
    if (!key) throw new Error("Il faut la clé de l'app Dropbox (voir la doc des sauvegardes)");
    const { url, verifier } = dropboxStart(key);
    this.dropboxPending.set(id, { verifier, appKey: key, at: this.now() });
    return { url };
  }

  /** Dropbox, étape 2 : le code copié contre un accès durable ; crée ou met à jour la destination. */
  async dropboxFinish(id: string, code: string, name = "Dropbox", folder = "maison") {
    const p = this.dropboxPending.get(id);
    // Pas de demande en cours pour cette destination : fenêtre rouverte entre-temps, ou NeoHome redémarré (la demande vit en mémoire).
    if (!p) throw new Error("Ce code ne correspond à aucune demande en cours : clique sur « Ouvrir Dropbox », autorise NeoHome, puis colle le nouveau code");
    if (this.now() - p.at > 30 * 60_000) throw new Error("La connexion Dropbox a expiré (30 minutes) : recommence par « Ouvrir Dropbox »");
    const { refreshToken, account } = await dropboxFinish(p.appKey, code, p.verifier, this.o.http ?? fetch);
    this.dropboxPending.delete(id);
    const s = this.settings();
    // Une reconnexion (autre compte, autre clé) garde les choix déjà faits pour cette destination.
    const before = s.destinations.find((d) => d.id === id);
    const dest = DestinationConfig.parse({ id, type: "dropbox", name, enabled: before?.enabled ?? true, prune: before?.prune ?? true, appKey: p.appKey, refreshToken, account, folder });
    const others = s.destinations.filter((d) => d.id !== id);
    this.store.setSetting("backup.settings", { ...s, destinations: [...others, dest] });
    return this.publicSettings();
  }

  /**
   * Google Drive, étape 1 : un code à saisir sur google.com/device. Client OAuth de l'utilisateur,
   * ou celui de l'installation (GOOGLE_DRIVE_CLIENT_ID / _SECRET).
   */
  async googleStart(id: string, opts: { clientId?: string; clientSecret?: string; name?: string; folder?: string } = {}) {
    if (!this.permis(id)) throw new Error(RESERVE_CONFORT);
    let clientId = (opts.clientId ?? "").trim();
    let clientSecret = (opts.clientSecret ?? "").trim();
    // Reconnexion d'une destination existante : l'interface ne connaît pas le code secret (elle n'en a que le masque).
    if (clientSecret === MASK) clientSecret = "";
    const before = this.settings().destinations.find((d) => d.id === id);
    if (clientId && !clientSecret && before?.type === "gdrive" && before.clientId === clientId) clientSecret = before.clientSecret;
    if (clientId && !clientSecret && clientId === this.o.googleClientId) clientSecret = this.o.googleClientSecret ?? "";
    if (!clientId) {
      clientId = (this.o.googleClientId ?? "").trim();
      clientSecret = (this.o.googleClientSecret ?? "").trim();
    }
    if (!clientId || !clientSecret) throw new Error("Il faut un client OAuth Google (identifiant et code secret) : voir l'aide « Créer un client Google »");
    const d = await googleDeviceStart(clientId, this.o.http ?? fetch);
    this.googlePending.set(id, { deviceCode: d.device_code, clientId, clientSecret, until: this.now() + d.expires_in * 1000, name: opts.name || "Google Drive", folder: opts.folder || "NeoHome" });
    return { code: d.user_code, url: d.verification_url, interval: d.interval, expiresIn: d.expires_in };
  }

  /** Google Drive, étape 2 (l'interface rappelle toutes les quelques secondes) : « en attente », ou la destination créée. */
  async googlePoll(id: string) {
    const p = this.googlePending.get(id);
    if (!p || this.now() > p.until) throw new Error("Le code Google a expiré : recommence la connexion");
    const t = await googleDevicePoll(p.clientId, p.clientSecret, p.deviceCode, this.o.http ?? fetch);
    if (!t) return { pending: true as const };
    this.googlePending.delete(id);
    let account = "";
    try {
      const r = await (this.o.http ?? fetch)("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: { authorization: `Bearer ${t.accessToken}` } });
      if (r.ok) account = ((await r.json()) as { user?: { emailAddress?: string } }).user?.emailAddress ?? "";
    } catch {
      // facultatif
    }
    const s = this.settings();
    const before = s.destinations.find((d) => d.id === id);
    const dest = DestinationConfig.parse({ id, type: "gdrive", name: p.name, enabled: before?.enabled ?? true, prune: before?.prune ?? true, clientId: p.clientId, clientSecret: p.clientSecret, refreshToken: t.refreshToken, account, folder: p.folder });
    this.store.setSetting("backup.settings", { ...s, destinations: [...s.destinations.filter((d) => d.id !== id), dest] });
    return { pending: false as const, settings: this.publicSettings() };
  }

  /** Contenu d'une sauvegarde pour la télécharger. */
  read(file: string): Buffer {
    if (!BACKUP_NAME.test(file)) throw Object.assign(new Error("Fichier inconnu"), { status: 404 });
    const p = join(this.dir(), file);
    if (!existsSync(p) || dirname(p) !== this.dir()) throw Object.assign(new Error("Fichier inconnu"), { status: 404 });
    return readFileSync(p);
  }

  /**
   * Prépare la restauration d'une sauvegarde (de la liste, ou envoyée) : vérifiée, puis appliquée
   * au prochain démarrage (applyPendingRestore). L'appelant redémarre NeoHome.
   */
  async restore(src: { file?: string; data?: Buffer; passphrase?: string }) {
    const blob = src.file ? this.read(src.file) : src.data;
    if (!blob?.length) throw Object.assign(new Error("Aucune sauvegarde fournie"), { status: 400 });
    let opened: ReturnType<typeof openBackup>;
    try {
      opened = openBackup(blob, src.passphrase || this.settings().passphrase || undefined);
    } catch (e) {
      throw Object.assign(e as Error, { status: 400 });
    }
    const { db, files } = opened;
    const tmp = join(this.dataDir, "restore-check.db");
    writeFileSync(tmp, db);
    try {
      checkDb(tmp);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw Object.assign(e as Error, { status: 400 });
    }
    // Sécurité : l'état actuel est d'abord sauvegardé.
    try {
      await this.run();
    } catch {
      // une sauvegarde déjà en cours ou un envoi raté ne bloque pas : la base actuelle est de toute façon gardée au démarrage
    }
    renameSync(tmp, join(this.dataDir, "restore-pending.db"));
    return { ok: true, extras: files.map((f) => f.name).filter((n) => n.startsWith("extra/")) };
  }

  start() {
    this.timer = setInterval(() => {
      const s = this.settings();
      if (!s.enabled) return;
      const hhmm = new Intl.DateTimeFormat("fr-FR", { timeZone: houseTz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(this.now()));
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: houseTz() }).format(new Date(this.now()));
      if (hhmm !== s.at || this.lastDay === day) return;
      this.lastDay = day;
      void this.run().catch((e: Error) => this.o.onAlert?.("Sauvegarde impossible", `La sauvegarde de la nuit a échoué : ${e.message}`));
    }, 30_000);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }
}
