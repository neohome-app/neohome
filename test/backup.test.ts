import Database from "better-sqlite3";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyPendingRestore, BackupService, decrypt, encrypt, openBackup, packageSources, RESERVE_CONFORT } from "../src/backup.js";
import { pack, unpack } from "../src/backup/archive.js";
import { dropboxStart, makeDestination, signS3, type Destination, type DestinationConfig } from "../src/backup/destinations.js";
import { toDelete, toKeep } from "../src/backup/retention.js";
import { Store } from "../src/store/db.js";
import { restoreDocker, restorePackage } from "../src/tools/restore-backup.js";

/** Destination en mémoire. */
class MemoryDest implements Destination {
  files = new Map<string, Buffer>();
  fail = false;
  async upload(name: string, data: Buffer) {
    if (this.fail) throw new Error("serveur injoignable");
    this.files.set(name, data);
  }
  async list() {
    return [...this.files.keys()];
  }
  async remove(name: string) {
    this.files.delete(name);
  }
  async test() {
    if (this.fail) throw new Error("serveur injoignable");
  }
}

function setup(opts: { envoiPermis?: () => boolean; avant?: (store: Store) => void } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nh-"));
  const store = new Store(join(dir, "neohome.db"));
  store.setSetting("site", { name: "Test" });
  store.db.prepare("INSERT INTO raw_events (topic, payload, received_at) VALUES (?, ?, ?)").run("zwave/2/49", "x".repeat(10000), Date.now());
  // Dossier « extra » comme dans docker-compose : clés et dossier Z-Wave, réglages.
  const extra = join(dir, "sources");
  mkdirSync(join(extra, "zwave"), { recursive: true });
  mkdirSync(join(extra, "env"), { recursive: true });
  writeFileSync(join(extra, "zwave", "settings.json"), '{"zwave":{}}');
  writeFileSync(join(extra, "env", ".env.zwave"), "KEY_S2_Authenticated=ABCDEF\n");
  const devices = join(dir, "devices.yaml");
  writeFileSync(devices, "devices: []\n");
  const dests = new Map<string, MemoryDest>();
  const alerts: string[] = [];
  let t = Date.UTC(2026, 10, 5, 2, 30);
  opts.avant?.(store);
  const svc = new BackupService({
    store,
    envoiPermis: opts.envoiPermis,
    dataDir: dir,
    configFiles: [devices],
    extraDir: extra,
    now: () => t,
    onAlert: (title, msg) => alerts.push(`${title} : ${msg}`),
    destination: (c) => {
      if (!dests.has(c.id)) dests.set(c.id, new MemoryDest());
      return dests.get(c.id)!;
    },
  });
  return { dir, store, svc, dests, alerts, tick: (ms: number) => (t += ms) };
}

describe("sauvegardes : archive, chiffrement, conservation", () => {
  it("chiffre et déchiffre, refuse une mauvaise phrase", () => {
    const blob = encrypt(Buffer.from("bonjour"), "secret");
    expect(decrypt(blob, "secret").toString()).toBe("bonjour");
    expect(() => decrypt(blob, "faux")).toThrow(/incorrecte/);
  });

  it("tar : aller-retour, noms longs", () => {
    const long = `extra/zwave/${"dossier/".repeat(20)}fichier.json`;
    const out = unpack(pack([{ name: "a.txt", data: Buffer.from("A") }, { name: long, data: Buffer.alloc(1000, 7) }]));
    expect(out.map((e) => e.name)).toEqual(["a.txt", long]);
    expect(out[1]!.data.length).toBe(1000);
  });

  it("conservation : 7 jours, 4 semaines, 6 mois", () => {
    const names: string[] = [];
    for (let d = 0; d < 400; d++) {
      const t = new Date(Date.UTC(2026, 10, 5) - d * 864e5);
      names.push(`neohome-${t.toISOString().slice(0, 10).replace(/-/g, "")}-0330.nhb`);
    }
    const keep = toKeep(names);
    expect(keep.size).toBeLessThanOrEqual(17);
    expect(keep.has("neohome-20261105-0330.nhb")).toBe(true);
    expect(keep.has("neohome-20261030-0330.nhb")).toBe(true); // 7e jour
    expect([...keep].some((n) => n.startsWith("neohome-202606"))).toBe(true); // ~5 mois
    expect([...keep].some((n) => n.startsWith("neohome-2025"))).toBe(false);
    expect(toDelete(["autre-fichier.txt", ...names])).not.toContain("autre-fichier.txt");
  });

  it("archive complète chiffrée : base sans journal brut, config, clés Z-Wave", async () => {
    const { svc, dir } = setup();
    svc.save({ passphrase: "phrase" });
    const r = await svc.run();
    expect(r.file).toMatch(/^neohome-\d{8}-\d{4}\.nhb$/);
    expect(r.extras).toEqual(expect.arrayContaining(["config/devices.yaml", "extra/zwave/settings.json", "extra/env/.env.zwave"]));
    const { db, files } = openBackup(svc.read(r.file), "phrase");
    expect(files.find((f) => f.name === "extra/env/.env.zwave")?.data.toString()).toContain("KEY_S2");
    expect(JSON.parse(files.find((f) => f.name === "manifest.json")!.data.toString()).format).toBe(2);
    const p = join(dir, "check.db");
    writeFileSync(p, db);
    const rdb = new Database(p);
    expect((rdb.prepare("SELECT COUNT(*) AS n FROM raw_events").get() as { n: number }).n).toBe(0);
    rdb.close();
    expect(JSON.parse(readFileSync(join(dir, "last-backup.json"), "utf8")).file).toBe(`data/backups/${r.file}`);
    expect(() => svc.read("../neohome.db")).toThrow();
  });

  it("sans phrase secrète : archive .tgz en clair, et aucune destination acceptée", async () => {
    const { svc } = setup();
    expect((await svc.run()).file).toMatch(/\.tgz$/);
    expect(() => svc.save({ destinations: [{ id: "d1", type: "folder", path: "/tmp" }] })).toThrow(/phrase secrète/);
  });

  it("garde sur la machine selon la conservation (pas plus de 17)", async () => {
    const { svc, tick } = setup();
    svc.save({ passphrase: "p" });
    for (let i = 0; i < 60; i++) {
      await svc.run();
      tick(864e5);
    }
    expect(svc.history().length).toBeLessThanOrEqual(17);
    expect(svc.history().length).toBeGreaterThanOrEqual(10);
    // 60 sauvegardes chiffrées : plus de 5 s sur une machine de GitHub chargée (échec du 21/12/2026).
  }, 30_000);
});

