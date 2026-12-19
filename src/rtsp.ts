import { createHash, randomBytes } from "node:crypto";
import { connect } from "node:net";

/**
 * Le strict nécessaire de RTSP pour trouver le flux vidéo d'une caméra sur le réseau de la
 * maison : demander la description d'un flux (DESCRIBE), avec identifiant et mot de passe quand
 * la caméra les exige (Digest ou Basic). La vidéo elle-même est lue par ffmpeg.
 */

export class RtspError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
    this.name = "RtspError";
  }
}

export interface RtspTarget {
  host: string;
  port: number;
  path: string;
  user?: string;
  password?: string;
  timeoutMs?: number;
}

const md5 = (s: string) => createHash("md5").update(s).digest("hex");

/** En-tête d'autorisation répondant au défi de la caméra (Digest de préférence). */
export function rtspAuthorization(challenges: string[], method: string, uri: string, user: string, password: string, cnonce = randomBytes(8).toString("hex")): string | null {
  const digest = challenges.find((c) => /^digest\s/i.test(c));
  if (digest) {
    const field = (name: string) => new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^,\\s]+))`, "i").exec(digest)?.slice(1).find((v) => v !== undefined);
    const realm = field("realm") ?? "";
    const nonce = field("nonce") ?? "";
    const qop = (field("qop") ?? "").split(",").map((q) => q.trim()).includes("auth") ? "auth" : null;
    const ha1 = md5(`${user}:${realm}:${password}`);
    const ha2 = md5(`${method}:${uri}`);
    const response = qop ? md5(`${ha1}:${nonce}:00000001:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${nonce}:${ha2}`);
    const opaque = field("opaque");
    return `Digest username="${user}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"${qop ? `, qop=${qop}, nc=00000001, cnonce="${cnonce}"` : ""}${opaque ? `, opaque="${opaque}"` : ""}`;
  }
  if (challenges.some((c) => /^basic\b/i.test(c))) return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  return null;
}

interface RtspReply {
  status: number;
  headers: Array<[string, string]>;
  body: string;
}

function exchange(t: RtspTarget, request: string): Promise<RtspReply> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: t.host, port: t.port });
    let buf = Buffer.alloc(0);
    const fail = (err: Error) => (socket.destroy(), reject(err));
    socket.setTimeout(t.timeoutMs ?? 5_000, () => fail(new RtspError("La caméra ne répond pas sur son flux vidéo", 504)));
    socket.once("error", (e) => fail(new RtspError(/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test((e as NodeJS.ErrnoException).code ?? "") ? "La caméra n'ouvre pas de flux vidéo sur le réseau" : `Flux vidéo injoignable (${e.message})`, 502)));
    socket.once("connect", () => socket.write(request));
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const lines = buf.subarray(0, end).toString("latin1").split("\r\n");
      const status = Number(/^RTSP\/\d\.\d (\d{3})/.exec(lines[0] ?? "")?.[1]);
      if (!status) return fail(new RtspError("Réponse inattendue sur le port vidéo de la caméra"));
      const headers = lines.slice(1).map((l) => [l.slice(0, l.indexOf(":")).trim().toLowerCase(), l.slice(l.indexOf(":") + 1).trim()] as [string, string]);
      const length = Number(headers.find(([k]) => k === "content-length")?.[1] ?? 0);
      if (buf.length < end + 4 + length) return;
      socket.destroy();
      resolve({ status, headers, body: buf.subarray(end + 4, end + 4 + length).toString("utf8") });
    });
  });
}

/** Demande la description d'un flux. Rend le code de réponse (200, 401, 404…) et la description SDP. */
export async function rtspDescribe(t: RtspTarget): Promise<{ status: number; sdp: string }> {
  const uri = `rtsp://${t.host}:${t.port}${t.path}`;
  const ask = (auth?: string | null) => exchange(t, `DESCRIBE ${uri} RTSP/1.0\r\nCSeq: ${auth ? 2 : 1}\r\nUser-Agent: NeoHome\r\nAccept: application/sdp\r\n${auth ? `Authorization: ${auth}\r\n` : ""}\r\n`);
  let r = await ask();
  if (r.status === 401 && t.user !== undefined) {
    const auth = rtspAuthorization(r.headers.filter(([k]) => k === "www-authenticate").map(([, v]) => v), "DESCRIBE", uri, t.user, t.password ?? "");
    if (auth) r = await ask(auth);
  }
  return { status: r.status, sdp: r.body };
}

/** Chemins de flux usuels, le flux léger d'abord (celui qu'un petit serveur décode sans peine). */
export const RTSP_PATHS = ["/Streaming/Channels/102", "/Streaming/Channels/101", "/stream_1", "/stream_0", "/stream2", "/stream1", "/live/ch1", "/live/ch0", "/ch1", "/ch0", "/"] as const;

export interface FoundStream {
  path: string;
  /** « H264 », « H265 »… d'après la description du flux. */
  codec: string | null;
}

/** Cherche un flux lisible sur la caméra. Mot de passe refusé et flux absent donnent des erreurs distinctes. */
export async function findStream(t: Omit<RtspTarget, "path">, describe: typeof rtspDescribe = rtspDescribe): Promise<FoundStream> {
  let refused = 0;
  for (const path of RTSP_PATHS) {
    const r = await describe({ ...t, path });
    if (r.status === 200) return { path, codec: codecOf(r.sdp) };
    if (r.status === 401 || r.status === 403) {
      // Deux refus d'affilée : inutile d'insister, c'est l'identifiant ou le mot de passe.
      if (++refused >= 2) break;
    }
  }
  if (refused) throw new RtspError("La caméra refuse l'identifiant ou le mot de passe du flux vidéo", 401);
  throw new RtspError("Aucun flux vidéo trouvé sur la caméra", 404);
}

