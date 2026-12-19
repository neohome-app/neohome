import { execFile, spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Store } from "./store/db.js";
import { Mp4Splitter, mp4Mime, startsWithKeyframe } from "./fmp4.js";
import { pickStreams, rtspUrl, RtspError, scanStreams, type FoundStream, type StreamSource } from "./rtsp.js";

/**
 * Image en direct des caméras qui ouvrent un flux vidéo local (RTSP, activé par « ONVIF » sur
 * les caméras Tuya / LSC) : NeoHome lit le flux avec ffmpeg et en tire deux images par seconde,
 * que les écrans viennent chercher. Rien ne passe par le cloud du fabricant.
 *
 * La vidéo fluide suit le même chemin, sans réencodage : ffmpeg remballe le flux de la caméra en
 * MP4 fragmenté, que le navigateur lit directement (pleine définition, toutes les images).
 *
 * ffmpeg ne tourne que tant que quelqu'un regarde : il démarre à la première image demandée et
 * s'arrête quelques secondes après la dernière. Identifiant et mot de passe du flux restent sur
 * le serveur (ils ne sont jamais renvoyés à l'interface).
 */

export interface StreamDef {
  user: string;
  password: string;
  port: number;
  path: string;
  codec: string | null;
  /** Flux en pleine définition (null : la caméra n'en a pas). */
  hd?: FoundStream | null;
  /** Tous les flux recensés sur la caméra (absent : recensement pas encore fait). */
  sources?: StreamSource[];
  /** Réception du flux : en TCP (sûr), ou en UDP (sans attente, mais des images peuvent se perdre en Wi-Fi). */
  transport?: "tcp" | "udp";
}

export type VideoQuality = "hd" | "sd";

export interface StreamState {
  configured: boolean;
  user: string | null;
  codec: string | null;
  running: boolean;
  error: string | null;
  /** Flux vidéo lisibles en continu, le meilleur d'abord. */
  video: Array<{ quality: VideoQuality; codec: string | null }>;
  /** Ce que la caméra propose (chemin, codec, taille) et ce qui est retenu : utile pour comprendre un flux absent. */
  sources: StreamSource[];
  paths: { sd: string | null; hd: string | null };
  transport: "tcp" | "udp";
}

/** Celui qui regarde la vidéo : reçoit le type du flux, son en-tête, puis les fragments. */
export interface VideoSink {
  meta(info: { mime: string }): void;
  init(data: Buffer): void;
  fragment(data: Buffer): void;
  /** Fin de la lecture (message d'erreur, ou null si l'arrêt est voulu). */
  end(error: string | null): void;
}

interface VideoRunner {
  child: ChildProcessWithoutNullStreams;
  splitter: Mp4Splitter;
  header: Buffer[];
  init: Buffer | null;
  mime: string | null;
  moof: Buffer | null;
  /** Fragments depuis la dernière image clé : un nouvel écran démarre dessus sans attendre. */
  gop: Buffer[];
  gopBytes: number;
  sinks: Set<VideoSink>;
  stderr: string;
  linger: ReturnType<typeof setTimeout> | null;
}

interface Runner {
  child: ChildProcessWithoutNullStreams;
  buf: Buffer;
  frame: { body: Buffer; at: number } | null;
  wantedAt: number;
  startedAt: number;
  stderr: string;
  waiters: Array<(f: { body: Buffer; at: number } | null) => void>;
}

export interface CameraStreamsOptions {
  store: Store;
  /** Adresse actuelle de la caméra sur le réseau (elle peut changer), ou null si elle est inconnue. */
  hostOf: (deviceId: string) => string | null;
  /** Port du flux quand on ne le connaît pas encore (8554 sur les caméras Tuya). */
  defaultPort?: number;
  ffmpeg?: string;
  spawn?: typeof nodeSpawn;
  /** Programme ffprobe, pour mesurer la taille des flux (par défaut : celui qui accompagne ffmpeg). */
  ffprobe?: string;
  /** Recensement des flux de la caméra (remplacé dans les tests). */
  scan?: (t: { host: string; port: number; user: string; password: string }) => Promise<StreamSource[]>;
  /** Arrêt de la lecture après ce délai sans personne qui regarde. */
  idleMs?: number;
  /** Attendre la fin du recensement lancé par `ready` (tests) au lieu de le laisser en arrière-plan. */
  awaitScan?: boolean;
  /** Délai avant d'arrêter la vidéo une fois le dernier écran parti. */
  lingerMs?: number;
  /** Attente maximale de la première image. */
  firstFrameMs?: number;
  now?: () => number;
  log?: { warn: (m: string) => void };
}

