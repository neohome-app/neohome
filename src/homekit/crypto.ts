import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, sign, verify, type KeyObject } from "node:crypto";

/** Briques de chiffrement de HomeKit, toutes fournies par Node : Ed25519, X25519, HKDF-SHA-512, ChaCha20-Poly1305. */

export const hkdf = (key: Buffer, salt: string, info: string, length = 32): Buffer => Buffer.from(hkdfSync("sha512", key, Buffer.from(salt), Buffer.from(info), length));

/** Nonce de 12 octets : 4 zéros, puis 8 octets (un libellé d'étape, ou un compteur de trames). */
export function nonce(tail: string | bigint): Buffer {
  const n = Buffer.alloc(12);
  if (typeof tail === "string") Buffer.from(tail, "ascii").copy(n, 4);
  else n.writeBigUInt64LE(tail, 4);
  return n;
}

export function seal(key: Buffer, n: Buffer, plain: Buffer, aad?: Buffer): Buffer {
  const c = createCipheriv("chacha20-poly1305", key, n, { authTagLength: 16 });
  if (aad) c.setAAD(aad, { plaintextLength: plain.length });
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

/** Déchiffre et vérifie ; lève une erreur si le message a été altéré ou si la clé n'est pas la bonne. */
export function open(key: Buffer, n: Buffer, sealed: Buffer, aad?: Buffer): Buffer {
  if (sealed.length < 16) throw new Error("message chiffré trop court");
  const d = createDecipheriv("chacha20-poly1305", key, n, { authTagLength: 16 });
  if (aad) d.setAAD(aad, { plaintextLength: sealed.length - 16 });
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
}

// Les clés brutes de 32 octets sont emballées dans l'enveloppe DER que Node attend.
const ED_PRIV = Buffer.from("302e020100300506032b657004220420", "hex");
const ED_PUB = Buffer.from("302a300506032b6570032100", "hex");
const X_PUB = Buffer.from("302a300506032b656e032100", "hex");

const edPrivate = (seed: Buffer) => createPrivateKey({ key: Buffer.concat([ED_PRIV, seed]), format: "der", type: "pkcs8" });
const edPublic = (raw: Buffer) => createPublicKey({ key: Buffer.concat([ED_PUB, raw]), format: "der", type: "spki" });
const rawPublic = (key: KeyObject) => Buffer.from(key.export({ format: "der", type: "spki" })).subarray(-32);

/** Identité durable (Ed25519) : graine secrète de 32 octets et clé publique. */
export function newIdentity(): { secret: Buffer; publicKey: Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { secret: Buffer.from(privateKey.export({ format: "der", type: "pkcs8" })).subarray(-32), publicKey: rawPublic(publicKey) };
}

export const edSign = (secret: Buffer, data: Buffer): Buffer => sign(null, data, edPrivate(secret));

export function edVerify(publicKey: Buffer, data: Buffer, signature: Buffer): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    return verify(null, data, edPublic(publicKey), signature);
  } catch {
    return false;
  }
}

/** Paire éphémère (X25519) pour ouvrir une session. */
export function newExchange(): { publicKey: Buffer; shared(peer: Buffer): Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  return {
    publicKey: rawPublic(publicKey),
    shared: (peer) => {
      if (peer.length !== 32) throw new Error("clé d'échange invalide");
      return diffieHellman({ privateKey, publicKey: createPublicKey({ key: Buffer.concat([X_PUB, peer]), format: "der", type: "spki" }) });
    },
  };
}