/** Le flux en pleine définition qui va avec un flux léger, quand la caméra suit une numérotation connue. */
const HD_OF: Record<string, string> = { "/Streaming/Channels/102": "/Streaming/Channels/101", "/Streaming/Channels/2": "/Streaming/Channels/1", "/stream_1": "/stream_0", "/stream2": "/stream1", "/live/ch1": "/live/ch0", "/ch1": "/ch0", "/live/sub": "/live/main", "/sub": "/main", "/av0_1": "/av0_0", "/onvif2": "/onvif1", "/video2": "/video1", "/12": "/11", "/1": "/0" };
const codecOf = (sdp: string) => /a=rtpmap:\d+ (H26[45]|HEVC|JPEG|MP4V-ES)/i.exec(sdp)?.[1]?.toUpperCase().replace("HEVC", "H265") ?? null;

/** Un flux vidéo que la caméra propose. Taille et cadence viennent d'une lecture d'essai (null si elle n'a pas pu se faire). */
export interface StreamSource extends FoundStream {
  width: number | null;
  height: number | null;
  fps: number | null;
}

/** Tous les chemins essayés : ceux de RTSP_PATHS, puis les autres numérotations courantes. */
export const RTSP_CANDIDATES: readonly string[] = [...RTSP_PATHS, "/Streaming/Channels/1", "/Streaming/Channels/2", "/101", "/102", "/stream0", "/stream", "/live", "/live/main", "/live/sub", "/main", "/sub", "/av0_0", "/av0_1", "/onvif1", "/onvif2", "/video1", "/video2", "/media/video1", "/media/video2", "/11", "/12", "/0", "/1", "/h264", "/h265", "/unicast", "/cam/realmonitor?channel=1&subtype=0", "/cam/realmonitor?channel=1&subtype=1", "/h264Preview_01_main", "/h264Preview_01_sub"];

/** Ce qui distingue un flux d'un autre dans sa description (certaines caméras répondent la même chose à tous les chemins). */
const signature = (sdp: string) => sdp.split(/\r?\n/).filter((l) => /^(m=|a=rtpmap|a=fmtp|a=framesize|a=x-dimensions|a=control)/.test(l)).map((l) => l.replace(/^a=control:.*\/([^/]*)$/, "a=control:$1")).join("|");

/**
 * Recense les flux de la caméra : chaque chemin connu est essayé, les réponses identiques ne
 * comptent qu'une fois, et `measure` (une lecture d'essai) donne la taille de chacun.
 */
export async function scanStreams(t: Omit<RtspTarget, "path">, opts: { describe?: typeof rtspDescribe; measure?: (path: string) => Promise<Partial<StreamSource> | null>; max?: number } = {}): Promise<StreamSource[]> {
  const describe = opts.describe ?? rtspDescribe;
  const found = new Map<string, StreamSource>();
  let refused = 0;
  let tried = 0;
  for (const path of RTSP_CANDIDATES) {
    if (found.size >= (opts.max ?? 6)) break;
    let r;
    try {
      r = await describe({ ...t, path });
    } catch (err) {
      // Port fermé dès le premier essai : la caméra n'a pas de flux. Ensuite, un raté isolé n'arrête pas la recherche.
      if (!tried) throw err;
      continue;
    }
    tried++;
    if (r.status === 200) {
      // Flux distincts seulement ; le chemin lui-même départage deux descriptions vides.
      const key = signature(r.sdp) || path;
      if (!found.has(key)) found.set(key, { path, codec: codecOf(r.sdp), width: null, height: null, fps: null });
    } else if ((r.status === 401 || r.status === 403) && !found.size && ++refused >= 2) {
      throw new RtspError("La caméra refuse l'identifiant ou le mot de passe du flux vidéo", 401);
    }
  }
  if (!found.size) throw refused ? new RtspError("La caméra refuse l'identifiant ou le mot de passe du flux vidéo", 401) : new RtspError("Aucun flux vidéo trouvé sur la caméra", 404);
  const sources = [...found.values()];
  if (opts.measure) {
    for (const s of sources) Object.assign(s, (await opts.measure(s.path).catch(() => null)) ?? {});
  }
  return sources;
}

const pixels = (s: StreamSource) => (s.width ?? 0) * (s.height ?? 0);

/**
 * Parmi les flux recensés : le plus léger (images fixes, petits écrans) et, s'il y en a un plus
 * grand, la pleine définition. Sans mesure, on se fie à la numérotation des chemins.
 */
export function pickStreams(sources: StreamSource[]): { sd: StreamSource; hd: StreamSource | null } {
  if (!sources.length) throw new RtspError("Aucun flux vidéo trouvé sur la caméra", 404);
  const sized = sources.filter((s) => pixels(s) > 0).sort((a, b) => pixels(a) - pixels(b));
  if (sized.length) {
    const sd = sized[0]!;
    const hd = sized.at(-1)!;
    return { sd, hd: pixels(hd) > pixels(sd) ? hd : null };
  }
  const sd = sources.find((s) => HD_OF[s.path] && sources.some((x) => x.path === HD_OF[s.path])) ?? sources[0]!;
  return { sd, hd: sources.find((s) => s.path === HD_OF[sd.path]) ?? null };
}

/** Adresse complète du flux pour ffmpeg (identifiants compris : à ne jamais afficher). */
export const rtspUrl = (t: RtspTarget) => `rtsp://${t.user ? `${encodeURIComponent(t.user)}${t.password ? `:${encodeURIComponent(t.password)}` : ""}@` : ""}${t.host}:${t.port}${t.path}`;
