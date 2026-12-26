/// <reference lib="dom" />

export interface WebAuthnAssertionPayload {
  /** WebAuthn credential ID (base64url) identifying which registered passkey signed. */
  credentialId: string;
  /** Low-S normalized 64-byte raw secp256r1 signature (r || s), base64 encoded. */
  signatureBase64: string;
  /** Raw WebAuthn authenticatorData bytes, base64 encoded. */
  authenticatorDataBase64: string;
  /** Raw UTF-8 WebAuthn clientDataJSON bytes, base64 encoded. */
  clientDataJsonBase64: string;
}

export interface CreatedPasskeyCredential {
  credentialIdBase64Url: string;
  /** 65-byte uncompressed P-256 public key (0x04 || x || y) in lowercase hex. */
  publicKeyHex: string;
}

export interface PasskeyCapabilities {
  supported: boolean;
  platformAuthenticator: boolean;
}

// NIST P-256 curve order N and half-order N/2 for Soroban secp256r1 low-S normalization
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_ORDER = P256_ORDER >> 1n;

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(encoded: string): Uint8Array {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  const b64 = padded + "=".repeat(padLen);
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const binary = atob(b64);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) {
    throw new Error("Invalid hex string length");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let result = 0n;
  for (const b of bytes) {
    result = (result << 8n) | BigInt(b);
  }
  return result;
}

function bigIntToFixedBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/**
 * Extract the 65-byte uncompressed secp256r1 public key (0x04 || x || y)
 * from a standard WebAuthn SubjectPublicKeyInfo (SPKI) ArrayBuffer.
 */
export function extractP256PublicKeyFromSpki(spki: Uint8Array): Uint8Array {
  if (spki.length < 65) {
    throw new Error(`SPKI buffer too short (${spki.length} bytes)`);
  }
  const pubKey = spki.slice(spki.length - 65);
  if (pubKey[0] !== 0x04) {
    throw new Error("Expected uncompressed secp256r1 public key starting with 0x04");
  }
  return pubKey;
}

/**
 * Convert an ASN.1 DER-encoded ECDSA P-256 signature from WebAuthn into
 * a low-S normalized 64-byte compact signature (r || s) required by Soroban's secp256r1_verify.
 */
export function derToCompactLowSP256(der: Uint8Array): Uint8Array {
  if (der.length < 8 || der[0] !== 0x30) {
    throw new Error("Invalid DER ECDSA signature sequence");
  }

  let offset = 2;
  // Handle long-form DER length if present
  if ((der[1] ?? 0) & 0x80) {
    const lenBytes = (der[1] ?? 0) & 0x7f;
    offset = 2 + lenBytes;
  }

  if (der[offset] !== 0x02) {
    throw new Error("Expected DER INTEGER tag for r");
  }
  const rLen = der[offset + 1] ?? 0;
  const rStart = offset + 2;
  const rSlice = der.slice(rStart, rStart + rLen);

  const sTagOffset = rStart + rLen;
  if (der[sTagOffset] !== 0x02) {
    throw new Error("Expected DER INTEGER tag for s");
  }
  const sLen = der[sTagOffset + 1] ?? 0;
  const sStart = sTagOffset + 2;
  const sSlice = der.slice(sStart, sStart + sLen);

  const r = bytesToBigInt(rSlice);
  let s = bytesToBigInt(sSlice);
  if (s > P256_HALF_ORDER) {
    s = P256_ORDER - s;
  }

  const compact = new Uint8Array(64);
  compact.set(bigIntToFixedBytes(r, 32), 0);
  compact.set(bigIntToFixedBytes(s, 32), 32);
  return compact;
}

function mapWebAuthnError(err: unknown): Error {
  if (err instanceof DOMException || (err instanceof Error && "name" in err)) {
    const name = err.name;
    if (name === "NotAllowedError") {
      return new Error("Passkey prompt was cancelled or timed out.");
    }
    if (name === "InvalidStateError") {
      return new Error("A matching passkey already exists on this authenticator.");
    }
    if (name === "SecurityError") {
      return new Error("Passkeys require localhost or a secure HTTPS origin.");
    }
    if (name === "AbortError") {
      return new Error("Passkey request was aborted.");
    }
  }
  return err instanceof Error ? err : new Error("WebAuthn passkey operation failed");
}

/**
 * Feature-detect WebAuthn Passkey support using PublicKeyCredential.getClientCapabilities()
 * with graceful fallback for older browsers.
 */
