import { bytesToHex, hexToBytes } from "@ink402/signers";
import { bls12_381 } from "@noble/curves/bls12-381";

/**
 * The mathematics of the whisper lock. `docs/whisper-lock.md` explains it.
 * Everything that crosses this file's border is hex, so it can be stored and sent as it is.
 */

const G1 = bls12_381.G1.ProjectivePoint;
const G2 = bls12_381.G2.ProjectivePoint;
type G1Point = InstanceType<typeof G1>;

/** Must match `DOMAIN` in the contract. */
const DOMAIN = "INK402-WHISPER-V1_BLS12381G1_XMD:SHA-256_SSWU_RO_";

/** The scrambled text is padded to a multiple of this, so its size says little about the secret. */
const TEXT_BLOCK = 256;
const LENGTH_BYTES = 4;

export interface SealedSecret {
  id: string;
  /** Opens the text. It must never leave this device unwrapped. */
  key: string;
  lock: string;
  box: string;
  textHash: string;
}

export interface BuyerKeys {
  privateNumber: string;
  checkKey: string;
  wrapKey: string;
}

export interface WrappedKey {
  key: string;
  hint: string;
}

const hex = (point: { toRawBytes(compressed?: boolean): Uint8Array }) =>
  bytesToHex(point.toRawBytes(false));

function randomNumber(): bigint {
  return bls12_381.G1.normPrivateKeyToScalar(bls12_381.utils.randomPrivateKey());
}

/**
 * A secret number that belongs to one secret. It always comes out the same for the same person, so
 * someone who lost their device can work out every key again from their 12 words.
 */
async function ownNumber(master: string, purpose: "seal" | "ask", contractId: string, id: string) {
  const material = await crypto.subtle.importKey(
    "raw",
    hexToBytes(master) as BufferSource,
    "HKDF",
    false,
    ["deriveBits"],
  );
  const info = new TextEncoder().encode(`ink402 whisper ${purpose} v1 ${contractId}`);
  // 48 bytes are enough to make the remainder below as good as random.
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: hexToBytes(id) as BufferSource, info },
    material,
    48 * 8,
  );
  const order = bls12_381.fields.Fr.ORDER;
  return (BigInt(`0x${bytesToHex(new Uint8Array(bits))}`) % (order - 1n)) + 1n;
}

/**
 * Refuses points that aren't on the curve, and the zero point, which would hide nothing. The same
 * point can also be written with numbers that are too big. This library accepts that and Stellar
 * doesn't, so an answer to such a buyer would never arrive and would hold up all others.
 */
function readG1(value: string): G1Point {
  const point = G1.fromHex(value);
  point.assertValidity();
  if (point.toHex(false) !== value) throw new Error("This key is written wrong");
  if (point.equals(G1.ZERO)) throw new Error("This key is empty");
  return point;
}

function readG2(value: string) {
  const point = G2.fromHex(value);
  point.assertValidity();
  if (point.toHex(false) !== value) throw new Error("This key is written wrong");
  if (point.equals(G2.ZERO)) throw new Error("This key is empty");
  return point;
}

function pointFor(id: string): G1Point {
  return G1.fromAffine(bls12_381.G1.hashToCurve(hexToBytes(id), { DST: DOMAIN }).toAffine());
}

function samePairing(a: Parameters<typeof bls12_381.pairing>, b: typeof a): boolean {
  return bls12_381.fields.Fp12.eql(bls12_381.pairing(...a), bls12_381.pairing(...b));
}

async function textKey(id: string, key: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    hexToBytes(key) as BufferSource,
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: hexToBytes(id) as BufferSource,
      info: new TextEncoder().encode("ink402 whisper text v1"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Each key encrypts one text only, so a fixed starting value is safe. */
const cipher = { name: "AES-GCM", iv: new Uint8Array(12) };

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", hexToBytes(value) as BufferSource);
  return bytesToHex(new Uint8Array(digest));
}

/** Scramble a secret and make its lock. */
export async function sealText(
  text: string,
  master: string,
  contractId: string,
): Promise<SealedSecret> {
  const id = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const s = await ownNumber(master, "seal", contractId, id);
  const key = hex(pointFor(id).multiply(s));

  const body = new TextEncoder().encode(text);
  const size = Math.ceil((LENGTH_BYTES + body.length) / TEXT_BLOCK) * TEXT_BLOCK;
  const padded = new Uint8Array(size);
  new DataView(padded.buffer).setUint32(0, body.length);
  padded.set(body, LENGTH_BYTES);
  const scrambled = await crypto.subtle.encrypt(cipher, await textKey(id, key), padded);
  const box = bytesToHex(new Uint8Array(scrambled));
  return { id, key, lock: hex(G2.BASE.multiply(s)), box, textHash: await sha256(box) };
}

/** The author's key, worked out again. */
export async function authorKey(master: string, contractId: string, id: string, lock: string) {
  const s = await ownNumber(master, "seal", contractId, id);
  if (hex(G2.BASE.multiply(s)) !== lock) throw new Error("This key doesn't fit the lock");
  return hex(pointFor(id).multiply(s));
}

export async function openText(id: string, key: string, box: string): Promise<string> {
  const padded = new Uint8Array(
    await crypto.subtle.decrypt(cipher, await textKey(id, key), hexToBytes(box) as BufferSource),
  );
  const length = new DataView(padded.buffer).getUint32(0);
  return new TextDecoder().decode(padded.subarray(LENGTH_BYTES, LENGTH_BYTES + length));
}

/** Different keys for every secret, so nobody can link two purchases by them. */
export async function buyerKeys(
  master: string,
  contractId: string,
  id: string,
): Promise<BuyerKeys> {
  const b = await ownNumber(master, "ask", contractId, id);
  return {
    privateNumber: b.toString(16).padStart(64, "0"),
    checkKey: hex(G2.BASE.multiply(b)),
    wrapKey: hex(G1.BASE.multiply(b)),
  };
}

/** Wrap the key so that only this buyer can open it. */
export function wrapFor(key: string, buyer: Pick<BuyerKeys, "checkKey" | "wrapKey">): WrappedKey {
  const wrapKey = readG1(buyer.wrapKey);
  const checkKey = readG2(buyer.checkKey);
  // Without this, a buyer could make us pay for an answer that the contract refuses.
  if (!samePairing([wrapKey, G2.BASE], [G1.BASE, checkKey])) {
    throw new Error("This buyer's keys don't belong together");
  }
  const r = randomNumber();
  return { key: hex(readG1(key).add(wrapKey.multiply(r))), hint: hex(G1.BASE.multiply(r)) };
}

/** Unwrap a key and make sure it's the right one. */
export function unwrap(id: string, lock: string, wrapped: WrappedKey, privateNumber: string) {
  const mask = readG1(wrapped.hint).multiply(BigInt(`0x${privateNumber}`));
  const key = readG1(wrapped.key).subtract(mask);
  if (key.equals(G1.ZERO) || !samePairing([key, G2.BASE], [pointFor(id), readG2(lock)])) {
    throw new Error("This key doesn't fit the lock");
  }
  return hex(key);
}