const SETTING = "camera.streams";
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const MAX_BUFFER = 8 * 1024 * 1024;
const MAX_GOP = 24 * 1024 * 1024;

export class CameraStreams {
  private runners = new Map<string, Runner>();
  private videos = new Map<string, VideoRunner>();
  private errors = new Map<string, string>();
  private sweep: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: CameraStreamsOptions) {
    this.now = opts.now ?? Date.now;
  }

  private defs(): Record<string, StreamDef> {
    return this.opts.store.setting<Record<string, StreamDef>>(SETTING, {});
  }

  state(deviceId: string): StreamState {
    const d = this.defs()[deviceId];
    const video: StreamState["video"] = d ? [...(d.hd ? [{ quality: "hd" as const, codec: d.hd.codec }] : []), { quality: "sd" as const, codec: d.codec }] : [];
    const running = this.runners.has(deviceId) || this.videos.has(`${deviceId} hd`) || this.videos.has(`${deviceId} sd`);
    return { configured: Boolean(d), user: d?.user ?? null, codec: d?.codec ?? null, running, error: this.errors.get(deviceId) ?? null, video, sources: d?.sources ?? [], paths: { sd: d?.path ?? null, hd: d?.hd?.path ?? null }, transport: d?.transport ?? "tcp" };
  }

  /** L'état, après avoir recensé une fois les flux de la caméra (réglages faits avant qu'on sache le faire). */
  async ready(deviceId: string): Promise<StreamState> {
    const d = this.defs()[deviceId];
    // En arrière-plan (le recensement prend quelques secondes), et pas plus d'un essai toutes les cinq minutes.
    if (d && d.sources === undefined && !this.scanning.has(deviceId) && this.now() - (this.scanTried.get(deviceId) ?? -Infinity) > 5 * 60_000) {
      this.scanTried.set(deviceId, this.now());
      const done = this.rescan(deviceId).catch((e: Error) => void this.opts.log?.warn(`Caméra ${deviceId} : recensement des flux impossible (${e.message})`));
      if (this.opts.awaitScan) await done;
    }
    return this.state(deviceId);
  }

  private scanning = new Set<string>();
  private scanTried = new Map<string, number>();

  /** Taille, cadence et codec d'un flux, par une courte lecture d'essai (ffprobe). */
  private measure(target: { host: string; port: number; user: string; password: string }, path: string): Promise<Partial<StreamSource> | null> {
    const ffprobe = this.opts.ffprobe ?? (this.opts.ffmpeg && /ffmpeg$/.test(this.opts.ffmpeg) ? this.opts.ffmpeg.replace(/ffmpeg$/, "ffprobe") : "ffprobe");
    return new Promise((resolve) => {
      execFile(ffprobe, ["-v", "error", "-rtsp_transport", "tcp", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,avg_frame_rate", "-of", "json", rtspUrl({ ...target, path })], { timeout: 12_000 }, (err, stdout) => {
        if (err) return resolve(null);
        try {
          const st = (JSON.parse(stdout) as { streams?: Array<{ codec_name?: string; width?: number; height?: number; avg_frame_rate?: string }> }).streams?.[0];
          if (!st?.width || !st.height) return resolve(null);
          const [n, d] = (st.avg_frame_rate ?? "").split("/").map(Number);
          const codec = st.codec_name === "h264" ? "H264" : st.codec_name === "hevc" ? "H265" : (st.codec_name?.toUpperCase() ?? null);
          resolve({ width: st.width, height: st.height, fps: n && d ? Math.round((n / d) * 10) / 10 : null, ...(codec ? { codec } : {}) });
        } catch {
          resolve(null);
        }
      });
    });
  }

  private scan(target: { host: string; port: number; user: string; password: string }): Promise<StreamSource[]> {
    return this.opts.scan ? this.opts.scan(target) : scanStreams(target, { measure: (path) => this.measure(target, path) });
  }

  private keep(deviceId: string, base: Pick<StreamDef, "user" | "password" | "port" | "transport">, sources: StreamSource[]) {
    const { sd, hd } = pickStreams(sources);
    this.halt(deviceId);
    for (const q of ["hd", "sd"]) this.haltVideo(`${deviceId} ${q}`, null);
    this.errors.delete(deviceId);
    this.opts.store.setSetting(SETTING, { ...this.defs(), [deviceId]: { ...base, path: sd.path, codec: sd.codec, hd: hd ? { path: hd.path, codec: hd.codec } : null, sources } });
  }

  /** Vérifie l'identifiant et le mot de passe sur la caméra, recense ses flux, et garde le tout. */
  async configure(deviceId: string, input: { user: string; password: string; port?: number }): Promise<StreamState> {
    const host = this.opts.hostOf(deviceId);
    if (!host) throw new RtspError("Adresse de la caméra inconnue", 409);
    const old = this.defs()[deviceId];
    const port = input.port ?? old?.port ?? this.opts.defaultPort ?? 8554;
    this.keep(deviceId, { user: input.user, password: input.password, port, transport: old?.transport }, await this.scan({ host, port, user: input.user, password: input.password }));
    return this.state(deviceId);
  }

  /** Recense de nouveau les flux de la caméra, avec l'identifiant et le mot de passe déjà gardés. */
  async rescan(deviceId: string): Promise<StreamState> {
    const d = this.defs()[deviceId];
    const host = this.opts.hostOf(deviceId);
    if (!d) throw new RtspError("Le flux vidéo de cette caméra n'est pas réglé", 409);
    if (!host) throw new RtspError("Adresse de la caméra inconnue", 409);
    this.scanning.add(deviceId);
    try {
      this.keep(deviceId, { user: d.user, password: d.password, port: d.port, transport: d.transport }, await this.scan({ host, port: d.port, user: d.user, password: d.password }));
    } finally {
      this.scanning.delete(deviceId);
    }
    return this.state(deviceId);
  }

  /** Réglages fins : mode de réception, et quel flux recensé sert de pleine définition ou de flux léger. */
  options(deviceId: string, input: { transport?: "tcp" | "udp"; hd?: string | null; sd?: string }): StreamState {
    const d = this.defs()[deviceId];
    if (!d) throw new RtspError("Le flux vidéo de cette caméra n'est pas réglé", 409);
    const source = (path: string) => {
      const s = (d.sources ?? []).find((x) => x.path === path);
      if (!s) throw new RtspError("Ce flux n'a pas été trouvé sur la caméra", 400);
      return s;
    };
    const next: StreamDef = { ...d };
    if (input.transport) next.transport = input.transport;
    if (input.hd !== undefined) next.hd = input.hd === null ? null : { path: source(input.hd).path, codec: source(input.hd).codec };
    if (input.sd !== undefined) (next.path = source(input.sd).path), (next.codec = source(input.sd).codec);
    this.halt(deviceId);
    for (const q of ["hd", "sd"]) this.haltVideo(`${deviceId} ${q}`, null);
    this.opts.store.setSetting(SETTING, { ...this.defs(), [deviceId]: next });
    return this.state(deviceId);
  }

  forget(deviceId: string) {
    this.halt(deviceId);
    for (const q of ["hd", "sd"]) this.haltVideo(`${deviceId} ${q}`, null);
    this.errors.delete(deviceId);
    const { [deviceId]: _gone, ...rest } = this.defs();
    this.opts.store.setSetting(SETTING, rest);
  }

  /** La dernière image de la caméra ; lance la lecture du flux si elle ne tourne pas. */
  async frame(deviceId: string): Promise<{ body: Buffer; at: number }> {
    const def = this.defs()[deviceId];
    if (!def) throw new RtspError("Le flux vidéo de cette caméra n'est pas réglé", 409);
    const r = this.runners.get(deviceId) ?? this.start(deviceId, def);
    r.wantedAt = this.now();
    if (r.frame && this.now() - r.frame.at < 5_000) return r.frame;
    const f = await new Promise<{ body: Buffer; at: number } | null>((resolve) => {
      const t = setTimeout(() => resolve(null), this.opts.firstFrameMs ?? 15_000);
      r.waiters.push((x) => (clearTimeout(t), resolve(x)));
    });
    if (f) return f;
    throw new RtspError(this.errors.get(deviceId) ?? "La caméra n'envoie pas d'image", 504);
  }

  stop() {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
    for (const id of [...this.runners.keys()]) this.halt(id);
    for (const key of [...this.videos.keys()]) this.haltVideo(key, null);
  }

  /* ---------------- Vidéo en continu (MP4 fragmenté, sans réencodage) ---------------- */

  /**
   * Regarde la vidéo d'une caméra. La lecture du flux démarre au premier écran et s'arrête peu
   * après le dernier ; tous les écrans partagent la même. Rend la fonction qui arrête de regarder.
   */
  watch(deviceId: string, quality: VideoQuality, sink: VideoSink): () => void {
    const def = this.defs()[deviceId];
    if (!def) throw new RtspError("Le flux vidéo de cette caméra n'est pas réglé", 409);
    const source = quality === "hd" ? def.hd : { path: def.path, codec: def.codec };
    if (!source) throw new RtspError("Cette caméra n'a pas de flux en pleine définition", 404);
    const key = `${deviceId} ${quality}`;
    const v = this.videos.get(key) ?? this.startVideo(key, deviceId, def, source);
    if (v.linger) clearTimeout(v.linger);
    v.linger = null;
    v.sinks.add(sink);
    if (v.init && v.mime) {
      sink.meta({ mime: v.mime });
      sink.init(v.init);
      for (const f of v.gop) sink.fragment(f);
    }
    return () => {
      if (!v.sinks.delete(sink) || v.sinks.size || this.videos.get(key) !== v) return;
      v.linger = setTimeout(() => this.videos.get(key) === v && !v.sinks.size && this.haltVideo(key, null), this.opts.lingerMs ?? 3_000);
      v.linger.unref?.();
    };
  }

  private haltVideo(key: string, error: string | null) {
    const v = this.videos.get(key);
    if (!v) return;
    this.videos.delete(key);
    if (v.linger) clearTimeout(v.linger);
    v.child.kill("SIGKILL");
    for (const s of [...v.sinks]) s.end(error);
    v.sinks.clear();
  }

  private startVideo(key: string, deviceId: string, def: StreamDef, source: FoundStream): VideoRunner {
    const host = this.opts.hostOf(deviceId);
    if (!host) throw new RtspError("Adresse de la caméra inconnue", 409);
    // La vidéo est recopiée telle quelle (aucun calcul d'image) : un fragment par image, envoyé aussitôt.
    const args = ["-hide_banner", "-loglevel", "error", "-fflags", "nobuffer", "-flags", "low_delay", "-rtsp_transport", def.transport ?? "tcp", "-i", rtspUrl({ host, port: def.port, path: source.path, user: def.user, password: def.password }), "-an", "-c:v", "copy", ...(source.codec === "H265" ? ["-tag:v", "hvc1"] : []), "-f", "mp4", "-movflags", "frag_every_frame+empty_moov+default_base_moof", "-flush_packets", "1", "pipe:1"];
    const child = (this.opts.spawn ?? nodeSpawn)(this.opts.ffmpeg ?? "ffmpeg", args, { stdio: ["pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
    const v: VideoRunner = { child, splitter: new Mp4Splitter(), header: [], init: null, mime: null, moof: null, gop: [], gopBytes: 0, sinks: new Set(), stderr: "", linger: null };
    this.videos.set(key, v);
    const end = (message: string) => {
      if (this.videos.get(key) !== v) return;
      const clean = message.replace(/rtsp:\/\/[^\s@]*@/g, "rtsp://");
      this.opts.log?.warn(`Caméra ${deviceId} (vidéo) : ${clean}`);
      this.haltVideo(key, clean);
    };
    child.once("error", (e) => end((e as NodeJS.ErrnoException).code === "ENOENT" ? "ffmpeg n'est pas installé sur ce serveur (sudo apt install ffmpeg)" : `Lecture du flux impossible (${e.message})`));
    child.stderr.on("data", (d: Buffer) => (v.stderr = (v.stderr + d.toString("utf8")).slice(-600)));
    child.once("exit", () => end(/401|Unauthorized/i.test(v.stderr) ? "La caméra refuse l'identifiant ou le mot de passe du flux vidéo" : v.init ? "Le flux vidéo s'est interrompu" : `La caméra n'envoie pas de vidéo${v.stderr.trim() ? ` (${v.stderr.trim().split("\n").at(-1)})` : ""}`));
    child.stdout.on("data", (d: Buffer) => {
      let boxes;
      try {
        boxes = v.splitter.push(d);
      } catch (e) {
        return end((e as Error).message);
      }
      for (const box of boxes) {
        if (box.type === "ftyp" || box.type === "moov") {
          v.header.push(box.data);
          if (box.type !== "moov") continue;
          v.init = Buffer.concat(v.header);
          v.mime = mp4Mime(v.init);
          if (!v.mime) return end("Format vidéo de la caméra non reconnu");
          for (const s of v.sinks) (s.meta({ mime: v.mime }), s.init(v.init));
        } else if (box.type === "moof") {
          v.moof = box.data;
        } else if (box.type === "mdat" && v.moof && v.init) {
          const key = startsWithKeyframe(v.moof);
          const fragment = Buffer.concat([v.moof, box.data]);
          v.moof = null;
          if (key) (v.gop = []), (v.gopBytes = 0);
          else if (!v.gop.length) continue; // avant la première image clé : rien d'affichable
          // Une caméra qui n'envoie plus d'image clé ne doit pas remplir la mémoire.
          if (v.gopBytes + fragment.length <= MAX_GOP) (v.gop.push(fragment), (v.gopBytes += fragment.length));
          for (const s of v.sinks) s.fragment(fragment);
        }
      }
    });
    return v;
  }

  private halt(deviceId: string) {
    const r = this.runners.get(deviceId);
    if (!r) return;
    this.runners.delete(deviceId);
    r.child.kill("SIGKILL");
    for (const w of r.waiters.splice(0)) w(null);
  }

  private start(deviceId: string, def: StreamDef): Runner {
    const host = this.opts.hostOf(deviceId);
    if (!host) throw new RtspError("Adresse de la caméra inconnue", 409);
    // Deux images par seconde, 960 points de large au plus : lisible sur un téléphone, léger pour un Raspberry Pi.
    const args = ["-hide_banner", "-loglevel", "error", "-fflags", "nobuffer", "-flags", "low_delay", "-rtsp_transport", def.transport ?? "tcp", "-i", rtspUrl({ host, port: def.port, path: def.path, user: def.user, password: def.password }), "-an", "-vf", "fps=2,scale='min(960,iw)':-2", "-q:v", "5", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"];
    const child = (this.opts.spawn ?? nodeSpawn)(this.opts.ffmpeg ?? "ffmpeg", args, { stdio: ["pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
    const r: Runner = { child, buf: Buffer.alloc(0), frame: null, wantedAt: this.now(), startedAt: this.now(), stderr: "", waiters: [] };
    this.runners.set(deviceId, r);
    this.errors.delete(deviceId);
    const end = (message: string) => {
      if (this.runners.get(deviceId) !== r) return;
      // Les identifiants du flux ne doivent pas ressortir dans un message d'erreur.
      const clean = message.replace(/rtsp:\/\/[^\s@]*@/g, "rtsp://");
      this.errors.set(deviceId, clean);
      this.opts.log?.warn(`Caméra ${deviceId} : ${clean}`);
      this.runners.delete(deviceId);
      for (const w of r.waiters.splice(0)) w(null);
    };
    child.once("error", (e) => end((e as NodeJS.ErrnoException).code === "ENOENT" ? "ffmpeg n'est pas installé sur ce serveur (sudo apt install ffmpeg)" : `Lecture du flux impossible (${e.message})`));
    child.stderr.on("data", (d: Buffer) => (r.stderr = (r.stderr + d.toString("utf8")).slice(-600)));
    child.once("exit", () => end(/401|Unauthorized/i.test(r.stderr) ? "La caméra refuse l'identifiant ou le mot de passe du flux vidéo" : r.frame ? "Le flux vidéo s'est interrompu" : `La caméra n'envoie pas d'image${r.stderr.trim() ? ` (${r.stderr.trim().split("\n").at(-1)})` : ""}`));
    child.stdout.on("data", (d: Buffer) => {
      r.buf = r.buf.length ? Buffer.concat([r.buf, d]) : d;
      for (;;) {
        const a = r.buf.indexOf(SOI);
        const b = a < 0 ? -1 : r.buf.indexOf(EOI, a + 2);
        if (b < 0) break;
        r.frame = { body: Buffer.from(r.buf.subarray(a, b + 2)), at: this.now() };
        r.buf = r.buf.subarray(b + 2);
        this.errors.delete(deviceId);
        for (const w of r.waiters.splice(0)) w(r.frame);
      }
      if (r.buf.length > MAX_BUFFER) r.buf = Buffer.alloc(0);
    });
    this.sweep ??= setInterval(() => this.tidy(), 2_000);
    this.sweep.unref?.();
    return r;
  }

  /** Arrête les lectures que plus personne ne regarde, et celles qui se sont figées. */
  private tidy() {
    const idle = this.opts.idleMs ?? 15_000;
    for (const [id, r] of this.runners) {
      const stale = this.now() - (r.frame?.at ?? r.startedAt) > 30_000;
      if (this.now() - r.wantedAt > idle || stale) this.halt(id);
    }
    if (!this.runners.size && this.sweep) {
      clearInterval(this.sweep);
      this.sweep = null;
    }
  }
}
