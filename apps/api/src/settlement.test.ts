import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Memo,
  Networks,
  NotFoundError,
  nativeToScVal,
  Operation,
  StrKey,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SeededCatalogItem } from "./catalog.js";
import { requireSignerChange } from "./payment-checks.js";
import {
  AlreadyBoughtError,
  PaymentPendingError,
  PaymentUsedError,
  StellarTestnetRelayer,
} from "./stellar-testnet.js";
import { MemoryStore } from "./store.js";
import { paymentReference } from "./x402.js";

const relayerKeypair = Keypair.random();
const treasury = Keypair.random().publicKey();
const author = Keypair.random().publicKey();
const usdc = new Asset("USDC", relayerKeypair.publicKey());
const usdcContractId = usdc.contractId(Networks.TESTNET);
const splitter = StrKey.encodeContract(Buffer.alloc(32, 9));

function secret(slug: string): SeededCatalogItem {
  return {
    id: slug,
    slug,
    title: slug,
    creatorName: "Anonymous",
    creatorAddress: author,
    kind: "secret",
    accessMode: "unlock_once",
    pricing: { type: "fixed", priceUsdc: "1.00" },
    summary: "teaser",
    mimeType: "text/plain",
    autographTier: "metadata",
    previewPayload: {},
    fullContent: `the text of ${slug}`,
    originalSha256: "00",
  };
}

/** A relayer whose network calls are fakes, so tests decide what Stellar answers. */
async function setup() {
  const store = new MemoryStore();
  const [one, two] = [secret("one"), secret("two")];
  await store.createItem(one);
  await store.createItem(two);
  const relayer = new StellarTestnetRelayer(store);
  const buyer = Keypair.random();
  const network = {
    send: vi.fn(async (tx: Transaction) => ({
      status: "PENDING",
      hash: Buffer.from(tx.hash()).toString("hex"),
    })),
    outcome: vi.fn(
      async (): Promise<{ status: string; ledger: number }> => ({
        status: "SUCCESS",
        ledger: 1,
      }),
    ),
    simulate: vi.fn(async () => ({ transactionData: {}, result: {} })),
    lookUp: vi.fn(async (): Promise<{ successful: boolean }> => ({ successful: true })),
    ledgerTime: Date.now(),
  };
  Object.assign(relayer, {
    initPromise: Promise.resolve({
      relayerKeypair,
      testUsdc: usdc,
      usdcSacId: usdcContractId,
      creatorAddresses: {},
      treasuryAddress: treasury,
      splitterContractId: splitter,
      splitterFeeBps: 200,
      passkeyWasmHash: null,
    }),
    sorobanRpc: {
      sendTransaction: network.send,
      getTransaction: network.outcome,
      simulateTransaction: network.simulate,
    },
    horizon: {
      loadAccount: async () => ({
        sequenceNumber: () => "0",
        balances: [
          {
            asset_type: "credit_alphanum4",
            asset_code: "USDC",
            asset_issuer: relayerKeypair.publicKey(),
            balance: "50",
          },
        ],
      }),
      ledgers: () => ({
        order: () => ({
          limit: () => ({
            call: async () => ({
              records: [{ closed_at: new Date(network.ledgerTime).toISOString() }],
            }),
          }),
        }),
      }),
      transactions: () => ({ transaction: () => ({ call: network.lookUp }) }),
    },
  });

  function classicPayment(
    options: {
      slug?: string;
      to?: string;
      toAuthor?: string;
      fee?: string;
      purpose?: "reveal" | "post";
    } = {},
  ) {
    const tx = new TransactionBuilder(new Account(buyer.publicKey(), "0"), {
      fee: "0",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: options.to ?? author,
          asset: usdc,
          amount: options.toAuthor ?? "0.98",
        }),
      )
      .addOperation(
        Operation.payment({ destination: treasury, asset: usdc, amount: options.fee ?? "0.02" }),
      )
      .addMemo(
        Memo.text(paymentReference(options.slug ?? "one", buyer.publicKey(), options.purpose).memo),
      )
      .setTimeout(120)
      .build();
    tx.sign(buyer);
    return tx.toXDR();
  }

  function contractPayment(options: { slug?: string; token?: string; networkFee?: string } = {}) {
    const wallet = buyer.publicKey();
    const tx = new TransactionBuilder(new Account(wallet, "0"), {
      fee: options.networkFee ?? "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        new Contract(splitter).call(
          "pay",
          new Address(wallet).toScVal(),
          new Address(author).toScVal(),
          new Address(options.token ?? usdcContractId).toScVal(),
          nativeToScVal(10_000_000n, { type: "i128" }),
          nativeToScVal(0n, { type: "i128" }),
          nativeToScVal(paymentReference(options.slug ?? "one", wallet).contractRef, {
            type: "string",
          }),
        ),
      )
      .setTimeout(90)
      .build();
    tx.sign(buyer);
    return tx.toXDR();
  }

  const settle = (item: SeededCatalogItem, signedTransactionXdr: string) =>
    relayer.settleSignedPayment({
      item,
      priceUsdc: "1.00",
      signedTransactionXdr,
      creatorSlugs: [],
    });
  const owns = async (slug: string) =>
    (await store.getEntitlement(slug, buyer.publicKey())) !== null;
  return {
    store,
    relayer,
    network,
    buyer,
    one,
    two,
    classicPayment,
    contractPayment,
    settle,
    owns,
  };
}

