/**
 * Restaure une sauvegarde NeoHome sur une machine (neuve ou réinstallée), NeoHome arrêté.
 *
 *   Docker :  node dist/tools/restore-backup.js <sauvegarde> <dossier d'installation> ["phrase secrète"]
 *   Paquet :  node dist/tools/restore-backup.js <sauvegarde> --paquet            (lancé par  sudo neohome-setup --restore )
 *
 * La phrase secrète se donne de préférence dans NEOHOME_RESTORE_PASS : un argument se lit dans la liste des processus.
 *
 * Docker : écrit <dossier>/data/neohome.db, et remet les fichiers du dossier « extra » :
 *          extra/env/.env → <dossier>/.env, extra/zwave/… → <dossier>/zwave/…, etc. Utilisé par install.sh.
 * Paquet : écrit /var/lib/neohome/data/neohome.db, extra/etc/… → /etc/neohome/…, et extra/zwave, extra/zigbee,
 *          extra/matter → /var/lib/neohome/…. Les droits sont remis par neohome-setup.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openBackup, PACKAGE_PARTS, PACKAGE_VAR, packagePath, type PackagePart } from "../backup.js";

export interface RestoreReport {
  /** Fichiers remis en place (chemins complets). */
  written: string[];
  /** Fichiers de l'archive laissés de côté : ils viennent d'une installation d'un autre type. */
  ignored: string[];
}

/** Écrit `data` dans `dir/rel`, sans jamais sortir de `dir` (un nom d'archive ne choisit pas où il atterrit). */
function writeUnder(dir: string, rel: string, data: Buffer, mode: number | undefined, report: RestoreReport) {
  const p = resolve(dir, rel);
  const r = relative(resolve(dir), p);
  if (!r || r.startsWith("..") || isAbsolute(r)) throw new Error(`Chemin refusé dans l'archive : ${rel}`);
  mkdirSync(dirname(p), { recursive: true });
  // Écriture à côté puis renommage : jamais de fichier à moitié écrit.
  writeFileSync(`${p}.restore-tmp`, data, mode ? { mode: mode & 0o777 } : undefined);
  renameSync(`${p}.restore-tmp`, p);
  report.written.push(p);
}

/** D'où vient l'archive : « paquet » ou « docker » (les anciennes archives, sans cette mention, sont des archives Docker). */
function layoutOf(files: Array<{ name: string; data: Buffer }>): string {
  try {
    const m = files.find((f) => f.name === "manifest.json");
    return (m ? (JSON.parse(m.data.toString("utf8")) as { layout?: string }).layout : undefined) ?? "docker";
  } catch {
    return "docker";
  }
}

/** Installation Docker : tout sous un même dossier. */
export function restoreDocker(blob: Buffer, dir: string, pass?: string): RestoreReport {
  const { db, files } = openBackup(blob, pass);
  const report: RestoreReport = { written: [], ignored: [] };
  // Un ancien journal WAL serait rejoué sur la base restaurée : on l'efface.
  for (const ext of ["-wal", "-shm"]) rmSync(join(dir, "data", `neohome.db${ext}`), { force: true });
  writeUnder(dir, "data/neohome.db", db, undefined, report);
  for (const f of files) {
    if (!f.name.startsWith("extra/")) continue;
    const rel = f.name.slice("extra/".length);
    // Les réglages de l'installation (.env, .env.zwave…) sont montés sous extra/env/ : ils reviennent à la racine.
    writeUnder(dir, rel.startsWith("env/") ? rel.slice("env/".length) : rel, f.data, f.mode, report);
  }
  return report;
}

/** Installation par paquet : /etc/neohome et /var/lib/neohome (`root` : pour les essais). */
export function restorePackage(blob: Buffer, pass?: string, root = "/"): RestoreReport {
  const { db, files } = openBackup(blob, pass);
  const report: RestoreReport = { written: [], ignored: [] };
  const data = join(root, PACKAGE_VAR, "data");
  for (const ext of ["-wal", "-shm"]) rmSync(join(data, `neohome.db${ext}`), { force: true });
  writeUnder(data, "neohome.db", db, undefined, report);
  // Une sauvegarde faite par une installation Docker range ses dossiers autrement (extra/zwave y est celui de
  // Z-Wave JS UI, les clés sont dans extra/env) : on ne pose rien au hasard, on le signale.
  const samePackaging = layoutOf(files) === "paquet";
  for (const f of files) {
    if (!f.name.startsWith("extra/")) continue;
    const [part, ...rest] = f.name.slice("extra/".length).split("/");
    if (!samePackaging || !rest.length || !(PACKAGE_PARTS as readonly string[]).includes(part!)) {
      report.ignored.push(f.name);
      continue;
    }
    writeUnder(packagePath(part as PackagePart, root), rest.join("/"), f.data, f.mode, report);
  }
  return report;
}

function main() {
  const [file, target, arg] = process.argv.slice(2);
  if (!file || !target) {
    console.error('Usage : node dist/tools/restore-backup.js sauvegarde (dossier-installation | --paquet) ["phrase secrète"]');
    process.exit(1);
  }
  const pass = process.env.NEOHOME_RESTORE_PASS || arg || undefined;
  try {
    const blob = readFileSync(file);
    const report = target === "--paquet" ? restorePackage(blob, pass) : restoreDocker(blob, target, pass);
    console.log(`Restauration ${target === "--paquet" ? "de l'installation" : `dans ${target}`} : ${report.written.length} fichiers remis en place.`);
    if (report.ignored.length) {
      console.log(`${report.ignored.length} fichiers laissés de côté : cette sauvegarde vient d'une installation Docker, qui range ses réglages et son réseau Z-Wave autrement (par exemple ${report.ignored[0]}). La base, elle, est reprise.`);
    }
    console.log("Terminé.");
  } catch (e) {
    console.error(`Restauration impossible : ${(e as Error).message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
