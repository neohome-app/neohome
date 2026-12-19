import { existsSync, readdirSync, readFileSync, statfsSync, statSync } from "node:fs";
import { houseTz } from "../tz.js";
import { dirname, join, resolve } from "node:path";
import type { Device } from "../devices.js";
import type { FuelReport } from "../energy/fuel.js";
import type { Room } from "../registry/repo.js";
import type { Store } from "../store/db.js";

/**
 * Santé de l'installation : un seul endroit qui dit ce qui demande de l'attention,
 * chaque point avec ce qu'il faut faire, en mots simples.
 */

export type HealthLevel = "ok" | "info" | "warn" | "alert";
export type HealthGroup = "appareils" | "liaisons" | "systeme";

export interface HealthItem {
  id: string;
  group: HealthGroup;
  level: HealthLevel;
  title: string;
  detail: string;
  action?: string;
  /** Page de l'interface où agir (ex. « #/reseau »). */
  href?: string;
}

export interface BatteryToChange {
  deviceId: string;
  name: string;
  room: string;
  /** « Batterie » (tête) ou « Pile du capteur ». */
  what: string;
  value: number;
  rechargeable: boolean;
  /** Sous le seuil d'alerte (20 %), sinon à prévoir. */
  urgent: boolean;
}

export interface HealthReport {
  at: number;
  level: HealthLevel;
  /** Nombre de points à regarder (attention + alerte). */
  issues: number;
  summary: string;
  items: HealthItem[];
  /** Piles à changer au prochain passage, de la plus vide à la moins vide. */
  batteries: BatteryToChange[];
  system: { version: string; sha: string | null; startedAt: number; uptimeMs: number; dbBytes: number | null; disk: DiskInfo | null; lastBackupAt: number | null };
}

export interface DiskInfo {
  free: number;
  total: number;
  path: string;
}

export interface HealthDeps {
  store: Store;
  devices: () => Device[];
  rooms: () => Room[];
  now?: () => number;
  version: string;
  sha?: string | null;
  startedAt: number;
  zwaveMode: string;
  /** Lien avec le réseau Z-Wave (Z-Wave JS en direct ou par MQTT), null si sans objet. */
  zwaveConnected?: () => boolean | null;
  weatherEnabled: boolean;
  hasPosition: () => boolean;
  /** Date de la dernière sauvegarde connue. */
  lastBackup: () => { at: number; where: string } | null;
  disk: () => DiskInfo | null;
  dbBytes: () => number | null;
  /** Téléphones abonnés aux alertes. */
  pushCount?: () => number;
  webhookSet?: () => boolean;
  /** Réserve de fioul (absente tant qu'aucun relevé n'est entré). */
  fuel?: () => FuelReport | null;
  /** Pannes de liaison suivies en continu (Z-Wave muet, ordres du chauffage en échec, sondes muettes). */
  watch?: () => HealthItem[];
}

/** Seuil d'alerte des batteries (comme dans l'interface). */
export const BATTERY_ALERT = 20;
/** Piles à prévoir pour le prochain passage. */
export const BATTERY_SOON = 30;
/** Un appareil qui n'a rien envoyé depuis plus longtemps est « muet ». */
export const SILENT_MS = 2 * 3600e3;

const H = 3600e3;
const DAY = 24 * H;
const RANK: Record<HealthLevel, number> = { alert: 3, warn: 2, info: 1, ok: 0 };