describe("settling a payment", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    vi.useRealTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    t = await setup();
  });

  it("sells the secret that was paid for, in both payment forms", async () => {
    const classic = await t.settle(t.one, t.classicPayment());
    expect(classic.purchase?.stampedContent).toContain("the text of one");
    expect(classic.split).toMatchObject({ creatorAmountUsdc: "0.98", feeAmountUsdc: "0.02" });
    const viaContract = await t.settle(t.two, t.contractPayment({ slug: "two" }));
    expect(viaContract.purchase?.stampedContent).toContain("the text of two");
  });

  it("refuses a payment made for another secret by the same author at the same price", async () => {
    await expect(t.settle(t.two, t.classicPayment({ slug: "one" }))).rejects.toThrow(
      "made for something else",
    );
    await expect(t.settle(t.two, t.contractPayment({ slug: "one" }))).rejects.toThrow(
      "made for something else",
    );
    expect(t.network.send).not.toHaveBeenCalled();
  });

  it("puts a secret on the wall only for a payment made for posting it", async () => {
    const draft = { ...secret("draft"), creatorAddress: t.buyer.publicKey(), published: false };
    await t.store.createItem(draft);
    const isListed = async () => (await t.store.listItems()).some((i) => i.slug === "draft");
    const post = (tx: string) =>
      t.relayer.settleSignedPayment({
        item: draft,
        priceUsdc: "1.00",
        signedTransactionXdr: tx,
        creatorSlugs: [],
        purpose: "post",
      });
    const asPurchase = t.classicPayment({ slug: "draft", to: treasury });
    await expect(post(asPurchase)).rejects.toThrow("made for something else");
    const toMyself = t.classicPayment({ slug: "draft", purpose: "post", to: t.buyer.publicKey() });
    await expect(post(toMyself)).rejects.toThrow("doesn't go to");
    expect(await isListed()).toBe(false);

    const settled = await post(t.classicPayment({ slug: "draft", purpose: "post", to: treasury }));
    expect(settled).toMatchObject({ payTo: treasury, purchase: null });
    expect(await isListed()).toBe(true);
    // Paying to post is not buying.
    expect(await t.owns("draft")).toBe(false);
  });

  it("uses each payment once, even when it's sent twice at the same moment", async () => {
    const signed = t.classicPayment();
    const results = await Promise.allSettled([t.settle(t.one, signed), t.settle(t.one, signed)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(t.network.send).toHaveBeenCalledTimes(1);
  });

  it("doesn't hand out the secret for a settled payment copied from the public ledger", async () => {
    const signed = t.classicPayment();
    await t.settle(t.one, signed);
    Object.assign(t.relayer, {
      horizon: { loadAccount: async () => ({ sequenceNumber: () => "1", balances: [] }) },
    });
    await expect(t.settle(t.one, signed)).rejects.toBeInstanceOf(PaymentUsedError);
  });

  it("returns the copy without charging when the owner signs a new payment", async () => {
    await t.settle(t.one, t.classicPayment());
    // A different signed payment, still unused.
    await expect(t.settle(t.one, t.contractPayment())).rejects.toBeInstanceOf(AlreadyBoughtError);
    expect(t.network.send).toHaveBeenCalledTimes(1);
  });

  it("refuses payments that cheat on amount, fee, token or network cost", async () => {
    const cheats = [
      t.classicPayment({ toAuthor: "0.50" }),
      t.classicPayment({ toAuthor: "1.00", fee: "0.0000001" }),
      t.contractPayment({ token: StrKey.encodeContract(Buffer.alloc(32, 3)) }),
      t.contractPayment({ networkFee: "900000000" }),
    ];
    for (const cheat of cheats) await expect(t.settle(t.one, cheat)).rejects.toThrow();
    expect(t.network.send).not.toHaveBeenCalled();
  });

  it("doesn't send a payment that would fail", async () => {
    t.network.simulate.mockResolvedValue({ error: "balance too low" } as never);
    await expect(t.settle(t.one, t.contractPayment())).rejects.toThrow("enough USDC");
    expect(t.network.send).not.toHaveBeenCalled();
  });

  it("lets the buyer try again after Stellar refused a payment", async () => {
    t.network.send.mockResolvedValueOnce({ status: "ERROR", hash: "" });
    await expect(t.settle(t.one, t.classicPayment())).rejects.toThrow("refused");
    await t.settle(t.one, t.contractPayment());
    expect(await t.owns("one")).toBe(true);
  });
});

