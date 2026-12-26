import { xdr } from "@stellar/stellar-sdk";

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
