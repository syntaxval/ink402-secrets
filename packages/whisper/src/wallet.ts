import { bytesToHex, signerName, wordsSignature } from "@ink402/signers";
import { Keypair, rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { PUBLIC_RPC_URL, type SignHash } from "./contract.js";

/**
 * The fingerprint of the code that every wallet runs, `contracts/passkey-account`. It is fixed here
 * because a wallet with other code could let anyone in. `upload-passkey-wasm.ts` compares it.
 */
export const WALLET_CODE_HASH = "bafddc0c14b2f7b528f7268da413d994a324e9f524e14219880d6416803911c3";

/** A new wallet may take a moment to show up on Stellar's public server. */
const ATTEMPTS = 8;
const RETRY_AFTER_MS = 1500;

export interface Passkey {
  credentialId: string;
  /** 65 bytes in hex. */
  publicKeyHex: string;
}

/** Everyone who can sign for a wallet. */
export interface WalletKeys {
  /** The public key from the owner's 12 words, 32 bytes in hex. */
  words: string;
  passkey: Passkey | null;
}

/** What the server saves about a wallet, signed with the key from the 12 words. */
export interface WalletRecord extends WalletKeys {
  /** Signs which browsers may be woken, and the end of the account. 32 bytes in hex. */
  noticeKey: string;
  /** In base64. */
  signature: string;
}

/** The owner signs this, so the server can't swap a key when they bring their wallet back. */
function walletStatement({ words, passkey, noticeKey }: Omit<WalletRecord, "signature">): Buffer {
  const { credentialId, publicKeyHex } = passkey ?? { credentialId: null, publicKeyHex: null };
  return Buffer.from(
    JSON.stringify(["ink402 wallet v1", words, credentialId, publicKeyHex, noticeKey]),
  );
}

export function isSignedByOwner(record: WalletRecord): boolean {
  return isSignedBy(record.words, walletStatement(record), record.signature);
}

/** One browser that asks to be woken, and the server it asks. */
export interface Notice {
  wallet: string;
  /** The server's push key, so that another server can't use this again. */
  serverKey: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

function noticeStatement({ wallet, serverKey, endpoint, p256dh, auth }: Notice): Buffer {
  return Buffer.from(
    JSON.stringify(["ink402 notice v1", wallet, serverKey, endpoint, p256dh, auth]),
  );
}

export async function signNotice(master: string, notice: Notice): Promise<string> {
  const signature = (await noticeKeypair(master)).sign(noticeStatement(notice));
  return Buffer.from(signature).toString("base64");
}

export function isNoticeSignedBy(noticeKey: string, notice: Notice, signature: string): boolean {
  return isSignedBy(noticeKey, noticeStatement(notice), signature);
}

function deletionStatement(wallet: string): Buffer {
  return Buffer.from(JSON.stringify(["ink402 delete v1", wallet]));
}

/** Asks the server to forget this wallet. */
export async function signDeletion(master: string, wallet: string): Promise<string> {
  const signature = (await noticeKeypair(master)).sign(deletionStatement(wallet));
  return Buffer.from(signature).toString("base64");
}

export function isDeletionSignedBy(noticeKey: string, wallet: string, signature: string): boolean {
  return isSignedBy(noticeKey, deletionStatement(wallet), signature);
}

function isSignedBy(publicKeyHex: string, statement: Buffer, signature: string): boolean {
  const bytes = Buffer.from(signature, "base64");
  if (bytes.length !== 64) return false;
  const publicKey = StrKey.encodeEd25519PublicKey(Buffer.from(publicKeyHex, "hex"));
  return Keypair.fromPublicKey(publicKey).verify(statement, bytes);
}

/** Comes from the key that opens secrets, so a browser can sign without asking its owner. */
async function noticeKeypair(master: string): Promise<Keypair> {
  const material = await crypto.subtle.importKey("raw", Buffer.from(master, "hex"), "HKDF", false, [
    "deriveBits",
  ]);
  const info = new TextEncoder().encode("ink402 notice key v1");
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info },
    material,
    256,
  );
  return Keypair.fromRawEd25519Seed(Buffer.from(bits));
}