export function since(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return "moins d'une minute";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} jours`;
}

export function bytes(b: number): string {
  if (b >= 1e9) return `${(b / 1e9).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Go`;
  if (b >= 1e6) return `${(b / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`;
  return `${Math.max(1, Math.round(b / 1e3))} Ko`;
}

const isDead = (s: unknown) => typeof s === "string" && /dead|mort/i.test(s);
const rechargeable = (d: Device) => /fibaro/i.test(d.model ?? "");

export function healthReport(deps: HealthDeps): HealthReport {
  const now = deps.now?.() ?? Date.now();
  const { store } = deps;
  const roomName = new Map(deps.rooms().map((r) => [r.id, r.name]));
  const items: HealthItem[] = [];
  const batteries: BatteryToChange[] = [];
  const where = (d: Device) => roomName.get(d.room) ?? d.room;

  /* ---------- Appareils ---------- */
  const deadNodes = new Set<number>();
  for (const d of deps.devices()) {
    const rows = store.readingsFor(d.id);
    const r = new Map(rows.map((x) => [x.key, x]));
    const node = d.nodeId !== null ? store.nodeStatus(d.nodeId) : null;
    const dead = isDead(r.get("nodeStatus")?.value) || isDead(node?.status);

    // Piles
    for (const [key, what] of [["battery", "Batterie"], ["sensorBattery", "Pile du capteur"]] as const) {
      const v = r.get(key)?.value;
      if (typeof v !== "number" || v >= BATTERY_SOON) continue;
      const recharge = key === "battery" && rechargeable(d);
      batteries.push({ deviceId: d.id, name: d.name, room: where(d), what, value: v, rechargeable: recharge, urgent: v < BATTERY_ALERT });
      if (v >= BATTERY_ALERT) continue;
      items.push({
        id: `battery:${d.id}:${key}`,
        group: "appareils",
        level: v < 10 ? "alert" : "warn",
        title: `${key === "battery" ? "Batterie faible" : "Pile du capteur faible"} : ${d.name} (${Math.round(v)} %)`,
        detail: `${where(d)}. ${v < 10 ? "Il ne reste presque plus rien : l'appareil peut s'arrêter d'un jour à l'autre." : "Elle tiendra encore un peu, mais pas jusqu'à l'hiver prochain."}`,
        action: recharge ? "Recharge la tête avec un câble USB (une nuit suffit)." : key === "sensorBattery" ? "Change la pile du capteur au prochain passage." : "Change les piles au prochain passage.",
        href: `#/appareils/${d.id}`,
      });
    }

    // Nœud mort
    if (dead) {
      if (d.nodeId !== null) deadNodes.add(d.nodeId);
      items.push({
        id: `dead:${d.id}`,
        group: "appareils",
        level: "alert",
        title: `${d.name} ne répond plus`,
        detail: `${where(d)}. Le réseau Z-Wave le marque « hors service »${node ? ` depuis ${since(now - node.time)}` : ""}.`,
        action: "Vérifie ses piles, puis lance un « ping » dans Réseau. S'il ne revient pas, rapproche-le d'une prise répéteur.",
        href: "#/reseau",
      });
      continue;
    }

    // Appareil muet : seules les vraies mesures comptent (le statut est réécrit à chaque synchro).
    if (d.integration !== "zwave" && d.integration !== "zigbee") continue;
    const measured = rows.filter((x) => x.key !== "nodeStatus");
    if (!measured.length) continue;
    const last = Math.max(...measured.map((x) => x.time));
    if (now - last <= SILENT_MS) continue;
    const charging = r.get("charging")?.value === 12;
    items.push({
      id: `silent:${d.id}`,
      group: "appareils",
      level: now - last > DAY ? "alert" : "warn",
      title: `${d.name} est silencieux depuis ${since(now - last)}`,
      detail: `${where(d)}. ${d.kind === "trv" || d.kind === "thermostat" ? "Une vanne envoie normalement sa température toutes les 10 à 15 minutes." : "Il n'a envoyé aucune valeur depuis."}${charging ? " Il est en charge : c'est peut-être pour ça." : ""}`,
      action: d.nodeId !== null ? `Lance un « ping » sur le nœud ${d.nodeId} dans Réseau. Sans réponse : vérifie les piles ou la portée.` : "Vérifie qu'il est alimenté et à portée.",
      href: d.nodeId !== null ? "#/reseau" : `#/appareils/${d.id}`,
    });
  }

  // Nœuds morts qui n'appartiennent à aucun appareil déclaré.
  for (const id of store.knownNodeIds()) {
    if (deadNodes.has(id) || deps.devices().some((d) => d.nodeId === id)) continue;
    const s = store.nodeStatus(id);
    if (s && isDead(s.status)) {
      items.push({
        id: `dead-node:${id}`,
        group: "appareils",
        level: "warn",
        title: `Nœud Z-Wave ${id} hors service`,
        detail: "Il n'est rattaché à aucun appareil de NeoHome : c'est peut-être un ancien appareil.",
        action: "S'il n'existe plus, retire-le du réseau depuis Réseau (« retirer le nœud »).",
        href: "#/reseau",
      });
    }
  }
  batteries.sort((a, b) => a.value - b.value);

  // Réserve de fioul
  const fuel = deps.fuel?.() ?? null;
  if (fuel?.level) {
    const l = Math.round(fuel.level.liters);
    const when = fuel.dates.reserve ? new Date(fuel.dates.reserve).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: houseTz() }) : null;
    const base = { id: "fuel", group: "appareils" as const, href: "#/energie" };
    if (fuel.status === "reserve") items.push({ ...base, level: "alert", title: `Fioul : réserve atteinte (environ ${l} L)`, detail: "En dessous de la réserve, le brûleur risque d'aspirer les dépôts du fond de la cuve.", action: "Commande du fioul." });
    else if (fuel.status === "soon") items.push({ ...base, level: "warn", title: ((fuel.daysLeft.reserve ?? 0) > 1 ? `Fioul : réserve dans ${fuel.daysLeft.reserve} jours` : `Fioul : réserve dans ${fuel.daysLeft.reserve} jour`), detail: `Environ ${l} L dans la cuve${when ? `, réserve atteinte vers le ${when}` : ""}.`, action: "Pense à commander du fioul." });
    else if (fuel.stale) items.push({ ...base, level: "info", title: `Fioul : pas de relevé de jauge depuis ${since(now - (fuel.lastEntryAt ?? now))}`, detail: `Estimation actuelle : environ ${l} L.`, action: "Relève la jauge dans Chaudière, l'estimation restera juste." });
    else if (fuel.status === "no-rate") items.push({ ...base, level: "info", title: "Fioul : débit du brûleur inconnu", detail: `Dernier relevé : ${Math.round(fuel.level.anchor.liters)} L.`, action: "Fais un autre relevé de jauge après quelques heures de chauffe, ou indique le débit du gicleur." });
    else items.push({ ...base, level: "ok", title: `Fioul : environ ${l} L`, detail: fuel.summary });
  }

  /* ---------- Liaisons ---------- */
  const zc = deps.zwaveConnected?.() ?? null;
  const uptime = now - deps.startedAt;
  const starting = uptime < 2 * 60e3;
  if (deps.zwaveMode !== "none" && zc !== null) {
    const label = deps.zwaveMode === "mqtt" ? "Écoute du réseau Z-Wave (MQTT de Z-Wave JS UI)" : "Lien avec Z-Wave JS";
    items.push(
      zc
        ? { id: "zwave", group: "liaisons", level: "ok", title: `${label} : OK`, detail: "NeoHome reçoit les valeurs des appareils en direct." }
        : {
            id: "zwave",
            group: "liaisons",
            level: starting ? "info" : "alert",
            title: `${label} : coupé`,
            detail: starting ? "NeoHome vient de démarrer, la connexion est en cours." : "NeoHome ne reçoit plus rien en direct des appareils.",
            action: deps.zwaveMode === "mqtt" ? "Vérifie que Z-Wave JS UI et le serveur MQTT tournent sur la machine NeoHome." : "Vérifie que la clé Z-Wave est bien branchée ; si elle l'est, redémarre la machine NeoHome.",
          },
    );
  }

  // Linky (lecture seule des réglages tenus par le service Linky).
  const linkyConfig = store.setting<{ prm?: string } | null>("linky.config", null);
  if (!linkyConfig?.prm) {
    items.push({ id: "linky", group: "liaisons", level: "info", title: "Compteur Linky non relié", detail: "La consommation d'électricité n'est pas suivie.", action: "Relie le compteur dans Électricité (numéro PRM et jeton).", href: "#/electricite" });
  } else {
    const s = store.setting<{ lastAttempt?: number | null; lastOk?: number | null; lastError?: string | null }>("linky.status", {});
    const lastOk = s.lastOk ?? null;
    const failing = Boolean(s.lastError) && (s.lastAttempt ?? 0) >= (lastOk ?? 0);
    if (lastOk === null) {
      items.push({ id: "linky", group: "liaisons", level: failing ? "warn" : "info", title: "Linky : pas encore de relève", detail: failing ? `Dernier essai : ${s.lastError}` : "La première relève arrive le matin, vers 8 h.", action: failing ? "Vérifie le jeton Linky dans Électricité." : undefined, href: "#/electricite" });
    } else if (now - lastOk > 48 * H) {
      items.push({ id: "linky", group: "liaisons", level: "warn", title: `Linky : pas de relève depuis ${since(now - lastOk)}`, detail: failing ? `Dernière erreur : ${s.lastError}` : "Enedis n'a rien renvoyé récemment.", action: "Vérifie le jeton Linky dans Électricité (il expire au bout de quelques années).", href: "#/electricite" });
    } else {
      items.push({ id: "linky", group: "liaisons", level: "ok", title: "Linky : OK", detail: `Dernière relève il y a ${since(now - lastOk)}.` });
    }
  }

  // Météo
  if (deps.weatherEnabled) {
    const f = store.extra<{ fetchedAt?: number }>("forecast");
    const at = f ? (f.value.fetchedAt ?? f.time) : null;
    if (!deps.hasPosition()) {
      items.push({ id: "weather", group: "liaisons", level: "warn", title: "Météo : position inconnue", detail: "Sans la position de la maison, pas de prévisions.", action: "Renseigne la latitude et la longitude dans Réglages.", href: "#/reglages" });
    } else if (at === null) {
      items.push({ id: "weather", group: "liaisons", level: starting ? "info" : "warn", title: "Météo : pas encore de prévisions", detail: starting ? "Premier chargement en cours." : "Open-Meteo n'a pas répondu.", action: starting ? undefined : "Vérifie l'accès à Internet du Pi." });
    } else if (now - at > 2 * H) {
      items.push({ id: "weather", group: "liaisons", level: "warn", title: `Météo : pas de mise à jour depuis ${since(now - at)}`, detail: "Les prévisions affichées sont anciennes.", action: "Vérifie l'accès à Internet du Pi." });
    } else {
      items.push({ id: "weather", group: "liaisons", level: "ok", title: "Météo : OK", detail: `Mise à jour il y a ${since(now - at)}.` });
    }
  }

  // Alertes sur téléphone
  if (deps.pushCount) {
    const n = deps.pushCount();
    if (n === 0 && !deps.webhookSet?.()) {
      items.push({ id: "alerts", group: "liaisons", level: "info", title: "Personne ne reçoit les alertes", detail: "Les alertes restent dans NeoHome : aucun téléphone n'est abonné.", action: "Dans Réglages, active « Recevoir les alertes sur ce téléphone ».", href: "#/reglages" });
    } else {
      items.push({ id: "alerts", group: "liaisons", level: "ok", title: "Alertes : OK", detail: n ? (n > 1 ? `${n} téléphones abonnés.` : "1 téléphone abonné.") : "Envoyées au workflow (webhook)." });
    }
  }

  /* ---------- Système ---------- */
  const backup = deps.lastBackup();
  if (!backup) {
    items.push({ id: "backup", group: "systeme", level: "info", title: "Dernière sauvegarde : inconnue", detail: "NeoHome ne trouve aucune trace de sauvegarde.", action: "Vérifie que la mise à jour automatique (qui sauvegarde avant chaque mise à jour) est installée, ou copie le dossier data ailleurs." });
  } else if (now - backup.at > 8 * DAY) {
    items.push({ id: "backup", group: "systeme", level: "warn", title: `Dernière sauvegarde il y a ${since(now - backup.at)}`, detail: `Dans ${backup.where}. Elle devrait être faite chaque semaine.`, action: "Vérifie la mise à jour automatique du dimanche (systemctl status neohome-update.timer)." });
  } else {
    items.push({ id: "backup", group: "systeme", level: "ok", title: `Dernière sauvegarde il y a ${since(now - backup.at)}`, detail: `Dans ${backup.where}.` });
  }

  const disk = deps.disk();
  if (disk) {
    const pct = disk.total ? (disk.free / disk.total) * 100 : 100;
    const level: HealthLevel = disk.free < 300e6 || pct < 3 ? "alert" : disk.free < 1e9 || pct < 10 ? "warn" : "ok";
    items.push({
      id: "disk",
      group: "systeme",
      level,
      title: `Espace libre : ${bytes(disk.free)} sur ${bytes(disk.total)}`,
      detail: level === "ok" ? "Largement de quoi voir venir." : "Quand le disque est plein, NeoHome ne peut plus rien enregistrer.",
      action: level === "ok" ? undefined : "Fais de la place : vieilles sauvegardes, images Docker inutiles (docker image prune).",
    });
  }

  const db = deps.dbBytes();
  if (db !== null) items.push({ id: "db", group: "systeme", level: db > 2e9 ? "warn" : "ok", title: `Base de données : ${bytes(db)}`, detail: "Tout l'historique des appareils.", action: db > 2e9 ? "Elle devient grosse : pense à vérifier l'espace disque." : undefined });

  items.push({
    id: "version",
    group: "systeme",
    level: uptime < 10 * 60e3 ? "info" : "ok",
    title: `NeoHome ${deps.version}${deps.sha ? ` (${deps.sha.slice(0, 7)})` : ""}`,
    detail: uptime < 10 * 60e3 ? `Vient de redémarrer (il y a ${since(uptime)}).` : `Allumé depuis ${since(uptime)}.`,
  });

  const watched = deps.watch?.() ?? [];
  if (watched.some((w) => w.id === "watch:zwave-silent")) {
    // « Écoute OK » veut seulement dire « connecté » : si rien n'arrive, on ne l'affiche pas.
    const i = items.findIndex((x) => x.id === "zwave" && x.level === "ok");
    if (i >= 0) items.splice(i, 1);
  }
  items.push(...watched);

  /* ---------- Synthèse ---------- */
  const order: HealthGroup[] = ["appareils", "liaisons", "systeme"];
  items.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || RANK[b.level] - RANK[a.level]);
  const issues = items.filter((i) => i.level === "warn" || i.level === "alert").length;
  const level = items.reduce<HealthLevel>((w, i) => (RANK[i.level] > RANK[w] ? i.level : w), "ok");
  return {
    at: now,
    level: level === "info" ? "ok" : level,
    issues,
    summary: issues === 0 ? "Tout va bien" : issues === 1 ? "1 point à regarder" : `${issues} points à regarder`,
    items,
    batteries,
    system: { version: deps.version, sha: deps.sha ?? null, startedAt: deps.startedAt, uptimeMs: uptime, dbBytes: db, disk, lastBackupAt: backup?.at ?? null },
  };
}

