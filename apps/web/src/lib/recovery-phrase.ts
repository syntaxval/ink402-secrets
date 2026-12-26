import { generateMnemonic, mnemonicToSeed, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

const ED25519_CURVE_SEED = new TextEncoder().encode("ed25519 seed");
const HARDENED_OFFSET = 0x80000000;

/** Accept words separated by spaces, commas or new lines, with or without numbers like "1.". */
export function normalizeRecoveryPhrase(input: string): string {
  return (input.toLowerCase().match(/[a-z]+/g) ?? []).join(" ");
}

/** Generate a standard 12-word (128-bit entropy) BIP-39 English recovery phrase. */
export function generateRecoveryPhrase(): string {
  return generateMnemonic(wordlist, 128);
}

/** Validate a BIP-39 English recovery phrase (word count + checksum). */
export function isValidRecoveryPhrase(input: string): boolean {
  const normalized = normalizeRecoveryPhrase(input);
  if (!normalized) return false;
  return validateMnemonic(normalized, wordlist);
}

async function hmacSha512(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, data as BufferSource);
  return new Uint8Array(sig);
}

/**
 * Derive an Ed25519 Keypair from a BIP-39 mnemonic following SEP-0005 / SLIP-0010
 * (`m/44'/148'/${accountIndex}'`) purely in the browser via WebCrypto.
 */
export async function deriveKeypairFromRecoveryPhrase(
  phrase: string,
  accountIndex = 0,
): Promise<{ publicKey: string; secretKey: string }> {
  const normalized = normalizeRecoveryPhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error("Invalid 12-word recovery phrase (check spelling and word order).");
  }

  const seed = await mnemonicToSeed(normalized);
  let digest = await hmacSha512(ED25519_CURVE_SEED, seed);
  let key = digest.slice(0, 32);
  let chainCode = digest.slice(32);

  // SEP-0005 hardened path: m/44'/148'/<accountIndex>'
  for (const segment of [44, 148, accountIndex]) {
    const data = new Uint8Array(1 + 32 + 4);
    data[0] = 0x00;
    data.set(key, 1);
    const view = new DataView(data.buffer);
    view.setUint32(33, (segment + HARDENED_OFFSET) >>> 0, false);
    digest = await hmacSha512(chainCode, data);
    key = digest.slice(0, 32);
    chainCode = digest.slice(32);
  }

  const kp = Keypair.fromRawEd25519Seed(Buffer.from(key));
  return {
    publicKey: kp.publicKey(),
    secretKey: kp.secret(),
  };
}

/**
 * The key that opens someone's secrets, 32 bytes in hex. It is separate from the key that signs
 * payments, so a browser can keep this one without being able to spend money.
 */
export async function deriveSecretsKey(phrase: string): Promise<string> {
  const normalized = normalizeRecoveryPhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error("Invalid 12-word recovery phrase (check spelling and word order).");
  }
  const seed = await mnemonicToSeed(normalized);
  const material = await crypto.subtle.importKey("raw", seed as BufferSource, "HKDF", false, [
    "deriveBits",
  ]);
  const info = new TextEncoder().encode("ink402 whisper secrets v1");
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info },
    material,
    256,
  );
  return Buffer.from(bits).toString("hex");
}

export type ResolvedRecoveryInput =
  | { kind: "phrase"; publicKey: string; secretKey: string }
  | { kind: "secret_key"; publicKey: string; secretKey: string };

/**
 * Accept EITHER a 12-word (or 24-word) BIP-39 recovery phrase OR a raw backup secret key (`S...`).
 * Returns the derived Ed25519 keypair, or null if invalid.
 */
export async function resolveRecoveryInput(input: string): Promise<ResolvedRecoveryInput | null> {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (StrKey.isValidEd25519SecretSeed(trimmed)) {
    const kp = Keypair.fromSecret(trimmed);
    return {
      kind: "secret_key",
      publicKey: kp.publicKey(),
      secretKey: kp.secret(),
    };
  }

  if (isValidRecoveryPhrase(trimmed)) {
    const derived = await deriveKeypairFromRecoveryPhrase(trimmed);
    return {
      kind: "phrase",
      publicKey: derived.publicKey,
      secretKey: derived.secretKey,
    };
  }

  return null;
}
