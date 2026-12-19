import { createHash } from "node:crypto";

/**
 * Ce que dit un code d'appairage Matter, sans rien demander à l'appareil.
 *
 * - Le QR code (« MT:… ») porte le fabricant, le modèle, un discriminant sur 12 bits et le code secret.
 * - Le code à 11 chiffres ne porte que les 4 bits forts du discriminant et le code secret
 *   (à 21 chiffres : le fabricant et le modèle en plus).
 *
 * NeoHome s'en sert pour reconnaître un appareil qu'il a déjà appairé (même code = même appareil) et
 * pour signaler qu'un appareil du même modèle attend déjà dans la liste, au lieu de chercher trois
 * minutes en Bluetooth un appareil qui ne répondra pas : une fois appairé, il ne s'annonce plus.
 */
export interface SetupPayload {
  /** Code secret de mise en service (27 bits). */
  passcode: number;
  /** Les 4 bits forts du discriminant : la seule partie commune au QR code et au code à chiffres. */
  shortDiscriminator: number;
  /** Fabricant et modèle : toujours dans un QR code, seulement dans un code à 21 chiffres sinon. */
  vendorId?: number;
  productId?: number;
}

const BASE38 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.";

/** Base 38 de Matter → octets : 5 caractères font 3 octets, 4 en font 2, 2 en font 1 (poids faible d'abord). */
function base38(text: string): Uint8Array | null {
  const out: number[] = [];
  for (let i = 0; i < text.length; ) {
    const left = text.length - i;
    const [chars, bytes] = left >= 5 ? [5, 3] : left === 4 ? [4, 2] : left === 2 ? [2, 1] : [0, 0];
    if (!chars) return null;
    let value = 0;
    for (let k = chars - 1; k >= 0; k--) {
      const d = BASE38.indexOf(text[i + k]!);
      if (d < 0) return null;
      value = value * 38 + d;
    }
    if (value >= 2 ** (8 * bytes)) return null;
    for (let b = 0; b < bytes; b++) out.push(Math.floor(value / 2 ** (8 * b)) % 256);
    i += chars;
  }
  return Uint8Array.from(out);
}

/** `count` bits à partir du bit `start` (poids faible d'abord). */
function bits(bytes: Uint8Array, start: number, count: number): number {
  let v = 0;
  for (let i = 0; i < count; i++) {
    const bit = start + i;
    if ((bytes[bit >> 3]! >> (bit & 7)) & 1) v += 2 ** i;
  }
  return v;
}

/** Chiffre de contrôle de Verhoeff (dernier chiffre d'un code à 11 ou 21 chiffres). */
const VERHOEFF_D = ["0123456789", "1234067895", "2340178956", "3401289567", "4012395678", "5987604321", "6598710432", "7659821043", "8765932104", "9876543210"];
const VERHOEFF_P = ["0123456789", "1576283094", "5803796142", "8916043527", "9453126870", "4286573901", "2793806415", "7046913258"];
function verhoeffOk(digits: string): boolean {
  let c = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[digits.length - 1 - i]);
    c = Number(VERHOEFF_D[c]![Number(VERHOEFF_P[i % 8]![n])]);
  }
  return c === 0;
}

/**
 * Lit un code déjà mis en forme par `normalizePairingCode` (« MT:… » ou 11 / 21 chiffres).
 * Rend null si le code ne se laisse pas lire : on appaire alors sans rien présumer.
 */
export function decodeSetupCode(code: string): SetupPayload | null {
  if (/^MT:/i.test(code)) {
    // La partie fixe fait 88 bits (19 caractères) ; des données facultatives peuvent suivre.
    const bytes = base38(code.slice(3).toUpperCase().slice(0, 19));
    if (!bytes || bytes.length < 11) return null;
    const passcode = bits(bytes, 57, 27);
    if (bits(bytes, 0, 3) !== 0 || passcode === 0) return null;
    return { vendorId: bits(bytes, 3, 16), productId: bits(bytes, 19, 16), shortDiscriminator: bits(bytes, 45, 12) >> 8, passcode };
  }
  if (!/^(\d{11}|\d{21})$/.test(code) || !verhoeffOk(code)) return null;
  const first = Number(code[0]);
  const second = Number(code.slice(1, 6));
  const third = Number(code.slice(6, 10));
  if (first > 7 || second > 0xffff || third > 0x1fff) return null;
  const long = (first & 4) !== 0;
  if (long !== (code.length === 21)) return null;
  const passcode = (second & 0x3fff) + third * 2 ** 14;
  if (passcode === 0) return null;
  const out: SetupPayload = { passcode, shortDiscriminator: ((first & 3) << 2) | (second >> 14) };
  if (long) {
    out.vendorId = Number(code.slice(10, 15));
    out.productId = Number(code.slice(15, 20));
  }
  return out;
}

/**
 * Empreinte d'un appareil d'après son code : la même pour son QR code et pour son code à chiffres.
 * C'est elle que NeoHome garde, jamais le code lui-même.
 */
export function setupFingerprint(p: SetupPayload): string {
  return createHash("sha256").update(`neohome-matter:${p.shortDiscriminator}:${p.passcode}`).digest("hex").slice(0, 24);
}