/* ---------- Lectures du système (hors tests) ---------- */

/** Espace libre du volume qui contient `path`. */
export function diskInfo(path: string): DiskInfo | null {
  try {
    const s = statfsSync(path);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize, path };
  } catch {
    return null;
  }
}

/**
 * Dernière sauvegarde : le repère `last-backup.json` écrit par deploy/update.sh dans le dossier data,
 * ou l'archive `neohome-*.tgz` la plus récente dans les dossiers de sauvegarde connus.
 */
export function findLastBackup(dataDir: string, backupDirs: string[]): { at: number; where: string } | null {
  let best: { at: number; where: string } | null = null;
  const consider = (at: number, where: string) => {
    if (Number.isFinite(at) && at > 0 && (!best || at > best.at)) best = { at, where };
  };
  try {
    const marker = join(dataDir, "last-backup.json");
    if (existsSync(marker)) {
      const m = JSON.parse(readFileSync(marker, "utf8")) as { at?: number | string; file?: string };
      const at = typeof m.at === "number" ? m.at : Date.parse(String(m.at));
      consider(at, m.file ?? "backups");
    }
  } catch {
    /* repère illisible : on regarde les archives */
  }
  for (const dir of backupDirs) {
    try {
      for (const f of readdirSync(dir)) {
        if (!/^neohome-.*\.(tgz|tar\.gz)$/.test(f)) continue;
        consider(statSync(join(dir, f)).mtimeMs, join(dir, f));
      }
    } catch {
      /* dossier absent */
    }
  }
  return best;
}

