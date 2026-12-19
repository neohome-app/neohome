import { createHash, randomBytes } from "node:crypto";

/**
 * SRP-6a côté client, dans la variante de l'appairage HomeKit : groupe de 3072 bits (RFC 5054),
 * SHA-512, identité « Pair-Setup », mot de passe = le code à 8 chiffres de l'accessoire
 * (« 123-45-678 »). Le code ne circule jamais sur le réseau : chacun prouve à l'autre qu'il le connaît.
 */

const N_HEX =
  "ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6f406b7edee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3dc2007cb8a163bf0598da48361c55d39a69163fa8fd24cf5f83655d23dca3ad961c62f356208552bb9ed529077096966d670c354e4abc9804f1746c08ca18217c32905e462e36ce3be39e772c180e86039b2783a2ec07a28fb5c55df06f4c52c9de2bcbf6955817183995497cea956ae515d2261898fa051015728e5a8aaac42dad33170d04507a33a85521abdf1cba64ecfb850458dbef0a8aea71575d060c7db3970f85a6e1e4c7abf5ae8cdb0933d71e8c94e04a25619dcee3d2261ad2ee6bf12ffa06d98a0864d87602733ec86a64521f2b18177b200cbbe117577a615d6c770988c0bad946e208e24fa074e5ab3143db5bfce0fd108e4b82d120a93ad2caffffffffffffffff";
const N = BigInt(`0x${N_HEX}`);
const G = 5n;
const LEN = 384;

const H = (...parts: Buffer[]) => {
  const h = createHash("sha512");
  for (const p of parts) h.update(p);
  return h.digest();
};
const toBig = (b: Buffer) => (b.length ? BigInt(`0x${b.toString("hex")}`) : 0n);
const toBuf = (n: bigint, len?: number) => {
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const b = Buffer.from(hex, "hex");
  return len === undefined || b.length >= len ? b : Buffer.concat([Buffer.alloc(len - b.length), b]);
};
const pad = (b: Buffer) => (b.length >= LEN ? b : Buffer.concat([Buffer.alloc(LEN - b.length), b]));

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

export interface SrpProof {
  /** Clé publique du client (A), 384 octets. */
  publicKey: Buffer;
  /** Preuve du client (M1). */
  proof: Buffer;
  /** Clé de session partagée (K). */
  key: Buffer;
  /** La preuve rendue par l'accessoire (M2) est-elle la bonne ? */
  verify(serverProof: Buffer): boolean;
}

/** Calcule la réponse du client à partir du sel et de la clé publique de l'accessoire. */
export function srpClient(input: { identity: string; password: string; salt: Buffer; serverKey: Buffer; secret?: Buffer }): SrpProof {
  const B = toBig(input.serverKey);
  if (B % N === 0n) throw new Error("clé publique de l'accessoire invalide");
  const a = toBig(input.secret ?? randomBytes(32));
  const A = toBuf(modPow(G, a, N), LEN);
  const x = toBig(H(input.salt, H(Buffer.from(`${input.identity}:${input.password}`, "utf8"))));
  const k = toBig(H(toBuf(N, LEN), toBuf(G, LEN)));
  const u = toBig(H(pad(A), pad(input.serverKey)));
  const S = toBuf(modPow((((B - k * modPow(G, x, N)) % N) + N) % N, a + u * x, N), LEN);
  const K = H(S);
  const hN = H(toBuf(N));
  const hG = H(toBuf(G));
  const xor = Buffer.from(hN.map((v, i) => v ^ hG[i]!));
  const M1 = H(xor, H(Buffer.from(input.identity, "utf8")), input.salt, A, input.serverKey, K);
  const M2 = H(A, M1, K);
  return { publicKey: A, proof: M1, key: K, verify: (serverProof) => serverProof.length === M2.length && Buffer.compare(serverProof, M2) === 0 };
}
