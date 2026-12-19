import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * Archive de sauvegarde : un tar (format ustar) compressé en gzip, sans dépendance.
 * Contenu : neohome.db, manifest.json, config/…, extra/… (clés et dossier Z-Wave, réglages de l'installation).
 */

export interface Entry {
  name: string;
  data: Buffer;
  mode?: number;
  mtime?: number;
}

const BLOCK = 512;

function header(name: string, size: number, mode: number, mtime: number): Buffer {
  const h = Buffer.alloc(BLOCK, 0);
  let n = name;
  let prefix = "";
  if (Buffer.byteLength(n) > 100) {
    // ustar : préfixe (155) + nom (100), coupés sur un « / ».
    let at = -1;
    for (let i = n.indexOf("/"); i >= 0; i = n.indexOf("/", i + 1)) {
      if (Buffer.byteLength(n.slice(0, i)) <= 155 && Buffer.byteLength(n.slice(i + 1)) <= 100) {
        at = i;
        break;
      }
    }
    if (at < 0) throw new Error(`Nom trop long pour l'archive : ${name}`);
    prefix = n.slice(0, at);
    n = n.slice(at + 1);
  }
  h.write(n, 0, 100, "utf8");
  h.write(`${(mode & 0o7777).toString(8).padStart(7, "0")}\0`, 100, 8, "ascii");
  h.write("0000000\0", 108, 8, "ascii"); // uid
  h.write("0000000\0", 116, 8, "ascii"); // gid
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  h.write(`${Math.floor(mtime / 1000).toString(8).padStart(11, "0")}\0`, 136, 12, "ascii");
  h.write("        ", 148, 8, "ascii"); // somme de contrôle, calculée ensuite
  h.write("0", 156, 1, "ascii"); // fichier ordinaire
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  h.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return h;
}

export function pack(entries: Entry[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    parts.push(header(e.name, e.data.length, e.mode ?? 0o644, e.mtime ?? Date.now()), e.data);
    const pad = (BLOCK - (e.data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return gzipSync(Buffer.concat(parts), { level: 6 });
}

const str = (b: Buffer, start: number, len: number) => {
  const s = b.subarray(start, start + len);
  const z = s.indexOf(0);
  return (z >= 0 ? s.subarray(0, z) : s).toString("utf8");
};

export function unpack(gz: Buffer): Entry[] {
  const tar = gunzipSync(gz);
  const out: Entry[] = [];
  for (let off = 0; off + BLOCK <= tar.length; ) {
    const h = tar.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) break;
    const name = [str(h, 345, 155), str(h, 0, 100)].filter(Boolean).join("/");
    const size = parseInt(str(h, 124, 12).trim() || "0", 8);
    const mode = parseInt(str(h, 100, 8).trim() || "644", 8);
    const type = String.fromCharCode(h[156] ?? 48);
    const start = off + BLOCK;
    if (type === "0" || type === "\0") out.push({ name, data: Buffer.from(tar.subarray(start, start + size)), mode });
    off = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  return out;
}

export const isGzip = (b: Buffer) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
export const isSqlite = (b: Buffer) => b.subarray(0, 15).toString() === "SQLite format 3";

/** Fichiers d'un dossier (récursif), en noms relatifs avec « / ». Ignore les journaux et les très gros fichiers. */
export function readTree(root: string, under: string, maxBytes = 200 * 1024 * 1024, skipped: string[] = []): Entry[] {
  if (!existsSync(root)) return [];
  const out: Entry[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      // Journaux (ceux de Z-Wave JS UI peuvent peser lourd) : inutiles pour restaurer.
      if (st.isDirectory()) {
        if (!/^(logs?|cache|node_modules)$/i.test(name)) walk(p);
      } else if (st.isFile() && st.size <= maxBytes && !/\.log(\.\d+)?(\.gz)?$/i.test(name)) {
        try {
          out.push({ name: `${under}/${relative(root, p).split(sep).join("/")}`, data: readFileSync(p), mode: st.mode, mtime: st.mtimeMs });
        } catch {
          // illisible (droits) : signalé, pour ne pas croire les clés Z-Wave sauvegardées
          skipped.push(`${under}/${relative(root, p).split(sep).join("/")}`);
        }
      }
    }
  };
  if (statSync(root).isDirectory()) walk(root);
  return out;
}
