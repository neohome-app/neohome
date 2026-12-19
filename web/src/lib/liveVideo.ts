import { tr } from "./i18n";
/**
 * Lecture de la vidéo en direct d'une caméra dans une balise <video> : NeoHome envoie le flux de
 * la caméra en MP4 fragmenté, le navigateur le lit au fur et à mesure (Media Source Extensions,
 * ou ManagedMediaSource sur iPhone) en restant collé au direct.
 */

type MediaSourceCtor = typeof MediaSource;
const mediaSource = (): MediaSourceCtor | null => (window as unknown as { ManagedMediaSource?: MediaSourceCtor }).ManagedMediaSource ?? window.MediaSource ?? null;

/** Type générique d'un codec, pour savoir avant de commencer si ce navigateur saura le lire. */
const PROBE: Record<string, string> = { H264: 'video/mp4; codecs="avc1.640028"', H265: 'video/mp4; codecs="hvc1.1.6.L120.90"' };

/** Ce navigateur sait-il lire en continu une vidéo de ce codec ? */
export function canPlayLive(codec: string | null): boolean {
  const MS = mediaSource();
  if (!MS || typeof ReadableStream === "undefined") return false;
  const mime = PROBE[codec ?? "H264"];
  return Boolean(mime && MS.isTypeSupported(mime));
}

export class LiveVideoError extends Error {
  constructor(
    message: string,
    /** Le navigateur ne sait pas lire ce flux : inutile de réessayer tel quel. */
    readonly unsupported = false,
  ) {
    super(message);
  }
}

/**
 * Joue la vidéo jusqu'à ce qu'on l'arrête (signal) ou qu'elle s'interrompe (erreur levée).
 * `onPlaying` est appelé quand la première image s'affiche.
 */
export async function playLive(video: HTMLVideoElement, url: string, signal: AbortSignal, onPlaying: () => void): Promise<void> {
  const MS = mediaSource();
  if (!MS) throw new LiveVideoError(tr("Ce navigateur ne lit pas la vidéo en direct"), true);
  const res = await fetch(url, { credentials: "same-origin", signal });
  if (!res.ok || !res.body) throw new LiveVideoError(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? tr("Erreur {status}", { status: res.status }));
  const reader = res.body.getReader();
  const ms = new MS();
  let sb: SourceBuffer | null = null;
  let objectUrl = "";
  let playing = false;
  const cleanup = () => {
    void reader.cancel().catch(() => {});
    video.removeAttribute("src");
    video.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  };
  signal.addEventListener("abort", cleanup, { once: true });

  const settle = () => new Promise<void>((resolve, reject) => {
    if (!sb!.updating) return resolve();
    sb!.addEventListener("updateend", () => resolve(), { once: true });
    sb!.addEventListener("error", () => reject(new LiveVideoError(tr("Le navigateur n'arrive pas à lire cette vidéo"), true)), { once: true });
  });
  const append = async (data: Uint8Array) => {
    await settle();
    sb!.appendBuffer(data as BufferSource);
    await settle();
  };
  /** Reste collé au direct, et ne garde que les dernières secondes en mémoire. */
  const follow = async () => {
    const b = video.buffered;
    if (!b.length) return;
    const start = b.start(0);
    const end = b.end(b.length - 1);
    const lag = end - video.currentTime;
    // Gros retard : on saute au direct. Petit retard : on le rattrape en douceur, sans saccade.
    if (video.currentTime < start || lag > 1.2) video.currentTime = Math.max(start, end - 0.12);
    else if (lag > 0.7) video.playbackRate = 1.35;
    else if (lag > 0.4) video.playbackRate = 1.12;
    else if (lag < 0.25) video.playbackRate = 1;
    if (video.paused) void video.play().catch(() => {});
    if (!playing && video.readyState >= 2) (playing = true), onPlaying();
    if (end - start > 30 && !sb!.updating) {
      sb!.remove(start, end - 10);
      await settle();
    }
  };

  let pending = new Uint8Array(0);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new LiveVideoError(tr("La vidéo s'est interrompue"));
      const merged = new Uint8Array(pending.length + value.length);
      merged.set(pending);
      merged.set(value, pending.length);
      pending = merged;
      while (pending.length >= 5) {
        const size = new DataView(pending.buffer, pending.byteOffset).getUint32(1);
        if (pending.length < 5 + size) break;
        const type = pending[0];
        const body = pending.slice(5, 5 + size);
        pending = pending.slice(5 + size);
        if (type === 0) {
          const { mime } = JSON.parse(new TextDecoder().decode(body)) as { mime: string };
          if (!MS.isTypeSupported(mime)) throw new LiveVideoError(tr("Ce navigateur ne lit pas le format vidéo de la caméra"), true);
          (video as HTMLVideoElement & { disableRemotePlayback: boolean }).disableRemotePlayback = true;
          objectUrl = URL.createObjectURL(ms);
          video.src = objectUrl;
          await new Promise<void>((r) => ms.addEventListener("sourceopen", () => r(), { once: true }));
          sb = ms.addSourceBuffer(mime);
          sb.mode = "segments";
        } else if (type === 1 && sb) {
          await append(body);
        } else if (type === 2 && sb) {
          await append(body);
          await follow();
        } else if (type === 3) {
          throw new LiveVideoError((JSON.parse(new TextDecoder().decode(body)) as { error: string | null }).error ?? tr("La vidéo s'est arrêtée"));
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", cleanup);
    cleanup();
  }
}