/** Dossiers où chercher les sauvegardes, à partir de l'emplacement de la base. */
export function backupDirsFor(dbPath: string, extra?: string): string[] {
  const data = dirname(resolve(dbPath));
  return [...new Set([extra, join(data, "..", "backups"), join(data, "backups"), "/opt/neohome/backups"].filter((x): x is string => Boolean(x)).map((p) => resolve(p)))];
}

/** Version du code : variable GIT_SHA (image Docker) ou dépôt git local. */
export function gitSha(cwd = process.cwd(), env = process.env): string | null {
  if (env.GIT_SHA?.trim()) return env.GIT_SHA.trim();
  try {
    let gitDir = join(cwd, ".git");
    if (statSync(gitDir).isFile()) gitDir = resolve(cwd, readFileSync(gitDir, "utf8").replace(/^gitdir:\s*/, "").trim());
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref:")) return head.slice(0, 40);
    const ref = head.slice(4).trim();
    const commonFile = join(gitDir, "commondir");
    const common = existsSync(commonFile) ? resolve(gitDir, readFileSync(commonFile, "utf8").trim()) : gitDir;
    for (const dir of [gitDir, common]) {
      const f = join(dir, ref);
      if (existsSync(f)) return readFileSync(f, "utf8").trim();
    }
    const packed = readFileSync(join(common, "packed-refs"), "utf8");
    const line = packed.split("\n").find((l) => l.endsWith(` ${ref}`));
    return line ? line.split(" ")[0]! : null;
  } catch {
    return null;
  }
}