export async function checkPasskeySupport(): Promise<PasskeyCapabilities> {
  if (
    typeof window === "undefined" ||
    typeof PublicKeyCredential === "undefined" ||
    !navigator.credentials
  ) {
    return { supported: false, platformAuthenticator: false };
  }

  const pkc = PublicKeyCredential as unknown as {
    getClientCapabilities?: () => Promise<Record<string, boolean>>;
    isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>;
  };

  if (typeof pkc.getClientCapabilities === "function") {
    try {
      const caps = await pkc.getClientCapabilities();
      return {
        supported: true,
        platformAuthenticator: Boolean(
          caps.passkeyPlatformAuthenticator ?? caps.userVerifyingPlatformAuthenticator,
        ),
      };
    } catch {
      // Fall through to legacy check
    }
  }

  if (typeof pkc.isUserVerifyingPlatformAuthenticatorAvailable === "function") {
    try {
      const available = await pkc.isUserVerifyingPlatformAuthenticatorAvailable();
      return { supported: true, platformAuthenticator: available };
    } catch {
      return { supported: true, platformAuthenticator: false };
    }
  }

  return { supported: true, platformAuthenticator: false };
}

/**
 * Register a new ES256 (secp256r1) discoverable Passkey in the browser
 * and extract its 65-byte uncompressed public key for Soroban PasskeyAccount deployment.
 */
export async function createPasskeyCredential(params: {
  rpId: string;
  rpName: string;
  userName: string;
  displayName?: string;
  challenge?: Uint8Array;
}): Promise<CreatedPasskeyCredential> {
  if (typeof PublicKeyCredential === "undefined" || !navigator.credentials) {
    throw new Error("WebAuthn Passkeys are not supported in this browser.");
  }

  const challenge = params.challenge ?? globalThis.crypto.getRandomValues(new Uint8Array(32));
  const userId = globalThis.crypto.getRandomValues(new Uint8Array(16));

  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        rp: { id: params.rpId, name: params.rpName },
        user: {
          id: userId,
          name: params.userName,
          displayName: params.displayName ?? params.userName,
        },
        challenge: challenge as BufferSource,
        pubKeyCredParams: [{ type: "public-key", alg: -7 }], // ES256 (secp256r1)
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required",
        },
        timeout: 60_000,
        attestation: "none",
      },
    });
  } catch (err) {
    throw mapWebAuthnError(err);
  }

  if (!(credential instanceof PublicKeyCredential)) {
    throw new Error("Passkey registration returned no credential.");
  }

  const response = credential.response as AuthenticatorAttestationResponse;
  const spkiBuffer = response.getPublicKey?.();
  if (!spkiBuffer) {
    throw new Error("Browser did not expose SPKI public key from passkey attestation.");
  }

  const pubKey65 = extractP256PublicKeyFromSpki(new Uint8Array(spkiBuffer));
  return {
    credentialIdBase64Url: bytesToBase64Url(new Uint8Array(credential.rawId)),
    publicKeyHex: bytesToHex(pubKey65),
  };
}

/**
 * Browser WebAuthn Passkey signer for Soroban CustomAccountInterface (__check_auth) smart accounts.
 */
export class PasskeySigner {
  readonly kind = "passkey" as const;
  readonly contractAddress: string;
  readonly credentialIdBase64Url: string;

  constructor(contractAddress: string, credentialIdBase64Url: string) {
    this.contractAddress = contractAddress;
    this.credentialIdBase64Url = credentialIdBase64Url;
  }

  async getAddress(): Promise<string> {
    return this.contractAddress;
  }

  /**
   * Sign a 32-byte Soroban authorization entry preimage hash via Touch ID / Face ID / Passkey.
   */
  async signSorobanAuthHash(
    authEntryHashHex: string,
    rpId: string,
  ): Promise<WebAuthnAssertionPayload> {
    if (typeof PublicKeyCredential === "undefined" || !navigator.credentials) {
      throw new Error("WebAuthn Passkeys are not supported in this browser.");
    }

    const challengeBytes = hexToBytes(authEntryHashHex);
    const credIdBytes = base64UrlToBytes(this.credentialIdBase64Url);

    let assertion: Credential | null;
    try {
      assertion = await navigator.credentials.get({
        publicKey: {
          challenge: challengeBytes as BufferSource,
          rpId,
          allowCredentials: [{ type: "public-key", id: credIdBytes as BufferSource }],
          userVerification: "required",
          timeout: 60_000,
        },
      });
    } catch (err) {
      throw mapWebAuthnError(err);
    }

    if (!(assertion instanceof PublicKeyCredential)) {
      throw new Error("Passkey authentication returned no assertion.");
    }

    const response = assertion.response as AuthenticatorAssertionResponse;
    const compactSig = derToCompactLowSP256(new Uint8Array(response.signature));

    return {
      credentialId: this.credentialIdBase64Url,
      signatureBase64: bytesToBase64(compactSig),
      authenticatorDataBase64: bytesToBase64(new Uint8Array(response.authenticatorData)),
      clientDataJsonBase64: bytesToBase64(new Uint8Array(response.clientDataJSON)),
    };
  }
}
