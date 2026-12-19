import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Connexions fournies d'office avec NeoHome : le client Google et la clé Dropbox de Neovation,
 * pour que personne n'ait à créer les siens avant de brancher une sauvegarde.
 *
 * Elles vivent dans `connexions.json`, à côté de `VERSION`, écrit à la fabrication du paquet, de l'image
 * et de l'installateur (scripts/connexions.mjs, à partir des secrets du dépôt). Rien dans le code source.
 * Un réglage de l'installation (GOOGLE_DRIVE_CLIENT_ID…, DROPBOX_APP_KEY) passe toujours devant.
 */
export interface BuiltinConnections {
  googleClientId?: string;
  googleClientSecret?: string;
  dropboxAppKey?: string;
}

/** Nom du fichier, dans le dossier de l'appli. */
export const BUILTIN_FILE = "connexions.json";

/** Une valeur plausible : pas d'espace, pas de guillemet, une longueur raisonnable. */
const PLAUSIBLE = /^[\w.-]{6,200}$/;
const clean = (v: unknown): string | undefined => (typeof v === "string" && PLAUSIBLE.test(v.trim()) ? v.trim() : undefined);

/** Ce que dit un contenu de connexions.json. Tout ce qui est absent ou bizarre est ignoré, sans erreur. */
export function parseBuiltin(json: string): BuiltinConnections {
  let raw: Record<string, unknown>;
  try {
    const v = JSON.parse(json) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    raw = v as Record<string, unknown>;
  } catch {
    return {};
  }
  const out: BuiltinConnections = {};
  const id = clean(raw.googleClientId);
  const secret = clean(raw.googleClientSecret);
  // Google : l'identifiant ne sert à rien sans son code, et l'inverse.
  if (id && secret) {
    out.googleClientId = id;
    out.googleClientSecret = secret;
  }
  const dropbox = clean(raw.dropboxAppKey);
  if (dropbox) out.dropboxAppKey = dropbox;
  return out;
}

/** Les connexions livrées avec cette installation (rien sur un poste de développement). */
export function builtinConnections(appDir: string | URL, read: (p: string | URL) => string = (p) => readFileSync(p, "utf8")): BuiltinConnections {
  try {
    return parseBuiltin(read(typeof appDir === "string" ? join(appDir, BUILTIN_FILE) : new URL(BUILTIN_FILE, appDir)));
  } catch {
    return {};
  }
}