describe("sauvegardes : envoi automatique hors de la machine réservé à Confort", () => {
  const nas = { id: "nas", type: "folder", name: "NAS", path: "/mnt/nas", enabled: true };
  it("sans Confort : pas de nouvelle destination, la sauvegarde reste sur la machine, téléchargeable", async () => {
    let confort = false;
    const { svc, dests, alerts } = setup({ envoiPermis: () => confort });
    expect(svc.publicSettings().confort).toBe(false);
    expect(() => svc.save({ passphrase: "p", destinations: [nas] })).toThrow(RESERVE_CONFORT);
    // Enregistrée éteinte : permis (on la règle avant de s'abonner).
    svc.save({ passphrase: "p", destinations: [{ ...nas, enabled: false }] });
    expect(svc.publicSettings().destinations[0]).toMatchObject({ id: "nas", reserve: true });
    const r = await svc.run();
    expect(r.file).toMatch(/\.nhb$/);
    expect(svc.history()).toHaveLength(1);
    expect(dests.size).toBe(0);
    expect(() => svc.dropboxStart("dbx", "cle")).toThrow(RESERVE_CONFORT);
    await expect(svc.googleStart("gd", { clientId: "c", clientSecret: "s" })).rejects.toThrow(RESERVE_CONFORT);
    // Abonné : la même destination s'allume et reçoit les envois.
    confort = true;
    svc.save({ passphrase: "p", destinations: [nas] });
    expect((await svc.run()).remote).toEqual({ nas: "ok" });
    // Abonnement arrêté : plus d'envoi, sans alerte chaque nuit ; la sauvegarde locale continue.
    confort = false;
    const r2 = await svc.run();
    expect(r2.remote).toEqual({ nas: "non envoyée : réservé à NeoHome Confort" });
    expect(alerts).toEqual([]);
    expect(svc.history().length).toBeGreaterThanOrEqual(1);
  });

  it("les destinations réglées avant la règle continuent, sans abonnement", async () => {
    const { svc, dests } = setup({
      envoiPermis: () => false,
      avant: (store) => store.setSetting("backup.settings", { passphrase: "p", destinations: [nas] }),
    });
    expect(svc.publicSettings().destinations[0]).toMatchObject({ id: "nas", reserve: false });
    expect((await svc.run()).remote).toEqual({ nas: "ok" });
    expect(dests.get("nas")!.files.size).toBe(1);
    // Une deuxième, ajoutée après : réservée.
    expect(() => svc.save({ destinations: [nas, { ...nas, id: "nas2", path: "/mnt/autre" }] })).toThrow(RESERVE_CONFORT);
  });
});

