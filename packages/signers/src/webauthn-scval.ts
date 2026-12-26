import { StrKey, xdr } from "@stellar/stellar-sdk";

/** Encode a passkey signature the way the PasskeyAccount contract expects it. */
export function buildWebAuthnSignatureScVal(webauthn: {
  credentialId?: string;
  signatureBase64: string;
  authenticatorDataBase64: string;
  clientDataJsonBase64: string;
}): xdr.ScVal {
  const sigBytes = Buffer.from(webauthn.signatureBase64, "base64");
  const authDataBytes = Buffer.from(webauthn.authenticatorDataBase64, "base64");
  const clientDataBytes = Buffer.from(webauthn.clientDataJsonBase64, "base64");
  if (sigBytes.length !== 64) {
    throw new Error(`Expected 64-byte compact secp256r1 signature, got ${sigBytes.length}`);
  }

  if (webauthn.credentialId) {
    // PasskeyAccount v2: AccountSignature::WebAuthn(WebAuthnSigData)
    // Map keys MUST be sorted alphabetically as required by Soroban ScVal encoding
    const sigMap = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("authenticator_data"),
        val: xdr.ScVal.scvBytes(authDataBytes),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("client_data_json"),
        val: xdr.ScVal.scvBytes(clientDataBytes),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("credential_id"),
        val: xdr.ScVal.scvBytes(Buffer.from(webauthn.credentialId, "utf8")),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("signature"),
        val: xdr.ScVal.scvBytes(sigBytes),
      }),
    ]);
    return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("WebAuthn"), sigMap]);
  }

  // Legacy PasskeyAccount v1 fallback (3-key WebAuthnSigData map)
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("authenticator_data"),
      val: xdr.ScVal.scvBytes(authDataBytes),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("client_data_json"),
      val: xdr.ScVal.scvBytes(clientDataBytes),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signature"),
      val: xdr.ScVal.scvBytes(sigBytes),
    }),
  ]);
}

/** Encode a signature made with the key from someone's 12 words. */
export function buildEd25519SignatureScVal(ed25519: {
  signerId: string;
  signatureBase64: string;
}): xdr.ScVal {
  const sigBytes = Buffer.from(ed25519.signatureBase64, "base64");
  if (sigBytes.length !== 64) {
    throw new Error(`Expected 64-byte Ed25519 signature, got ${sigBytes.length}`);
  }
  // PasskeyAccount v2: AccountSignature::Ed25519(Ed25519SigData)
  // Map keys MUST be sorted alphabetically: signature, signer_id
  const sigMap = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signature"),
      val: xdr.ScVal.scvBytes(sigBytes),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signer_id"),
      val: xdr.ScVal.scvBytes(Buffer.from(ed25519.signerId, "utf8")),
    }),
  ]);
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Ed25519"), sigMap]);
}

/** The name a recovery key has inside the wallet contract. */
export function recoverySignerId(publicKey: Uint8Array): string {
  return `recovery-${StrKey.encodeEd25519PublicKey(Buffer.from(publicKey)).slice(-8).toLowerCase()}`;
}
