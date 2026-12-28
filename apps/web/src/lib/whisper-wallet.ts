import { signWithPasskey } from "@ink402/signers";
import { findWallet, openWallet, Person, signDeletion, signWithWords } from "@ink402/whisper";
import { Keypair } from "@stellar/stellar-sdk";
import { deriveKeypairFromRecoveryPhrase, deriveSecretsKey } from "./recovery-phrase.js";
import { createWalletPasskey, deleteOnServer } from "./wallet-api.js";
import { turnPushOff } from "./whisper-push.js";
import { whisperStorage } from "./whisper-storage.js";

const STORAGE_KEY = "ink402_wallet";

/** Built into the page, so that a dishonest server can't name a contract that keeps the money. */
export const TRUSTED_CONTRACT =
  (import.meta.env.VITE_INK402_CONTRACT as string | undefined) ?? null;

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
  window.localStorage.removeItem(STORAGE_KEY);
}

/** The server forgets the wallet first. If that fails, this browser still has everything. */
export async function deleteAccount(wallet: WhisperWallet) {
  const { address, master } = wallet;
  await deleteOnServer(address, await signDeletion(master, address));
  await removeWallet(wallet);
}

export type OpeningStep = "passkey" | "opening" | "checking";

export async function createWallet(
  phrase: string,
  withPasskey: boolean,
  onStep: (step: OpeningStep) => void,
): Promise<WhisperWallet> {
  const onCheck = () => onStep("checking");
  const { master, keypair } = await readWords(phrase);
  if (withPasskey) {
    onStep("passkey");
    const { rpId, ...passkey } = await createWalletPasskey();
    onStep("opening");
    const address = await openWallet(keypair, master, passkey, "", onCheck);
    const { credentialId } = passkey;
    return save({ address, master, signer: { kind: "passkey", credentialId, rpId } });
  }
  onStep("opening");
  return save({
    address: await openWallet(keypair, master, null, "", onCheck),
    master,
    signer: { kind: "words", secretKey: keypair.secret() },
  });
}

export async function restoreWallet(phrase: string): Promise<WhisperWallet> {
  const { master, keypair } = await readWords(phrase);
  return save({
    address: await findWallet(keypair),
    master,
    signer: { kind: "words", secretKey: keypair.secret() },
  });
}

export function createPerson({ address, master, signer }: WhisperWallet): Person {
  const wallet = { address, master, sign: signWith(signer) };
  return new Person(wallet, whisperStorage, "", TRUSTED_CONTRACT);
}

function signWith(signer: WhisperWallet["signer"]) {
  if (signer.kind === "words") return signWithWords(Keypair.fromSecret(signer.secretKey));
  return (hashHex: string) => signWithPasskey(signer.credentialId, signer.rpId, hashHex);
}

async function readWords(phrase: string) {
  const { secretKey } = await deriveKeypairFromRecoveryPhrase(phrase);
  return { master: await deriveSecretsKey(phrase), keypair: Keypair.fromSecret(secretKey) };
}

/**
 * The wallets from before 28 December 2026 are gone. This clears what browsers still have of them.
 * It can be deleted once everyone has opened the page again.
 */
export function forgetOldWallets() {
  const old = Object.keys(window.localStorage).filter(
    (key) => key.startsWith("ink402") && key !== STORAGE_KEY,
  );
  if (old.length === 0) return;
  for (const key of old) window.localStorage.removeItem(key);
  window.indexedDB.deleteDatabase("ink402-whisper");
  turnPushOff().catch(() => {});
}

function save(wallet: WhisperWallet): WhisperWallet {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
  return wallet;
}
