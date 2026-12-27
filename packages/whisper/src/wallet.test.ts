import { Keypair, rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkWallet,
  findWallet,
  isNoticeSignedBy,
  isSignedByOwner,
  openWallet,
  signNotice,
  type WalletKeys,
  type WalletRecord,
  walletOnChain,
} from "./wallet.js";

const address = StrKey.encodeContract(Buffer.alloc(32, 7));
const other = StrKey.encodeContract(Buffer.alloc(32, 8));
const master = "aa".repeat(32);
const owner = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const words = Buffer.from(owner.rawPublicKey()).toString("hex");
const passkey = { credentialId: "my-key", publicKeyHex: `04${"cd".repeat(64)}` };
const servers = { credentialId: "servers-key", publicKeyHex: `04${"ef".repeat(64)}` };

/** What Stellar says about each wallet. */
function stellarHas(wallets: Record<string, xdr.ScVal>) {
  vi.spyOn(rpc.Server.prototype, "getContractData").mockImplementation(async (contract) => {
    const val = wallets[String(contract)];
    if (!val) throw new Error("not found");
    return {
      val: { type: "contractData", contractData: { val } },
    } as unknown as rpc.Api.LedgerEntryResult;
  });
}

/** A server that answers with this, and remembers what it was sent. */
function serverSays(answer: unknown) {
  const send = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(answer));
  vi.stubGlobal("fetch", send);
  return () => JSON.parse(String(send.mock.calls[0]?.[1]?.body)) as WalletRecord;
}

async function savedRecord(withPasskey: WalletKeys["passkey"]): Promise<WalletRecord> {
  stellarHas({ [address]: walletOnChain({ words, passkey: withPasskey }) });
  const sent = serverSays({ address });
  await openWallet(owner, master, withPasskey);
  return sent();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("opening a wallet", () => {
  it.each([null, passkey])("accepts a wallet with exactly the owner's keys", async (key) => {
    const record = await savedRecord(key);
    expect(record).toMatchObject({ words, passkey: key });
    expect(isSignedByOwner(record)).toBe(true);
  });

  it("refuses a wallet that someone else can also sign for", async () => {
    stellarHas({ [address]: walletOnChain({ words, passkey: servers }) });
    serverSays({ address });
    await expect(openWallet(owner, master, null)).rejects.toThrow("isn't only yours");
    await expect(openWallet(owner, master, passkey)).rejects.toThrow("isn't only yours");
  });

  it("refuses a wallet with the right keys but other code", async () => {
    const honest = walletOnChain({ words, passkey: null });
    if (honest.type !== "scvContractInstance") throw new Error("unexpected");
    const code = (hash: number) =>
      xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32, hash)),
          storage: honest.instance.storage,
        }),
      );
    stellarHas({ [address]: code(9) });
    await expect(checkWallet(address, { words, passkey: null })).rejects.toThrow(
      "isn't only yours",
    );
  });

  it("refuses an address that isn't a contract", async () => {
    await expect(checkWallet(owner.publicKey(), { words, passkey })).rejects.toThrow(
      "something else",
    );
  });
});

describe("bringing a wallet back", () => {
  it.each([null, passkey])("finds the owner's wallet", async (key) => {
    const record = await savedRecord(key);
    serverSays({ address, ...record });
    expect(await findWallet(owner)).toBe(address);
  });

  it("refuses a wallet that the server made with a key of its own", async () => {
    const record = await savedRecord(null);
    stellarHas({ [other]: walletOnChain({ words, passkey: servers }) });
    // The keys match the false wallet, but the owner never signed them.
    serverSays({ address: other, ...record, passkey: servers });
    await expect(findWallet(owner)).rejects.toThrow("your words didn't open");
    // Now the signature is fine, but Stellar shows another key.
    serverSays({ address: other, ...record });
    await expect(findWallet(owner)).rejects.toThrow("isn't only yours");
  });

  it("refuses a wallet that belongs to other words", async () => {
    const stranger = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2));
    const record = await savedRecord(null);
    serverSays({ address, ...record });
    await expect(findWallet(stranger)).rejects.toThrow("your words didn't open");
  });
});

describe("the signature for notifications", () => {
  const notice = { wallet: address, serverKey: "server", endpoint: "e", p256dh: "p", auth: "a" };

  it("only fits the owner's key and this browser", async () => {
    const { noticeKey } = await savedRecord(null);
    const signature = await signNotice(master, notice);
    expect(isNoticeSignedBy(noticeKey, notice, signature)).toBe(true);
    for (const field of ["wallet", "serverKey", "endpoint", "p256dh", "auth"]) {
      expect(isNoticeSignedBy(noticeKey, { ...notice, [field]: "other" }, signature)).toBe(false);
    }
    const strangers = await signNotice("bb".repeat(32), notice);
    expect(isNoticeSignedBy(noticeKey, notice, strangers)).toBe(false);
    expect(isNoticeSignedBy(noticeKey, notice, "nonsense")).toBe(false);
  });

  it("comes from a key that can't sign payments", async () => {
    expect((await savedRecord(null)).noticeKey).not.toBe(words);
  });
});
