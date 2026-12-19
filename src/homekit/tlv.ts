/**
 * TLV8, le format des échanges d'appairage HomeKit : type (1 octet), longueur (1 octet), valeur.
 * Une valeur de plus de 255 octets est découpée en morceaux consécutifs du même type.
 */

export const TLV = {
  method: 0x00,
  identifier: 0x01,
  salt: 0x02,
  publicKey: 0x03,
  proof: 0x04,
  encryptedData: 0x05,
  state: 0x06,
  error: 0x07,
  retryDelay: 0x08,
  signature: 0x0a,
  permissions: 0x0b,
  flags: 0x13,
  separator: 0xff,
} as const;

export type TlvItem = [type: number, value: Buffer | number | string];

export function encodeTlv(items: TlvItem[]): Buffer {
  const out: Buffer[] = [];
  for (const [type, raw] of items) {
    const value = typeof raw === "number" ? Buffer.from([raw]) : typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
    if (value.length === 0) {
      out.push(Buffer.from([type, 0]));
      continue;
    }
    for (let i = 0; i < value.length; i += 255) {
      const chunk = value.subarray(i, i + 255);
      out.push(Buffer.from([type, chunk.length]), chunk);
    }
  }
  return Buffer.concat(out);
}

/** Lit un message TLV8 ; les morceaux consécutifs d'un même type sont recollés. */
export function decodeTlv(buf: Buffer): Map<number, Buffer> {
  const out = new Map<number, Buffer>();
  let last = -1;
  for (let i = 0; i + 2 <= buf.length; ) {
    const type = buf[i]!;
    const len = buf[i + 1]!;
    if (i + 2 + len > buf.length) throw new Error("TLV tronqué");
    const value = buf.subarray(i + 2, i + 2 + len);
    out.set(type, type === last && out.has(type) ? Buffer.concat([out.get(type)!, value]) : Buffer.from(value));
    last = type;
    i += 2 + len;
  }
  return out;
}
