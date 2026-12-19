import { execFileSync, type spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { CameraStreams, type VideoSink } from "../src/cameraStream.js";
import { findBox, Mp4Splitter, mp4Mime, startsWithKeyframe } from "../src/fmp4.js";
import { findStream, pickStreams, rtspAuthorization, rtspDescribe, rtspUrl, scanStreams, type StreamSource } from "../src/rtsp.js";
import { Store } from "../src/store/db.js";

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const SDP = "v=0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\n";

/** Fausse caméra : un port RTSP qui exige un mot de passe (Digest) et ne connaît qu'un chemin. */
async function fakeRtsp(opts: { path: string; user: string; password: string; basic?: boolean; paths?: Record<string, string> }) {
  const seen: string[] = [];
  const server = createServer((socket) => {
    socket.on("data", (d) => {
      const text = d.toString("latin1");
      const [, method, uri] = /^(\w+) (\S+) RTSP/.exec(text) ?? [];
      const auth = /Authorization: (.*)\r\n/i.exec(text)?.[1];
      seen.push(`${method} ${new URL(uri!.replace("rtsp:", "http:")).pathname}${auth ? " +auth" : ""}`);
      const send = (status: string, headers: string[], body = "") => socket.end(`RTSP/1.0 ${status}\r\nCSeq: 1\r\n${headers.map((h) => `${h}\r\n`).join("")}Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      const expected = opts.basic ? `Basic ${Buffer.from(`${opts.user}:${opts.password}`).toString("base64")}` : null;
      const digestOk = auth && /response="([0-9a-f]{32})"/.exec(auth)?.[1] === md5(`${md5(`${opts.user}:cam:${opts.password}`)}:abc123:${md5(`${method}:${uri}`)}`);
      if (!(expected ? auth === expected : digestOk)) return send("401 Unauthorized", [opts.basic ? 'WWW-Authenticate: Basic realm="cam"' : 'WWW-Authenticate: Digest realm="cam", nonce="abc123"']);
      const asked = new URL(uri!.replace("rtsp:", "http:")).pathname;
      if (opts.paths) return asked in opts.paths ? send("200 OK", ["Content-Type: application/sdp"], opts.paths[asked]!) : send("404 Not Found", []);
      if (asked !== opts.path) return send("404 Not Found", []);
      send("200 OK", ["Content-Type: application/sdp"], SDP);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
  return { port: (server.address() as AddressInfo).port, seen };
}

describe("flux vidéo d'une caméra : recherche en RTSP", () => {
  it("réponse au défi Digest (valeur de la RFC 2617) et Basic", () => {
    const a = rtspAuthorization(['Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"'], "GET", "/dir/index.html", "Mufasa", "Circle Of Life", "0a4f113b");
    expect(a).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(a).toContain('opaque="5ccc069c403ebaf9f0171e9517f40e41"');
    expect(rtspAuthorization(['Basic realm="x"'], "DESCRIBE", "rtsp://c/", "admin", "secret")).toBe(`Basic ${Buffer.from("admin:secret").toString("base64")}`);
    expect(rtspAuthorization(["Bearer"], "DESCRIBE", "rtsp://c/", "a", "b")).toBeNull();
  });

  it("trouve le flux léger de la caméra avec le bon mot de passe", async () => {
    const cam = await fakeRtsp({ path: "/Streaming/Channels/102", user: "admin", password: "tulipe" });
    expect(await findStream({ host: "127.0.0.1", port: cam.port, user: "admin", password: "tulipe" })).toEqual({ path: "/Streaming/Channels/102", codec: "H264" });
    expect(cam.seen).toEqual(["DESCRIBE /Streaming/Channels/102", "DESCRIBE /Streaming/Channels/102 +auth"]);
  });

  it("essaie les chemins usuels jusqu'à trouver ; identifiant en Basic accepté", async () => {
    const cam = await fakeRtsp({ path: "/stream1", user: "admin", password: "x y:z", basic: true });
    expect((await findStream({ host: "127.0.0.1", port: cam.port, user: "admin", password: "x y:z" })).path).toBe("/stream1");
  });

  it("mauvais mot de passe, flux absent, port fermé : trois messages distincts", async () => {
    const cam = await fakeRtsp({ path: "/Streaming/Channels/102", user: "admin", password: "tulipe" });
    await expect(findStream({ host: "127.0.0.1", port: cam.port, user: "admin", password: "faux" })).rejects.toThrow(/refuse l'identifiant ou le mot de passe/);
    const other = await fakeRtsp({ path: "/ailleurs", user: "admin", password: "tulipe" });
    await expect(findStream({ host: "127.0.0.1", port: other.port, user: "admin", password: "tulipe" })).rejects.toThrow(/Aucun flux vidéo trouvé/);
    await expect(rtspDescribe({ host: "127.0.0.1", port: 1, path: "/" })).rejects.toThrow(/n'ouvre pas de flux vidéo/);
  });

  it("recense les flux distincts de la caméra et mesure chacun", async () => {
    const hd = "v=0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H265/90000\r\na=fmtp:96 sprop-sps=AAA\r\n";
    const cam = await fakeRtsp({ path: "", user: "admin", password: "tulipe", paths: { "/Streaming/Channels/102": SDP, "/Streaming/Channels/101": hd, "/stream2": SDP } });
    const sizes: Record<string, Partial<StreamSource>> = { "/Streaming/Channels/102": { width: 640, height: 360, fps: 15 }, "/Streaming/Channels/101": { width: 2304, height: 1296, fps: 20 } };
    const found = await scanStreams({ host: "127.0.0.1", port: cam.port, user: "admin", password: "tulipe" }, { measure: async (path) => sizes[path] ?? null });
    // « /stream2 » répond la même description que le flux léger : c'est le même flux, compté une fois.
    expect(found).toEqual([
      { path: "/Streaming/Channels/102", codec: "H264", width: 640, height: 360, fps: 15 },
      { path: "/Streaming/Channels/101", codec: "H265", width: 2304, height: 1296, fps: 20 },
    ]);
    expect(pickStreams(found)).toMatchObject({ sd: { path: "/Streaming/Channels/102" }, hd: { path: "/Streaming/Channels/101" } });
  });

  it("recensement : mauvais mot de passe, aucun flux, port fermé", async () => {
    const cam = await fakeRtsp({ path: "/Streaming/Channels/102", user: "admin", password: "tulipe" });
    await expect(scanStreams({ host: "127.0.0.1", port: cam.port, user: "admin", password: "faux" })).rejects.toThrow(/refuse l'identifiant ou le mot de passe/);
    const none = await fakeRtsp({ path: "/ailleurs", user: "admin", password: "tulipe" });
    await expect(scanStreams({ host: "127.0.0.1", port: none.port, user: "admin", password: "tulipe" })).rejects.toThrow(/Aucun flux vidéo trouvé/);
    await expect(scanStreams({ host: "127.0.0.1", port: 1, user: "admin", password: "x" })).rejects.toThrow(/n'ouvre pas de flux vidéo/);
  });

  it("choix des flux : par la taille ; sans mesure, par la numérotation ; un seul flux = pas de pleine définition", () => {
    const src = (path: string, width: number | null, height: number | null): StreamSource => ({ path, codec: "H264", width, height, fps: null });
    // La pleine définition n'est pas forcément là où la numérotation l'attend.
    expect(pickStreams([src("/a", 2304, 1296), src("/b", 640, 360), src("/c", 1280, 720)])).toMatchObject({ sd: { path: "/b" }, hd: { path: "/a" } });
    expect(pickStreams([src("/Streaming/Channels/101", null, null), src("/Streaming/Channels/102", null, null)])).toMatchObject({ sd: { path: "/Streaming/Channels/102" }, hd: { path: "/Streaming/Channels/101" } });
    expect(pickStreams([src("/seul", 640, 360)])).toMatchObject({ sd: { path: "/seul" }, hd: null });
    expect(pickStreams([src("/x", 640, 360), src("/y", 640, 360)]).hd).toBeNull();
    expect(() => pickStreams([])).toThrow(/Aucun flux/);
  });

  it("adresse pour ffmpeg : identifiants encodés", () => {
    expect(rtspUrl({ host: "192.168.0.33", port: 8554, path: "/Streaming/Channels/102", user: "admin", password: "a@b:c/d" })).toBe("rtsp://admin:a%40b%3Ac%2Fd@192.168.0.33:8554/Streaming/Channels/102");
  });
});

/** Faux ffmpeg : un processus dont on écrit la sortie à la main. */
function fakeFfmpeg() {
  const runs: Array<{ args: string[]; stdout: PassThrough; stderr: PassThrough; child: EventEmitter & { kill: () => void; killed: boolean } }> = [];
  const spawnFake = ((_cmd: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), killed: false, kill: () => ((child.killed = true), true) });
    runs.push({ args, stdout: child.stdout, stderr: child.stderr, child });
    return child;
  }) as unknown as typeof spawn;
  return { runs, spawnFake };
}
const jpeg = (fill: number) => Buffer.from([0xff, 0xd8, fill, fill, fill, 0xff, 0xd9]);

function service(extra: Partial<ConstructorParameters<typeof CameraStreams>[0]> = {}) {
  const store = new Store(":memory:");
  const ff = fakeFfmpeg();
  const streams = new CameraStreams({ store, hostOf: (id) => (id === "cam" ? "192.168.0.33" : null), spawn: ff.spawnFake, scan: async () => [{ path: "/Streaming/Channels/102", codec: "H264", width: 640, height: 360, fps: 15 }, { path: "/Streaming/Channels/101", codec: "H265", width: 2304, height: 1296, fps: 20 }], firstFrameMs: 300, lingerMs: 30, awaitScan: true, ...extra });
  cleanup.push(() => streams.stop());
  return { store, streams, ...ff };
}

describe("flux vidéo d'une caméra : images", () => {
  it("réglage : le flux est vérifié puis gardé ; le mot de passe ne ressort jamais", async () => {
    const { streams, store } = service();
    expect(streams.state("cam")).toEqual({ configured: false, user: null, codec: null, running: false, error: null, video: [], sources: [], paths: { sd: null, hd: null }, transport: "tcp" });
    const s = await streams.configure("cam", { user: "admin", password: "tulipe" });
    expect(s).toEqual({ configured: true, user: "admin", codec: "H264", running: false, error: null, video: [{ quality: "hd", codec: "H265" }, { quality: "sd", codec: "H264" }], sources: [{ path: "/Streaming/Channels/102", codec: "H264", width: 640, height: 360, fps: 15 }, { path: "/Streaming/Channels/101", codec: "H265", width: 2304, height: 1296, fps: 20 }], paths: { sd: "/Streaming/Channels/102", hd: "/Streaming/Channels/101" }, transport: "tcp" });
    expect(JSON.stringify(s)).not.toContain("tulipe");
    expect(store.setting<Record<string, unknown>>("camera.streams", {})).toMatchObject({ cam: { user: "admin", password: "tulipe", port: 8554, path: "/Streaming/Channels/102", codec: "H264", hd: { path: "/Streaming/Channels/101", codec: "H265" }, sources: [{ path: "/Streaming/Channels/102", codec: "H264", width: 640, height: 360, fps: 15 }, { path: "/Streaming/Channels/101", codec: "H265", width: 2304, height: 1296, fps: 20 }] } });
    await expect(streams.configure("autre", { user: "admin", password: "x" })).rejects.toThrow(/Adresse de la caméra inconnue/);
    streams.forget("cam");
    expect(streams.state("cam").configured).toBe(false);
  });

  it("mot de passe refusé par la caméra : rien n'est gardé", async () => {
    const { streams } = service({ scan: async () => Promise.reject(new Error("La caméra refuse l'identifiant ou le mot de passe du flux vidéo")) });
    await expect(streams.configure("cam", { user: "admin", password: "faux" })).rejects.toThrow(/refuse/);
    expect(streams.state("cam").configured).toBe(false);
  });

  it("la première image demandée lance la lecture ; les images arrivent même coupées en morceaux", async () => {
    const { streams, runs } = service();
    await streams.configure("cam", { user: "admin", password: "tulipe" });
    const first = streams.frame("cam");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.args).toContain("rtsp://admin:tulipe@192.168.0.33:8554/Streaming/Channels/102");
    const a = jpeg(1);
    runs[0]!.stdout.write(a.subarray(0, 3));
    runs[0]!.stdout.write(Buffer.concat([a.subarray(3), jpeg(2).subarray(0, 4)]));
    expect((await first).body).toEqual(a);
    runs[0]!.stdout.write(jpeg(2).subarray(4));
    await expect.poll(async () => (await streams.frame("cam")).body).toEqual(jpeg(2));
    expect(runs).toHaveLength(1); // une seule lecture pour tous les écrans
    expect(streams.state("cam").running).toBe(true);
  });

  it("personne ne regarde plus : la lecture s'arrête", async () => {
    let now = 1_000_000;
    const { streams, runs } = service({ idleMs: 50, now: () => now });
    await streams.configure("cam", { user: "admin", password: "tulipe" });
    const p = streams.frame("cam");
    runs[0]!.stdout.write(jpeg(1));
    await p;
    now += 10_000;
    await expect.poll(() => runs[0]!.child.killed, { timeout: 4_000 }).toBe(true);
    expect(streams.state("cam").running).toBe(false);
  });

  it("ffmpeg absent, ou flux refusé : message clair, sans le mot de passe", async () => {
    const { streams, runs } = service();
    await streams.configure("cam", { user: "admin", password: "tulipe" });
    const p = streams.frame("cam");
    runs[0]!.child.emit("error", Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT" }));
    await expect(p).rejects.toThrow(/ffmpeg n'est pas installé/);
    const q = streams.frame("cam");
    runs[1]!.stderr.write("[rtsp @ 0x1] method DESCRIBE failed: 401 Unauthorized\nrtsp://admin:tulipe@192.168.0.33:8554/x: Server returned 401\n");
    await new Promise((r) => setTimeout(r, 20));
    runs[1]!.child.emit("exit", 1);
    await expect(q).rejects.toThrow(/refuse l'identifiant ou le mot de passe/);
    expect(streams.state("cam").error).not.toContain("tulipe");
  });

  it("réglage fait avant le recensement des flux : complété tout seul, sans redemander le mot de passe", async () => {
    const { streams, store } = service();
    store.setSetting("camera.streams", { cam: { user: "admin", password: "tulipe", port: 8554, path: "/Streaming/Channels/102", codec: "H264", hd: null } });
    expect(streams.state("cam").video).toEqual([{ quality: "sd", codec: "H264" }]);
    expect((await streams.ready("cam")).video).toEqual([{ quality: "hd", codec: "H265" }, { quality: "sd", codec: "H264" }]);
    expect(store.setting<Record<string, { password: string }>>("camera.streams", {}).cam!.password).toBe("tulipe");
  });

  it("réglages fins : réception en UDP, et choix du flux en pleine définition parmi ceux recensés", async () => {
    const { streams, runs } = service();
    await streams.configure("cam", { user: "admin", password: "tulipe" });
    expect(streams.options("cam", { transport: "udp" }).transport).toBe("udp");
    void streams.frame("cam").catch(() => {});
    expect(runs[0]!.args.join(" ")).toContain("-rtsp_transport udp");
    expect(streams.options("cam", { hd: null }).video).toEqual([{ quality: "sd", codec: "H264" }]);
    expect(streams.options("cam", { hd: "/Streaming/Channels/101" }).paths.hd).toBe("/Streaming/Channels/101");
    expect(() => streams.options("cam", { hd: "/inconnu" })).toThrow(/n'a pas été trouvé/);
    // Un nouveau recensement garde le mode de réception choisi.
    expect((await streams.rescan("cam")).transport).toBe("udp");
  });

  it("sans réglage : refus", async () => {
    await expect(service().streams.frame("cam")).rejects.toThrow(/n'est pas réglé/);
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-hide_banner", "-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)("flux vidéo d'une caméra : avec le vrai ffmpeg", () => {
  it("les images sorties par ffmpeg sont bien découpées en JPEG complets", async () => {
    // Même sortie que pour une caméra (deux images par seconde, JPEG à la suite), mais depuis une mire.
    const dir = mkdtempSync(join(tmpdir(), "neohome-ffmpeg-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, "ffmpeg-mire.sh");
    writeFileSync(script, `#!/bin/sh\nexec ffmpeg -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=1280x720:rate=10 -an -vf "fps=2,scale='min(960,iw)':-2" -q:v 5 -f image2pipe -c:v mjpeg pipe:1\n`);
    chmodSync(script, 0o755);
    const store = new Store(":memory:");
    const streams = new CameraStreams({ store, hostOf: () => "192.168.0.33", ffmpeg: script, scan: async () => [{ path: "/Streaming/Channels/102", codec: "H264", width: 640, height: 360, fps: 15 }] });
    cleanup.push(() => streams.stop());
    await streams.configure("cam", { user: "admin", password: "tulipe" });
    const first = await streams.frame("cam");
    for (const f of [first, await new Promise<typeof first>((r) => setTimeout(() => r(streams.frame("cam")), 1_200))]) {
      expect(f.body.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      expect(f.body.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
      // Largeur ramenée à 960 points : lue dans l'en-tête JPEG (marqueur SOF0).
      const sof = f.body.indexOf(Buffer.from([0xff, 0xc0]));
      expect(f.body.readUInt16BE(sof + 7)).toBe(960);
      expect(f.body.readUInt16BE(sof + 5)).toBe(540);
    }
  }, 30_000);

  it("vidéo : en-tête, fragments image par image, et un écran arrivé en retard démarre sur une image clé", async () => {
    // Même emballage que pour une caméra (MP4 fragmenté, un fragment par image), depuis une mire en H.264.
    const dir = mkdtempSync(join(tmpdir(), "neohome-ffmpeg-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, "ffmpeg-mire.sh");
    writeFileSync(script, `#!/bin/sh\nexec ffmpeg -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=640x360:rate=10 -an -c:v libx264 -preset ultrafast -tune zerolatency -g 10 -pix_fmt yuv420p -f mp4 -movflags frag_every_frame+empty_moov+default_base_moof -flush_packets 1 pipe:1\n`);
    chmodSync(script, 0o755);
    const store = new Store(":memory:");
    const streams = new CameraStreams({ store, hostOf: () => "192.168.0.33", ffmpeg: script, lingerMs: 50, scan: async () => [{ path: "/Streaming/Channels/102", codec: "H264", width: 640, height: 360, fps: 15 }, { path: "/Streaming/Channels/101", codec: "H264", width: 2304, height: 1296, fps: 20 }] });
    cleanup.push(() => streams.stop());
    await streams.configure("cam", { user: "admin", password: "tulipe" });
    const viewer = () => {
      const got = { mime: "", init: null as Buffer | null, fragments: [] as Buffer[], ended: undefined as string | null | undefined };
      const sink: VideoSink = { meta: (m) => (got.mime = m.mime), init: (b) => (got.init = b), fragment: (b) => got.fragments.push(b), end: (e) => (got.ended = e) };
      return { got, off: streams.watch("cam", "hd", sink) };
    };
    const a = viewer();
    await expect.poll(() => a.got.fragments.length, { timeout: 15_000 }).toBeGreaterThan(14);
    expect(a.got.mime).toMatch(/^video\/mp4; codecs="avc1\.[0-9a-f]{6}"$/);
    expect(findBox(a.got.init!, ["moov"])).not.toBeNull();
    expect(startsWithKeyframe(a.got.fragments[0]!)).toBe(true);
    expect(a.got.fragments.slice(1, 10).some((f) => startsWithKeyframe(f))).toBe(false); // une image clé toutes les dix
    expect(streams.state("cam").running).toBe(true);

    // Deuxième écran : même lecture, et il reçoit tout de suite de quoi afficher.
    const b = viewer();
    expect(b.got.init).toEqual(a.got.init);
    expect(b.got.fragments.length).toBeGreaterThan(0);
    expect(startsWithKeyframe(b.got.fragments[0]!)).toBe(true);

    a.off();
    b.off();
    await expect.poll(() => streams.state("cam").running, { timeout: 3_000 }).toBe(false);
    expect(a.got.ended).toBeUndefined(); // parti de lui-même : pas de message de fin
  }, 30_000);

  it("découpage MP4 : boîtes reconstituées quel que soit le découpage des octets ; codecs H.264 et H.265 annoncés", () => {
    const box = (type: string, body: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from(type, "latin1"), body]).map((v, i, all) => (i < 4 ? (all.length >> (8 * (3 - i))) & 0xff : v)) as unknown as Buffer;
    const stream = Buffer.concat([box("ftyp", Buffer.alloc(12)), box("moov", Buffer.alloc(300, 1)), box("moof", Buffer.alloc(40, 2)), box("mdat", Buffer.alloc(5000, 3))]);
    const sp = new Mp4Splitter();
    const out = [];
    for (let i = 0; i < stream.length; i += 97) out.push(...sp.push(stream.subarray(i, i + 97)));
    expect(out.map((b) => `${b.type}:${b.data.length}`)).toEqual(["ftyp:20", "moov:308", "moof:48", "mdat:5008"]);
    expect(() => new Mp4Splitter().push(Buffer.from([0, 0, 0, 3, 1, 2, 3, 4]))).toThrow(/illisible/);
    // avcC : version, profil 0x64, compatibilité 0x00, niveau 0x28 → High 4.0.
    expect(mp4Mime(Buffer.concat([Buffer.from("....avcC", "latin1"), Buffer.from([1, 0x64, 0x00, 0x28])]))).toBe('video/mp4; codecs="avc1.640028"');
    // hvcC : Main, compatibilité 0x60000000, niveau 120, contrainte 0x90.
    expect(mp4Mime(Buffer.concat([Buffer.from("....hvcC", "latin1"), Buffer.from([1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 120, 0, 0, 0, 0])]))).toBe('video/mp4; codecs="hvc1.1.6.L120.90"');
    expect(mp4Mime(Buffer.from("rien de connu"))).toBeNull();
  });
});