describe("sauvegardes : destinations", () => {
  it("envoie vers chaque destination, fait le ménage là-bas, alerte en cas d'échec", async () => {
    const { svc, dests, alerts, tick } = setup();
    svc.save({
      passphrase: "p",
      destinations: [
        { id: "nas", type: "folder", name: "NAS", path: "/mnt/nas" },
        { id: "s3", type: "s3", name: "Backblaze", endpoint: "https://s3.eu-central-003.backblazeb2.com", region: "eu-central-003", bucket: "maison", accessKey: "k", secretKey: "s" },
      ],
    });
    for (let i = 0; i < 30; i++) {
      await svc.run();
      tick(864e5);
    }
    expect(dests.get("nas")!.files.size).toBeLessThanOrEqual(17);
    expect(dests.get("s3")!.files.size).toBe(dests.get("nas")!.files.size);
    dests.get("s3")!.fail = true;
    const r = await svc.run();
    expect(r.remote).toEqual({ nas: "ok", s3: "serveur injoignable" });
    expect(alerts[0]).toMatch(/Backblaze \(serveur injoignable\)/);
  });

  it("annonce où elle en est, étape par étape, pour la barre de progression", async () => {
    const { svc } = setup();
    svc.save({
      passphrase: "p",
      destinations: [
        { id: "nas", type: "folder", name: "NAS", path: "/mnt/nas" },
        { id: "off", type: "folder", name: "Éteinte", path: "/mnt/off", enabled: false },
        { id: "s3", type: "s3", name: "", endpoint: "https://s3.exemple.fr", region: "eu", bucket: "maison", accessKey: "k", secretKey: "s" },
      ],
    });
    expect(svc.progress()).toBeNull();
    const seen: string[] = [];
    const run = svc.run();
    let done = false;
    void run.finally(() => (done = true));
    // Comme la page : on redemande où elle en est tant qu'elle tourne.
    while (!done) {
      const p = svc.progress();
      const line = p ? `${p.step}/${p.steps} ${p.stage}${p.target ? ` ${p.target}` : ""}` : "";
      if (line && seen.at(-1) !== line) seen.push(line);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await run;
    // Deux destinations actives : quatre étapes. Celle qui est éteinte ne compte pas ; sans nom, on dit son type.
    expect(seen).toEqual(["1/4 copy", "2/4 encrypt", "3/4 upload NAS", "4/4 upload S3"]);
    expect(svc.progress()).toBeNull();
    // Une deuxième sauvegarde pendant la première est refusée, et n'efface pas l'avancement de la première.
    const first = svc.run();
    await expect(svc.run()).rejects.toThrow(/déjà en cours/);
    expect(svc.progress()).not.toBeNull();
    await first;
  });

  it("sans phrase secrète : deux étapes, rien n'est envoyé", async () => {
    const { svc, store } = setup();
    // Réglage d'avant l'obligation de chiffrer : une destination, pas de phrase secrète.
    store.setSetting("backup", { destinations: [{ id: "nas", type: "folder", name: "NAS", path: "/mnt/nas", enabled: true, prune: true }] });
    const seen: string[] = [];
    const run = svc.run();
    let done = false;
    void run.finally(() => (done = true));
    while (!done) {
      const p = svc.progress();
      if (p && seen.at(-1) !== `${p.step}/${p.steps} ${p.stage}`) seen.push(`${p.step}/${p.steps} ${p.stage}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(seen).toEqual(["1/2 copy", "2/2 save"]);
  });

  it("garde la date du dernier envoi réussi de chaque destination, même quand le suivant échoue", async () => {
    const { svc, dests, tick } = setup();
    svc.save({
      passphrase: "p",
      destinations: [
        { id: "nas", type: "folder", name: "NAS", path: "/mnt/nas" },
        { id: "s3", type: "s3", name: "Backblaze", endpoint: "https://s3.exemple.fr", region: "eu", bucket: "maison", accessKey: "k", secretKey: "s" },
      ],
    });
    expect(svc.sent()).toEqual({});
    const first = await svc.run();
    expect(svc.sent()).toEqual({ nas: first.at, s3: first.at });
    tick(864e5);
    dests.get("s3")!.fail = true;
    const second = await svc.run();
    expect(second.remote).toEqual({ nas: "ok", s3: "serveur injoignable" });
    // Le NAS a avancé ; Backblaze garde la date de son dernier envoi réussi, la veille.
    expect(svc.sent()).toEqual({ nas: second.at, s3: first.at });
    // Destination supprimée : sa date ne traîne pas.
    svc.save({ destinations: svc.publicSettings().destinations.filter((d) => d.id !== "s3") });
    expect(svc.sent()).toEqual({ nas: second.at });
  });

  it("secrets masqués dans l'interface, conservés à l'enregistrement", () => {
    const { svc } = setup();
    svc.save({ passphrase: "p", destinations: [{ id: "s", type: "sftp", host: "vps.example", user: "c", password: "motdepasse" }] });
    const pub = svc.publicSettings();
    expect(pub.destinations[0]!.password).toBe("••••••");
    expect(pub.passphrase).toBe("••••••");
    svc.save({ passphrase: "••••••", destinations: pub.destinations });
    const s = svc.settings();
    expect(s.passphrase).toBe("p");
    expect(s.destinations[0]).toMatchObject({ type: "sftp", password: "motdepasse", port: 22 });
    // Autre serveur saisi avec le secret masqué : le mot de passe enregistré ne part pas vers lui.
    svc.save({ passphrase: "••••••", destinations: [{ ...pub.destinations[0], host: "autre.example" }] });
    expect(svc.settings().destinations[0]).toMatchObject({ host: "autre.example", password: "", hostKey: "" });
  });

  it("reprend les anciens réglages (un WebDAV, un dossier)", () => {
    const { svc, store } = setup();
    store.setSetting("backup.settings", { passphrase: "p", webdav: { url: "https://cloud.example/dav/NeoHome", user: "c", password: "pw" }, copyDir: "/mnt/usb" });
    expect(svc.settings().destinations).toMatchObject([
      { id: "webdav", type: "webdav", url: "https://cloud.example/dav/NeoHome", password: "pw", prune: false },
      { id: "dossier", type: "folder", path: "/mnt/usb", prune: false },
    ]);
  });

  it("WebDAV : envoi authentifié, liste par PROPFIND", async () => {
    const calls: Array<{ method: string; url: string; auth?: string }> = [];
    const http = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method!, url, auth: (init.headers as Record<string, string>).authorization });
      if (init.method === "PROPFIND") return new Response('<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/NeoHome/</d:href></d:response><d:response><d:href>/dav/NeoHome/neohome-20261105-0330.nhb</d:href></d:response></d:multistatus>', { status: 207 });
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    const d = makeDestination({ id: "w", type: "webdav", name: "", enabled: true, prune: true, url: "https://cloud.example/dav/NeoHome", user: "c", password: "pw" }, http);
    await d.upload("neohome-20261105-0330.nhb", Buffer.from("x"));
    expect(calls[0]).toMatchObject({ method: "PUT", url: "https://cloud.example/dav/NeoHome/neohome-20261105-0330.nhb" });
    expect(calls[0]!.auth).toMatch(/^Basic /);
    expect(await d.list()).toEqual(["neohome-20261105-0330.nhb"]);
  });

  it("S3 : requête signée v4, liste paginée", async () => {
    const calls: Array<{ method: string; url: string; headers: Record<string, string> }> = [];
    let page = 0;
    const http = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method!, url, headers: init.headers as Record<string, string> });
      if (init.method === "GET") {
        page++;
        return new Response(
          page === 1
            ? "<ListBucketResult><Contents><Key>neohome/neohome-20261104-0330.nhb</Key></Contents><IsTruncated>true</IsTruncated><NextContinuationToken>abc</NextContinuationToken></ListBucketResult>"
            : "<ListBucketResult><Contents><Key>neohome/neohome-20261105-0330.nhb</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>",
        );
      }
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const c: DestinationConfig = { id: "s", type: "s3", name: "", enabled: true, prune: true, endpoint: "https://s3.fr-par.scw.cloud", region: "fr-par", bucket: "maison", prefix: "neohome", accessKey: "AK", secretKey: "SK" };
    const d = makeDestination(c, http);
    await d.upload("neohome-20261105-0330.nhb", Buffer.from("x"));
    expect(calls[0]!.url).toBe("https://s3.fr-par.scw.cloud/maison/neohome/neohome-20261105-0330.nhb");
    expect(calls[0]!.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/fr-par\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(await d.list()).toEqual(["neohome-20261104-0330.nhb", "neohome-20261105-0330.nhb"]);
    expect(calls[2]!.url).toContain("continuation-token=abc");
    // Même entrée, même signature (déterministe).
    const u = new URL("https://s3.example/b/k");
    const now = new Date(Date.UTC(2026, 0, 1));
    expect(signS3("GET", u, "r", "a", "s", undefined, now).authorization).toBe(signS3("GET", u, "r", "a", "s", undefined, now).authorization);
  });

  it("Dropbox : adresse d'autorisation PKCE, code échangé contre un accès durable, envoi", async () => {
    const { url, verifier } = dropboxStart("app123");
    expect(url).toContain("client_id=app123");
    expect(url).toContain("token_access_type=offline");
    expect(url).toContain("code_challenge_method=S256");
    expect(verifier.length).toBeGreaterThan(40);

    const sent: Array<{ url: string; body?: string; arg?: string }> = [];
    const http = (async (u: string, init: RequestInit) => {
      const h = (init.headers ?? {}) as Record<string, string>;
      sent.push({ url: u, body: typeof init.body === "string" ? init.body : undefined, arg: h["dropbox-api-arg"] });
      if (u.endsWith("/oauth2/token")) return Response.json(String(init.body).includes("authorization_code") ? { access_token: "A1", refresh_token: "R1", expires_in: 14400 } : { access_token: "A2", expires_in: 14400 });
      if (u.endsWith("/users/get_current_account")) return Response.json({ email: "c@example.fr" });
      if (u.endsWith("/files/list_folder")) return Response.json({ entries: [{ name: "neohome-20261105-0330.nhb" }, { name: "photo.jpg" }], has_more: false, cursor: "" });
      return Response.json({});
    }) as typeof fetch;
    const { store, dir } = setup();
    const svc = new BackupService({ store, dataDir: dir, http, dropboxAppKey: "app123" });
    svc.save({ passphrase: "p" });
    svc.dropboxStart("dbx");
    const pub = await svc.dropboxFinish("dbx", "CODE-COPIE");
    expect(pub.destinations[0]).toMatchObject({ type: "dropbox", connected: true, account: "c@example.fr", refreshToken: "••••••" });
    expect(sent[0]!.body).toContain("code=CODE-COPIE");
    expect(sent[0]!.body).toContain("code_verifier=");
    const r = await svc.run();
    expect(r.remote.dbx).toBe("ok");
    const up = sent.find((s) => s.url.endsWith("/files/upload"));
    expect(JSON.parse(up!.arg!)).toMatchObject({ path: `/maison/${r.file}`, mode: "overwrite" });

    // Fenêtre « Destination » rouverte sur une destination connectée : tout ce qui est enregistré s'y lit,
    // sauf l'accès lui-même ; la clé est signalée comme celle livrée avec NeoHome.
    const shown = svc.publicSettings().destinations[0] as Record<string, unknown>;
    expect(shown).toMatchObject({ folder: "maison", appKey: "app123", builtin: true, account: "c@example.fr", connected: true });
    // Sous-dossier et nom changés, ménage coupé, puis « Enregistrer » : la connexion reste.
    svc.save({ destinations: [{ ...shown, name: "Dropbox du 21", folder: "le-21", prune: false }] });
    expect(svc.settings().destinations[0]).toMatchObject({ name: "Dropbox du 21", folder: "le-21", prune: false, refreshToken: "R1" });
    const r2 = await svc.run();
    expect(r2.remote.dbx).toBe("ok");
    expect(JSON.parse(sent.filter((x) => x.url.endsWith("/files/upload")).at(-1)!.arg!)).toMatchObject({ path: `/le-21/${r2.file}` });
    // « Se reconnecter ou changer de compte » : les choix déjà faits (ménage coupé) ne sont pas perdus.
    svc.dropboxStart("dbx", "app123");
    await svc.dropboxFinish("dbx", "AUTRE-CODE", "Dropbox du 21", "le-21");
    expect(svc.settings().destinations[0]).toMatchObject({ name: "Dropbox du 21", folder: "le-21", prune: false, enabled: true, refreshToken: "R1" });
    // Une clé à soi n'est pas « celle livrée avec NeoHome ».
    const own = new BackupService({ store, dataDir: dir, http });
    expect((own.publicSettings().destinations[0] as Record<string, unknown>).builtin).toBe(false);
  });
});

describe("sauvegardes : restauration", () => {
  it("restaure une sauvegarde : vérifiée, appliquée au démarrage, ancienne base gardée", async () => {
    const { svc, store, dir } = setup();
    svc.save({ passphrase: "p" });
    const r = await svc.run();
    store.setSetting("site", { name: "Modifié après" });
    await expect(svc.restore({ data: Buffer.from("pas une sauvegarde") })).rejects.toThrow(/pas une sauvegarde/);
    await expect(svc.restore({ data: svc.read(r.file), passphrase: "faux" })).rejects.toThrow(/incorrecte/);
    const res = await svc.restore({ file: r.file });
    expect(res.extras).toContain("extra/env/.env.zwave");
    expect(existsSync(join(dir, "restore-pending.db"))).toBe(true);
    store.db.close();
    expect(applyPendingRestore(join(dir, "neohome.db"))).toBe(true);
    const back = new Store(join(dir, "neohome.db"));
    expect(back.setting<{ name: string }>("site", { name: "" }).name).toBe("Test");
    expect(readdirSync(join(dir, "backups")).some((f) => f.startsWith("avant-restauration-"))).toBe(true);
    expect(applyPendingRestore(join(dir, "neohome.db"))).toBe(false);
  });

  it("lit aussi les anciennes sauvegardes (base seule, chiffrée)", () => {
    const { dir } = setup();
    const old = encrypt(readFileSync(join(dir, "neohome.db")), "p");
    expect(openBackup(old, "p").files).toEqual([]);
  });
});

describe("sauvegardes : API", () => {
  it("restauration par envoi de fichier (corps brut + phrase en en-tête), puis redémarrage", async () => {
    const Fastify = (await import("fastify")).default;
    const { registerBackupApi } = await import("../src/http/backupApi.js");
    const { svc, dir } = setup();
    svc.save({ passphrase: "phrase" });
    const r = await svc.run();
    let restarted = 0;
    const app = Fastify();
    registerBackupApi(app, svc, () => restarted++);
    await app.ready();
    const bad = await app.inject({ method: "POST", url: "/api/backup/restore/upload", headers: { "content-type": "application/octet-stream", "x-backup-passphrase": "faux" }, payload: svc.read(r.file) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/incorrecte/);
    const ok = await app.inject({ method: "POST", url: "/api/backup/restore/upload", headers: { "content-type": "application/octet-stream", "x-backup-passphrase": encodeURIComponent("phrase") }, payload: svc.read(r.file) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, restarting: true });
    expect(existsSync(join(dir, "restore-pending.db"))).toBe(true);
    await new Promise((res) => setTimeout(res, 1700));
    expect(restarted).toBe(1);
    const test = await app.inject({ method: "POST", url: "/api/backup/test", payload: { id: "x", type: "s3", endpoint: "pas une adresse" } });
    expect(test.statusCode).toBe(400);
    await app.close();
  });
});

describe("sauvegardes : Google Drive", () => {
  it("connexion par code (google.com/device), dossier créé, envoi reprenable, liste et ménage", async () => {
    let authorized = false;
    const files = new Map<string, { name: string; parent?: string; folder?: boolean }>();
    let n = 0;
    const calls: string[] = [];
    const http = (async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      calls.push(`${init.method ?? "GET"} ${u.pathname}`);
      const body = typeof init.body === "string" ? init.body : "";
      if (u.pathname === "/device/code") return Response.json({ device_code: "DEV", user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 1800, interval: 5 });
      if (u.pathname === "/token") {
        if (body.includes("device_code")) return authorized ? Response.json({ access_token: "A", refresh_token: "R", expires_in: 3600 }) : Response.json({ error: "authorization_pending" }, { status: 428 });
        return Response.json({ access_token: "A2", expires_in: 3600 });
      }
      if (u.pathname === "/drive/v3/about") return Response.json({ user: { emailAddress: "c@gmail.com" } });
      if (u.pathname === "/drive/v3/files" && init.method === "POST") {
        const id = `f${++n}`;
        files.set(id, { name: JSON.parse(body).name, folder: true });
        return Response.json({ id });
      }
      if (u.pathname === "/drive/v3/files") {
        const q = u.searchParams.get("q")!;
        const name = q.match(/name='([^']+)'/)?.[1];
        const parent = q.match(/'([^']+)' in parents/)?.[1];
        const list = [...files].filter(([, f]) => (!name || f.name === name) && (!parent || f.parent === parent) && (q.includes("folder") ? f.folder : true)).map(([id, f]) => ({ id, name: f.name }));
        return Response.json({ files: list });
      }
      if (u.pathname.startsWith("/drive/v3/files/") && init.method === "DELETE") {
        files.delete(decodeURIComponent(u.pathname.split("/").pop()!));
        return new Response(null, { status: 204 });
      }
      if (u.pathname.startsWith("/drive/v3/files/")) return Response.json({ id: u.pathname.split("/").pop(), trashed: false });
      if (u.pathname === "/upload/drive/v3/files") {
        const meta = JSON.parse(body) as { name: string; parents: string[] };
        const id = `f${++n}`;
        files.set(id, { name: meta.name, parent: meta.parents[0] });
        return new Response(null, { status: 200, headers: { location: `https://www.googleapis.com/upload/session/${id}` } });
      }
      if (u.pathname.startsWith("/upload/session/")) return Response.json({ id: "ok" });
      return new Response("?", { status: 404 });
    }) as typeof fetch;

    const { store, dir } = setup();
    let t = Date.UTC(2026, 10, 5, 2, 30);
    const svc = new BackupService({ store, dataDir: dir, http, googleClientId: "cid", googleClientSecret: "csec", now: () => t });
    svc.save({ passphrase: "p" });
    const start = await svc.googleStart("gd");
    expect(start).toMatchObject({ code: "ABCD-EFGH", url: "https://www.google.com/device" });
    expect(await svc.googlePoll("gd")).toEqual({ pending: true });
    authorized = true;
    const done = await svc.googlePoll("gd");
    expect(done.pending).toBe(false);
    expect(svc.publicSettings().destinations[0]).toMatchObject({ type: "gdrive", connected: true, account: "c@gmail.com", refreshToken: "••••••", clientSecret: "••••••" });
    for (let i = 0; i < 20; i++) {
      const r = await svc.run();
      expect(r.remote.gd).toBe("ok");
      t += 864e5;
    }
    const folders = [...files.values()].filter((f) => f.folder);
    expect(folders).toHaveLength(1); // dossier créé une seule fois (identifiant retenu)
    expect(folders[0]!.name).toBe("NeoHome");
    expect([...files.values()].filter((f) => !f.folder).length).toBeLessThanOrEqual(17);
    expect(svc.settings().destinations[0]).toMatchObject({ folderId: "f1" });

    // Fenêtre « Destination » rouverte : le dossier s'y lit, le client est signalé comme celui livré avec NeoHome.
    const shown = svc.publicSettings().destinations[0] as Record<string, unknown>;
    expect(shown).toMatchObject({ folder: "NeoHome", builtin: true, connected: true, account: "c@gmail.com" });
    // Enregistrée avec un autre nom et le ménage coupé : la connexion et le dossier restent.
    svc.save({ destinations: [{ ...shown, name: "Mon Drive", prune: false }] });
    expect(svc.settings().destinations[0]).toMatchObject({ name: "Mon Drive", prune: false, refreshToken: "R", folderId: "f1" });
    // Dossier renommé : l'ancien identifiant est oublié, le dossier de ce nom est créé au prochain envoi.
    svc.save({ destinations: [{ ...svc.publicSettings().destinations[0], folder: "Maison de la Grange" }] });
    expect(svc.settings().destinations[0]).toMatchObject({ folder: "Maison de la Grange", folderId: "", refreshToken: "R" });
    expect((await svc.run()).remote.gd).toBe("ok");
    expect([...files.values()].filter((f) => f.folder).map((f) => f.name).sort()).toEqual(["Maison de la Grange", "NeoHome"]);
    expect(svc.settings().destinations[0]).toMatchObject({ folderId: expect.stringMatching(/^f\d+$/) });
    // « Se reconnecter » : l'interface ne renvoie que le masque du code secret ; les choix déjà faits sont gardés.
    await svc.googleStart("gd", { clientId: "cid", clientSecret: "••••••", name: "Mon Drive", folder: "Maison de la Grange" });
    await svc.googlePoll("gd");
    expect(svc.settings().destinations[0]).toMatchObject({ clientId: "cid", clientSecret: "csec", prune: false, name: "Mon Drive", folder: "Maison de la Grange", refreshToken: "R" });
  });
});

