import { StrKey, xdr } from "@stellar/stellar-sdk";

// These have the form that `contracts/passkey-account` expects. Stellar wants the fields sorted.

const field = (name: string, value: Uint8Array) =>
  new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: xdr.ScVal.scvBytes(value) });

/** The name that the key from the 12 words has inside the wallet. */
export function signerName(publicKey: Uint8Array): string {
  return `recovery-${StrKey.encodeEd25519PublicKey(Buffer.from(publicKey)).slice(-8).toLowerCase()}`;
}

export function wordsSignature(publicKey: Uint8Array, signature: Uint8Array): xdr.ScVal {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("Ed25519"),
    xdr.ScVal.scvMap([
      field("signature", signature),
      field("signer_id", Buffer.from(signerName(publicKey), "utf8")),
    ]),
  ]);
}

export function passkeySignature(signed: {
  credentialId: string;
  authenticatorData: Uint8Array;
  clientDataJson: Uint8Array;
  /** 64 bytes. */
  signature: Uint8Array;
}): xdr.ScVal {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("WebAuthn"),
    xdr.ScVal.scvMap([
      field("authenticator_data", signed.authenticatorData),
      field("client_data_json", signed.clientDataJson),
      field("credential_id", Buffer.from(signed.credentialId, "utf8")),
      field("signature", signed.signature),
    ]),
  ]);
}
