import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_FILE, builtinConnections, parseBuiltin } from "../src/builtin.js";

const ID = "123456789012-abcdefghij.apps.googleusercontent.com";
const SECRET = "GOCSPX-essai_Secret-0123";

describe("connexions fournies d'office : lecture", () => {
  it("lit le client Google et la clé Dropbox", () => {
    expect(parseBuiltin(JSON.stringify({ googleClientId: ID, googleClientSecret: SECRET, dropboxAppKey: "abc123def456" }))).toEqual({
      googleClientId: ID,
      googleClientSecret: SECRET,
      dropboxAppKey: "abc123def456",
    });
  });

  it("Google : l'identifiant sans son code (ou l'inverse) ne compte pas", () => {
    expect(parseBuiltin(JSON.stringify({ googleClientId: ID }))).toEqual({});
    expect(parseBuiltin(JSON.stringify({ googleClientSecret: SECRET, dropboxAppKey: "abc123def456" }))).toEqual({ dropboxAppKey: "abc123def456" });
  });

  it("ignore ce qui est vide, bizarre ou illisible, sans erreur", () => {
    expect(parseBuiltin("")).toEqual({});
    expect(parseBuiltin("pas du json")).toEqual({});
    expect(parseBuiltin("[]")).toEqual({});
    expect(parseBuiltin("null")).toEqual({});
    expect(parseBuiltin(JSON.stringify({ googleClientId: "", googleClientSecret: "", dropboxAppKey: "" }))).toEqual({});
    expect(parseBuiltin(JSON.stringify({ googleClientId: `${ID} `, googleClientSecret: 'a"b c\nd', dropboxAppKey: 42 }))).toEqual({});
  });

  it("pas de fichier (poste de développement, dépôt sans secrets) : rien, sans erreur", () => {
    expect(builtinConnections(mkdtempSync(join(tmpdir(), "nh-conn-")))).toEqual({});
    expect(
      builtinConnections("/opt/neohome/app", () => {
        throw new Error("ENOENT");
      }),
    ).toEqual({});
  });

  it("cherche connexions.json dans le dossier de l'appli, donné comme chemin ou comme URL", () => {
    const seen: string[] = [];
    const read = (p: string | URL) => (seen.push(String(p)), JSON.stringify({ dropboxAppKey: "abc123def456" }));
    expect(builtinConnections("/opt/neohome/app", read)).toEqual({ dropboxAppKey: "abc123def456" });
    expect(builtinConnections(new URL("file:///opt/neohome/app/"), read)).toEqual({ dropboxAppKey: "abc123def456" });
    expect(seen).toEqual(["/opt/neohome/app/connexions.json", "file:///opt/neohome/app/connexions.json"]);
  });
});

describe("connexions fournies d'office : fabrication (scripts/connexions.mjs)", () => {
  const script = join(__dirname, "..", "scripts", "connexions.mjs");
  const run = (env: Record<string, string>, file: string) =>
    execFileSync(process.execPath, [script, file], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  it("ce que la fabrication écrit est ce que l'appli relit", () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-conn-"));
    const out = run({ GOOGLE_DRIVE_CLIENT_ID: ID, GOOGLE_DRIVE_CLIENT_SECRET: SECRET, DROPBOX_APP_KEY: "abc123def456" }, join(dir, BUILTIN_FILE));
    expect(builtinConnections(dir)).toEqual({ googleClientId: ID, googleClientSecret: SECRET, dropboxAppKey: "abc123def456" });
    // Le journal de fabrication dit ce qui est fourni, jamais les valeurs.
    expect(out).toContain("Google Drive oui, Dropbox oui");
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(ID);
  });

  it("Google seul, ou Dropbox seul", () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-conn-"));
    run({ GOOGLE_DRIVE_CLIENT_ID: ID, GOOGLE_DRIVE_CLIENT_SECRET: SECRET }, join(dir, BUILTIN_FILE));
    expect(builtinConnections(dir)).toEqual({ googleClientId: ID, googleClientSecret: SECRET });
    run({ DROPBOX_APP_KEY: "abc123def456" }, join(dir, BUILTIN_FILE));
    expect(builtinConnections(dir)).toEqual({ dropboxAppKey: "abc123def456" });
  });

  it("aucun secret : pas de fichier, et un ancien fichier disparaît (pas de vieille valeur embarquée par mégarde)", () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-conn-"));
    const file = join(dir, BUILTIN_FILE);
    writeFileSync(file, JSON.stringify({ dropboxAppKey: "vieille-valeur" }));
    // Un secret absent arrive comme une variable vide dans GitHub Actions.
    const out = run({ GOOGLE_DRIVE_CLIENT_ID: "", GOOGLE_DRIVE_CLIENT_SECRET: "", DROPBOX_APP_KEY: "" }, file);
    expect(existsSync(file)).toBe(false);
    expect(out).toContain("rien de fourni");
  });

  it("refuse une moitié de client Google ou une valeur mal collée, sans rien écrire", () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-conn-"));
    const file = join(dir, BUILTIN_FILE);
    const fails = (env: Record<string, string>) => {
      try {
        run(env, file);
        return "";
      } catch (e) {
        return String((e as { stderr?: string }).stderr ?? e);
      }
    };
    expect(fails({ GOOGLE_DRIVE_CLIENT_ID: ID })).toContain("l'identifiant ET le code");
    expect(fails({ GOOGLE_DRIVE_CLIENT_ID: SECRET, GOOGLE_DRIVE_CLIENT_SECRET: ID })).toContain("apps.googleusercontent.com");
    const bad = fails({ GOOGLE_DRIVE_CLIENT_ID: ID, GOOGLE_DRIVE_CLIENT_SECRET: "GOCSPX avec espace" });
    expect(bad).toContain("forme inattendue");
    expect(bad).not.toContain("GOCSPX");
    expect(existsSync(file)).toBe(false);
  });

  it("le fichier écrit ne contient rien d'autre que les connexions", () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-conn-"));
    run({ DROPBOX_APP_KEY: "abc123def456" }, join(dir, BUILTIN_FILE));
    expect(JSON.parse(readFileSync(join(dir, BUILTIN_FILE), "utf8"))).toEqual({ dropboxAppKey: "abc123def456" });
  });
});
