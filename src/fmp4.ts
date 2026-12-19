/**
 * MP4 fragmenté, tel que ffmpeg l'écrit en continu : un en-tête (ftyp + moov), puis des fragments
 * (moof + mdat). NeoHome le découpe pour l'envoyer aux navigateurs, qui le lisent tel quel
 * (Media Source Extensions) : la vidéo de la caméra n'est pas réencodée.
 */

export interface Mp4Box {
  type: string;
  data: Buffer;
}

/** Découpe un flux d'octets en boîtes MP4 complètes, au fil de l'eau. */
export class Mp4Splitter {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Mp4Box[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: Mp4Box[] = [];
    while (this.buf.length >= 8) {
      let size = this.buf.readUInt32BE(0);
      if (size === 1) {
        if (this.buf.length < 16) break;
        size = Number(this.buf.readBigUInt64BE(8));
      }
      if (size < 8) throw new Error("Flux vidéo illisible (boîte MP4 invalide)");
      if (this.buf.length < size) break;
      out.push({ type: this.buf.toString("latin1", 4, 8), data: Buffer.from(this.buf.subarray(0, size)) });
      this.buf = this.buf.subarray(size);
    }
    return out;
  }
}

/** Cherche une boîte par son nom, en descendant dans les boîtes qui en contiennent d'autres. */
export function findBox(data: Buffer, path: string[], start = 0, end = data.length): Buffer | null {
  const [name, ...rest] = path;
  let o = start;
  while (o + 8 <= end) {
    const size = data.readUInt32BE(o);
    if (size < 8 || o + size > end) return null;
    if (data.toString("latin1", o + 4, o + 8) === name) return rest.length ? findBox(data, rest, o + 8, o + size) : data.subarray(o, o + size);
    o += size;
  }
  return null;
}

/** Position d'une suite de quatre lettres (nom de boîte enfouie dans une description d'échantillon). */
const at = (data: Buffer, fourcc: string) => data.indexOf(Buffer.from(fourcc, "latin1"));
const hex2 = (n: number) => n.toString(16).padStart(2, "0");

/**
 * Type à annoncer au navigateur pour ce flux (« video/mp4; codecs="avc1.640028" »), lu dans
 * l'en-tête : H.264 (avcC) ou H.265 (hvcC). Null si le codec n'est pas reconnu.
 */
export function mp4Mime(init: Buffer): string | null {
  const avcC = at(init, "avcC");
  if (avcC > 0 && init.length >= avcC + 8) return `video/mp4; codecs="avc1.${hex2(init[avcC + 5]!)}${hex2(init[avcC + 6]!)}${hex2(init[avcC + 7]!)}"`;
  const hvcC = at(init, "hvcC");
  if (hvcC > 0 && init.length >= hvcC + 17) {
    const b = init.subarray(hvcC + 4);
    const space = ["", "A", "B", "C"][b[1]! >> 6]!;
    const tier = b[1]! & 0x20 ? "H" : "L";
    const profile = b[1]! & 0x1f;
    // Drapeaux de compatibilité : 32 bits à lire à l'envers.
    let compat = 0;
    const raw = b.readUInt32BE(2);
    for (let i = 0; i < 32; i++) if (raw & (1 << i)) compat |= 1 << (31 - i);
    const constraints = [...b.subarray(6, 12)];
    while (constraints.length && constraints.at(-1) === 0) constraints.pop();
    return `video/mp4; codecs="hvc1.${space}${profile}.${(compat >>> 0).toString(16)}.${tier}${b[12]}${constraints.map((c) => `.${c.toString(16)}`).join("")}"`;
  }
  return null;
}

/** Ce fragment commence-t-il par une image complète (image clé) ? Un nouvel écran doit démarrer là. */
export function startsWithKeyframe(moof: Buffer): boolean {
  const traf = findBox(moof, ["moof", "traf"]);
  if (!traf) return false;
  const NON_SYNC = 0x00010000;
  const trun = findBox(traf, ["traf", "trun"]);
  if (trun) {
    const flags = trun.readUInt32BE(8) & 0xffffff;
    let o = 16; // en-tête (8) + version et drapeaux (4) + nombre d'échantillons (4)
    if (flags & 0x000001) o += 4;
    if (flags & 0x000004) return (trun.readUInt32BE(o) & NON_SYNC) === 0;
    if (flags & 0x000400) {
      // Drapeaux par échantillon : ceux du premier.
      let s = o;
      if (flags & 0x000100) s += 4;
      if (flags & 0x000200) s += 4;
      return (trun.readUInt32BE(s) & NON_SYNC) === 0;
    }
  }
  const tfhd = findBox(traf, ["traf", "tfhd"]);
  if (tfhd) {
    const flags = tfhd.readUInt32BE(8) & 0xffffff;
    let o = 16; // en-tête (8) + version et drapeaux (4) + piste (4)
    if (flags & 0x000001) o += 8;
    if (flags & 0x000002) o += 4;
    if (flags & 0x000008) o += 4;
    if (flags & 0x000010) o += 4;
    if (flags & 0x000020) return (tfhd.readUInt32BE(o) & NON_SYNC) === 0;
  }
  return false;
}
