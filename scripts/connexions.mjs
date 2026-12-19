#!/usr/bin/env node
// Écrit connexions.json : les connexions fournies d'office avec NeoHome (client Google Drive, clé Dropbox).
// Lancé par la fabrication du paquet Debian, de l'image Docker et de l'installateur Windows, avec les
// secrets du dépôt GitHub dans l'environnement. Sans secret : pas de fichier, et NeoHome demande à chacun
// son propre client, comme avant.
//
//   GOOGLE_DRIVE_CLIENT_ID=… GOOGLE_DRIVE_CLIENT_SECRET=… DROPBOX_APP_KEY=… node scripts/connexions.mjs [fichier]
//
// N'affiche jamais une valeur : seulement ce qui est fourni ou non.
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), "..", "connexions.json");
const PLAUSIBLE = /^[\w.-]{6,200}$/;
const fail = (m) => {
  console.error(`connexions : ${m}`);
  process.exit(1);
};
const take = (name) => {
  const v = (process.env[name] ?? "").trim();
  if (v && !PLAUSIBLE.test(v)) fail(`${name} a une forme inattendue (espace, guillemet, retour à la ligne ?)`);
  return v;
};

const id = take("GOOGLE_DRIVE_CLIENT_ID");
const secret = take("GOOGLE_DRIVE_CLIENT_SECRET");
const dropbox = take("DROPBOX_APP_KEY");
if (Boolean(id) !== Boolean(secret)) fail("Google : il faut l'identifiant ET le code du client (GOOGLE_DRIVE_CLIENT_ID et GOOGLE_DRIVE_CLIENT_SECRET), ou aucun des deux");
if (id && !id.endsWith(".apps.googleusercontent.com")) fail("GOOGLE_DRIVE_CLIENT_ID devrait finir par .apps.googleusercontent.com");

const data = {};
if (id) Object.assign(data, { googleClientId: id, googleClientSecret: secret });
if (dropbox) data.dropboxAppKey = dropbox;

if (!Object.keys(data).length) {
  rmSync(out, { force: true });
  console.log("connexions : rien de fourni (ni Google Drive, ni Dropbox) — pas de fichier");
} else {
  writeFileSync(out, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`connexions : Google Drive ${id ? "oui" : "non"}, Dropbox ${dropbox ? "oui" : "non"}`);
}
