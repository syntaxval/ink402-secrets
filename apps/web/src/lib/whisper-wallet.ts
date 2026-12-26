import {
  buildEd25519SignatureScVal,
  buildWebAuthnSignatureScVal,
  PasskeySigner,
  recoverySignerId,
} from "@ink402/signers";
import { Person } from "@ink402/whisper";
import { Keypair } from "@stellar/stellar-sdk";
import { deriveKeypairFromRecoveryPhrase, deriveSecretsKey } from "./recovery-phrase.js";
import { turnPushOff } from "./whisper-push.js";
import { whisperStorage } from "./whisper-storage.js";
import { openWallet, provisionPasskeyWallet } from "./x402-client.js";

const STORAGE_KEY = "ink402_whisper_wallet";

/** What this browser keeps. The 12 words themselves are never saved. */
export interface WhisperWallet {
  address: string;
  /** Opens this person's secrets. It can't move money. */
  master: string;
  /** Signs payments. With a passkey the signing key stays in the device's own chip. */
  signer:
    | { kind: "passkey"; credentialId: string; rpId: string }
    | { kind: "words"; secretKey: string };
}

export function savedWallet(): WhisperWallet | null {
  const saved = window.localStorage.getItem(STORAGE_KEY);
  return saved ? (JSON.parse(saved) as WhisperWallet) : null;
}

export async function removeWallet(wallet: WhisperWallet) {
  // Without a connection the server keeps a dead address, and drops it at the next push.
  await turnPushOff().catch(() => {});
  const { storageKey } = createPerson(wallet);
  await whisperStorage.remove(storageKey);
  // Older versions kept the keys here.
  window.localStorage.removeItem(storageKey);
  window.localStorage.removeItem(STORAGE_KEY);
}

export async function createWallet(phrase: string, withPasskey: boolean): Promise<WhisperWallet> {
  const { master, keypair, publicKeyHex } = await readWords(phrase);
  if (withPasskey) {
    const { contractId, credentialId, rpId } = await provisionPasskeyWallet(
      undefined,
      publicKeyHex,
    );
    return save({
      address: contractId,
      master,
      signer: { kind: "passkey", credentialId, rpId },
    });
  }
  const { contractId } = await openWallet({ recoveryKeyHex: publicKeyHex });
  return save({
    address: contractId,
    master,
    signer: { kind: "words", secretKey: keypair.secret() },
  });
}

export async function restoreWallet(phrase: string): Promise<WhisperWallet> {
  const { master, keypair, publicKeyHex } = await readWords(phrase);
  const response = await fetch(`/api/passkey/recovery/${publicKeyHex}`);
  const { contractId, error } = (await response.json().catch(() => ({}))) as {
    contractId?: string;
    error?: string;
  };
  if (!contractId) throw new Error(error ?? `The server didn't answer (${response.status})`);
  return save({
    address: contractId,
    master,
    signer: { kind: "words", secretKey: keypair.secret() },
  });
}

export function createPerson({ address, master, signer }: WhisperWallet): Person {
  return new Person({ address, master, sign: signWith(address, signer) }, whisperStorage);
}

function signWith(address: string, signer: WhisperWallet["signer"]) {
  if (signer.kind === "passkey") {
    const passkey = new PasskeySigner(address, signer.credentialId);
    return async (hashHex: string) =>
      buildWebAuthnSignatureScVal(await passkey.signSorobanAuthHash(hashHex, signer.rpId));
  }
  const keypair = Keypair.fromSecret(signer.secretKey);
  return async (hashHex: string) =>
    buildEd25519SignatureScVal({
      signerId: recoverySignerId(keypair.rawPublicKey()),
      signatureBase64: Buffer.from(keypair.sign(Buffer.from(hashHex, "hex"))).toString("base64"),
    });
}

async function readWords(phrase: string) {
  const { secretKey } = await deriveKeypairFromRecoveryPhrase(phrase);
  const keypair = Keypair.fromSecret(secretKey);
  return {
    master: await deriveSecretsKey(phrase),
    keypair,
    publicKeyHex: Buffer.from(keypair.rawPublicKey()).toString("hex"),
  };
}

function save(wallet: WhisperWallet): WhisperWallet {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
  return wallet;
}
