import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bytesToBase64Url, derToCompactLowSP256, extractP256PublicKeyFromSpki } from "./passkey.js";

const P256_HALF_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n >> 1n;

describe("reading what a passkey returns", () => {
  it("extracts a 65-byte uncompressed P-256 public key from SPKI", () => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spkiDer = publicKey.export({ type: "spki", format: "der" });
    const uncompressed = extractP256PublicKeyFromSpki(new Uint8Array(spkiDer));

    expect(uncompressed).toHaveLength(65);
    expect(uncompressed[0]).toBe(0x04);
  });

  it("converts DER ECDSA P-256 signatures to low-S normalized 64-byte compact format", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    for (let i = 0; i < 8; i++) {
      const derSig = sign("sha256", Buffer.from(`soroban-auth-${i}`), privateKey);
      const compact = derToCompactLowSP256(new Uint8Array(derSig));
      expect(compact).toHaveLength(64);

      // Verify s <= P256_ORDER / 2 (low-S canonical form required by Soroban)
      let s = 0n;
      for (const byte of compact.slice(32)) {
        s = (s << 8n) | BigInt(byte);
      }
      expect(s).toBeGreaterThan(0n);
      expect(s).toBeLessThanOrEqual(P256_HALF_ORDER);
    }
  });

  it("encodes 32-byte payload to 43-char unpadded base64url", () => {
    const bytes = new Uint8Array(32).fill(0xab);
    const encoded = bytesToBase64Url(bytes);
    expect(encoded).toHaveLength(43);
    expect(encoded).not.toContain("=");
    expect(encoded).not.toContain("+");
    expect(encoded).not.toContain("/");
  });
});