describe("a payment whose outcome the server didn't see", () => {
  async function interrupted() {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = await setup();
    t.network.send.mockRejectedValueOnce(new Error("connection lost"));
    await expect(t.settle(t.one, t.classicPayment())).rejects.toBeInstanceOf(PaymentPendingError);
    expect(await t.owns("one")).toBe(false);
    // Checked a minute later, when the original request is long gone.
    const later = async (minutes: number) => {
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + minutes * 60_000);
      await t.relayer.reconcilePendingPayments();
      clock.mockRestore();
    };
    return { ...t, later };
  }

  it("gives the buyer the secret once Stellar shows the payment", async () => {
    const t = await interrupted();
    // A second payment is refused, so the buyer can't pay twice while we wait.
    await expect(t.settle(t.one, t.contractPayment())).rejects.toBeInstanceOf(PaymentPendingError);
    await t.later(1);
    expect(await t.owns("one")).toBe(true);
  });

  it("publishes a post once Stellar shows the fee", async () => {
    const t = await interrupted();
    const draft = { ...secret("draft"), published: false };
    await t.store.createItem(draft);
    t.network.send.mockRejectedValueOnce(new Error("connection lost"));
    const signedTransactionXdr = t.classicPayment({ slug: "draft", purpose: "post", to: treasury });
    await expect(
      t.relayer.settleSignedPayment({
        item: draft,
        priceUsdc: "1.00",
        signedTransactionXdr,
        creatorSlugs: [],
        purpose: "post",
      }),
    ).rejects.toBeInstanceOf(PaymentPendingError);
    expect((await t.store.getItemBySlug("draft"))?.published).toBe(false);
    await t.later(1);
    expect((await t.store.getItemBySlug("draft"))?.published).toBe(true);
  });

  it("waits until the deadline has passed on the ledger before it gives up", async () => {
    const t = await interrupted();
    t.network.lookUp.mockRejectedValue(new NotFoundError("missing", {}));
    await t.later(5);
    await expect(t.settle(t.one, t.contractPayment())).rejects.toBeInstanceOf(PaymentPendingError);
    t.network.ledgerTime = Date.now() + 5 * 60_000;
    await t.later(5);
    await t.settle(t.one, t.contractPayment());
    expect(await t.owns("one")).toBe(true);
  });

  it("keeps waiting when Stellar can't be reached", async () => {
    const t = await interrupted();
    t.network.ledgerTime = Date.now() + 5 * 60_000;
    t.network.lookUp.mockRejectedValue(new Error("offline"));
    await t.later(5);
    await expect(t.settle(t.one, t.contractPayment())).rejects.toBeInstanceOf(PaymentPendingError);
  });
});

describe("adding or removing a device", () => {
  const account = StrKey.encodeContract(Buffer.alloc(32, 5));
  const invocation = (contract: string, name: string, inside: xdr.SorobanAuthorizedInvocation[]) =>
    new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: name,
          args: [],
        }),
      ),
      subInvocations: inside,
    });
  const credentialsOf = (address: string) =>
    xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(address).toScAddress(),
        nonce: 1n,
        signatureExpirationLedger: 1,
        signature: xdr.ScVal.scvVoid(),
      }),
    );
  const entry = (
    credentials: xdr.SorobanCredentials,
    rootInvocation: xdr.SorobanAuthorizedInvocation,
  ) => new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation });
  const transfer = invocation(usdcContractId, "transfer", []);
  const addSigner = invocation(account, "add_signer", []);

  it("accepts the account's own request", () => {
    expect(() =>
      requireSignerChange(entry(credentialsOf(account), addSigner), account),
    ).not.toThrow();
  });

  it.each([
    [
      "the relayer's own permission",
      entry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), addSigner),
    ],
    ["another account's permission", entry(credentialsOf(relayerKeypair.publicKey()), addSigner)],
    [
      "a hidden transfer",
      entry(credentialsOf(account), invocation(account, "add_signer", [transfer])),
    ],
    ["a different action", entry(credentialsOf(account), transfer)],
  ])("refuses to sign %s", (_name, attack) => {
    expect(() => requireSignerChange(attack, account)).toThrow();
  });
});
