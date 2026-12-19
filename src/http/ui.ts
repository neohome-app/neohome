import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Quelle interface ce serveur sert-il ? Le fichier d'entrée de l'appli web porte un nom unique à chaque
 * fabrication (« /assets/index-XXXX.js ») : c'est sa signature.
 *
 * Une page restée ouverte pendant une mise à jour garde l'ancienne interface en mémoire, avec ses anciens
 * libellés, devant un serveur neuf. Elle compare donc sa propre signature à celle-ci (GET /api/ui) et se
 * recharge quand elles diffèrent (web/src/lib/freshness.ts et freshness.svelte.ts).
 */
export function uiEntryOf(html: string): string | null {
  return /<script\b[^>]*\bsrc="(\/assets\/index-[\w.-]+\.js)"/.exec(html)?.[1] ?? null;
}

/** La signature de l'interface servie depuis `webDir` ; null s'il n'y en a pas (ou pas lisible). */
export function uiEntry(webDir: string | undefined, read: (p: string) => string = (p) => readFileSync(p, "utf8")): string | null {
  if (!webDir) return null;
  try {
    return uiEntryOf(read(join(webDir, "index.html")));
  } catch {
    return null;
  }
}