describe("sauvegardes : installation par paquet (/etc/neohome, /var/lib/neohome)", () => {
  /** Une fausse machine installée par paquet, sous un dossier temporaire. */
  function machine() {
    const root = mkdtempSync(join(tmpdir(), "nh-paquet-"));
    const etc = join(root, "etc/neohome");
    const varDir = join(root, "var/lib/neohome");
    for (const d of [etc, join(varDir, "data"), join(varDir, "zwave"), join(varDir, "zigbee", "log"), join(varDir, "matter")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(etc, "neohome.env"), "AUTH_MODE=builtin\nZWAVE_MODE=direct\n");
    writeFileSync(join(etc, "zwave.env"), "ZWAVE_DEVICE=/dev/ttyUSB0\nZWAVE_S2_ACCESS_CONTROL_KEY=00112233445566778899AABBCCDDEEFF\n");
    writeFileSync(join(varDir, "zigbee", "configuration.yaml"), "advanced:\n  network_key: [1, 2, 3]\n");
    writeFileSync(join(varDir, "zigbee", "coordinator_backup.json"), "{}");
    writeFileSync(join(varDir, "zigbee", "log", "zigbee2mqtt.log"), "bavardage");
    writeFileSync(join(varDir, "matter", "fabric.json"), '{"fabric":1}');
    const store = new Store(join(varDir, "data", "neohome.db"));
    store.setSetting("site", { name: "La Grange" });
    return { root, etc, varDir, store, dataDir: join(varDir, "data") };
  }

  it("repère les dossiers à sauvegarder, seulement sur une installation par paquet", () => {
    const m = machine();
    expect(packageSources(m.dataDir, m.root).map((s) => s.name)).toEqual(["etc", "zwave", "zigbee", "matter"]);
    // Docker ou développement : la base est ailleurs, c'est BACKUP_EXTRA_DIR qui décide.
    expect(packageSources(join(m.root, "app/data"), m.root)).toEqual([]);
    m.store.close();
  });

  it("la sauvegarde emporte réglages et réseaux radio ; une machine neuve les retrouve à leur place", async () => {
    const m = machine();
    const backup = new BackupService({ store: m.store, dataDir: m.dataDir, extraDirs: packageSources(m.dataDir, m.root), version: "0.1.0+test" });
    backup.save({ passphrase: "tulipe" });
    const r = await backup.run();
    const blob = readFileSync(join(m.dataDir, "backups", r.file));
    const names = openBackup(blob, "tulipe").files.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["extra/etc/neohome.env", "extra/etc/zwave.env", "extra/zigbee/configuration.yaml", "extra/zigbee/coordinator_backup.json", "extra/matter/fabric.json"]));
    expect(names.some((n) => n.endsWith(".log"))).toBe(false); // les journaux ne servent à rien pour restaurer
    m.store.close();

    // Carte SD morte : une machine neuve, vide.
    const neuve = mkdtempSync(join(tmpdir(), "nh-neuve-"));
    const report = restorePackage(blob, "tulipe", neuve);
    expect(report.ignored).toEqual([]);
    expect(readFileSync(join(neuve, "etc/neohome/zwave.env"), "utf8")).toContain("ZWAVE_S2_ACCESS_CONTROL_KEY=00112233445566778899AABBCCDDEEFF");
    expect(readFileSync(join(neuve, "var/lib/neohome/zigbee/configuration.yaml"), "utf8")).toContain("network_key");
    expect(existsSync(join(neuve, "var/lib/neohome/matter/fabric.json"))).toBe(true);
    const db = new Database(join(neuve, "var/lib/neohome/data/neohome.db"), { readonly: true });
    expect(JSON.parse((db.prepare("SELECT value_json FROM settings WHERE key = 'site'").get() as { value_json: string }).value_json)).toEqual({ name: "La Grange" });
    db.close();
    expect(() => restorePackage(blob, "mauvaise phrase", neuve)).toThrow(/Phrase secrète incorrecte/);
  });

  it("sauvegarde venue d'une installation Docker : la base est reprise, le reste est signalé au lieu d'être posé n'importe où", async () => {
    const { store, svc: backup } = setup();
    backup.save({ passphrase: "tulipe" });
    const r = await backup.run();
    const blob = backup.read(r.file);
    store.close();
    const neuve = mkdtempSync(join(tmpdir(), "nh-neuve-"));
    const report = restorePackage(blob, "tulipe", neuve);
    expect(existsSync(join(neuve, "var/lib/neohome/data/neohome.db"))).toBe(true);
    // Ni les clés (extra/env), ni le dossier de Z-Wave JS UI (extra/zwave, qui porte le même nom que le nôtre).
    expect(report.ignored.sort()).toEqual(["extra/env/.env.zwave", "extra/zwave/settings.json"]);
    expect(existsSync(join(neuve, "var/lib/neohome/zwave/settings.json"))).toBe(false);
    expect(existsSync(join(neuve, "etc/neohome"))).toBe(false);
    // Le même fichier se restaure toujours sur une installation Docker.
    const docker = mkdtempSync(join(tmpdir(), "nh-docker-"));
    expect(restoreDocker(blob, docker, "tulipe").written.map((p) => p.slice(docker.length)).sort()).toEqual(["/.env.zwave", "/data/neohome.db", "/zwave/settings.json"]);
  });

  it("un nom d'archive ne choisit pas où il atterrit", () => {
    const evil = { name: "extra/etc/../../../tmp/evil", data: Buffer.from("x") };
    const db = { name: "neohome.db", data: readFileSync(setupDb()) };
    const neuve = mkdtempSync(join(tmpdir(), "nh-neuve-"));
    // Archive qui se dit « paquet » : le chemin qui sort du dossier est refusé, rien n'est écrit dehors.
    const manifest = { name: "manifest.json", data: Buffer.from(JSON.stringify({ format: 2, layout: "paquet" })) };
    expect(() => restorePackage(pack([manifest, db, evil]), undefined, neuve)).toThrow(/Chemin refusé/);
    expect(existsSync(join(neuve, "tmp/evil"))).toBe(false);
    // Archive sans mention (ancienne, ou Docker) : ses fichiers annexes ne sont pas posés du tout.
    expect(restorePackage(pack([db, evil]), undefined, neuve).ignored).toEqual([evil.name]);
  });
});

/** Une petite base NeoHome valide, sur disque. */
function setupDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "nh-db-"));
  const store = new Store(join(dir, "neohome.db"));
  store.setSetting("site", { name: "x" });
  store.db.pragma("wal_checkpoint(TRUNCATE)");
  store.close();
  return join(dir, "neohome.db");
}