/** The wallet contract's keys by name, in the order that Stellar sorts them. */
export function signersOf({ words, passkey }: WalletKeys): xdr.ScVal {
  const wordsKey = Buffer.from(words, "hex");
  const signers = [{ name: signerName(wordsKey), kind: "Ed25519", key: wordsKey }];
  if (passkey) {
    const key = Buffer.from(passkey.publicKeyHex, "hex");
    signers.push({ name: passkey.credentialId, kind: "WebAuthn", key });
  }
  return xdr.ScVal.scvMap(
    signers
      .map(({ name, ...signer }) => ({ name: Buffer.from(name, "utf8"), ...signer }))
      .sort((a, b) => Buffer.compare(a.name, b.name))
      .map(
        ({ name, kind, key }) =>
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvBytes(name),
            val: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(kind), xdr.ScVal.scvBytes(key)]),
          }),
      ),
  );
}

/** Everything Stellar stores for a wallet that runs our code and has exactly these keys. */
export function walletOnChain(keys: WalletKeys): xdr.ScVal {
  return xdr.ScVal.scvContractInstance(
    new xdr.ScContractInstance({
      executable: xdr.ContractExecutable.contractExecutableWasm(
        Buffer.from(WALLET_CODE_HASH, "hex"),
      ),
      storage: [new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("signers"), val: signersOf(keys) })],
    }),
  );
}

/**
 * Check on Stellar that this wallet runs our code and that only these keys can sign for it. The
 * code has no way to change the keys later, so once is enough.
 */
export async function checkWallet(address: string, keys: WalletKeys, rpcUrl = PUBLIC_RPC_URL) {
  if (!StrKey.isValidContract(address))
    throw new Error("The server named something else than an account");
  const found = await readWallet(new rpc.Server(rpcUrl), address);
  if (found !== walletOnChain(keys).toXDR("base64")) {
    throw new Error("Don't use this account. It isn't only yours, so the server may be cheating.");
  }
}

async function readWallet(server: rpc.Server, address: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { val } = await server.getContractData(
        address,
        xdr.ScVal.scvLedgerKeyContractInstance(),
      );
      if (val.type !== "contractData") throw new Error("not a contract");
      return val.contractData.val.toXDR("base64");
    } catch (cause) {
      if (attempt === ATTEMPTS) {
        throw new Error("Couldn't check your account. Please try again.", { cause });
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
    }
  }
}

/**
 * Open a wallet that only these keys can sign for. Returns its address. `onCheck` is called when
 * the wallet is there and the check on Stellar starts.
 */
export async function openWallet(
  words: Keypair,
  master: string,
  passkey: Passkey | null,
  apiUrl = "",
  onCheck?: () => void,
): Promise<string> {
  const keys = { words: bytesToHex(words.rawPublicKey()), passkey };
  const noticeKey = bytesToHex((await noticeKeypair(master)).rawPublicKey());
  const signature = Buffer.from(words.sign(walletStatement({ ...keys, noticeKey }))).toString(
    "base64",
  );
  const { address } = await call<{ address: string }>(`${apiUrl}/api/wallets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...keys, noticeKey, signature }),
  });
  onCheck?.();
  await checkWallet(address, keys);
  return address;
}

/** Find the wallet that these words opened. */
export async function findWallet(words: Keypair, apiUrl = ""): Promise<string> {
  const mine = bytesToHex(words.rawPublicKey());
  const { address, ...record } = await call<WalletRecord & { address: string }>(
    `${apiUrl}/api/wallets/by-words/${mine}`,
  );
  if (record.words !== mine || !isSignedByOwner(record)) {
    throw new Error(
      "The server named an account that your words didn't open, so it may be cheating.",
    );
  }
  await checkWallet(address, record);
  return address;
}

/** Signs payments with the key from the 12 words. */
export function signWithWords(words: Keypair): SignHash {
  return async (hashHex) =>
    wordsSignature(words.rawPublicKey(), words.sign(Buffer.from(hashHex, "hex")));
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `The server didn't answer (${response.status})`);
  return body;
}
