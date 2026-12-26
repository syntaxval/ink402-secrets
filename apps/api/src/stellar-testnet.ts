import { createHash } from "node:crypto";
import {
  atomicUnitsToUsdc,
  getStellarExplorerContractUrl,
  getStellarExplorerTxUrl,
  STELLAR_NETWORKS,
  usdcToAtomicUnits,
} from "@ink402/shared";
import {
  Address,
  Asset,
  authorizeEntry,
  Contract,
  Horizon,
  Keypair,
  Memo,
  Networks,
  NotFoundError,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { SeededCatalogItem } from "./catalog.js";
import {
  type CheckedPayment,
  checkSignedPayment,
  checkSplitterCall,
  type ExpectedPayment,
  requireContractCall,
  requireOwnAuthorization,
  requireSignerChange,
  splitAmount,
} from "./payment-checks.js";
import type { Ink402Store, SettlementRecord } from "./store.js";
import {
  type AutographRecord,
  type PaymentPurpose,
  paymentReference,
  stampContentWithAutograph,
} from "./x402.js";

const HORIZON_TESTNET_URL =
  process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const SOROBAN_RPC_TESTNET_URL =
  process.env.STELLAR_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const TREASURY_ROLE = "treasury";
const SPLITTER_CONTRACT_ROLE = "contract:splitter";
const PASSKEY_WASM_ROLE = "wasm:passkey_account";
const WEBAUTHN_RP_ID = process.env.WEBAUTHN_RP_ID ?? "localhost";

// All in stroops (10 million stroops = 1 XLM). The bid is the most we offer per operation to get
// into a busy ledger. Stellar charges the going rate, which is usually far lower.
const FEE_BID = "100000";
const MAX_CLASSIC_FEE = "200000";
const MAX_PAYMENT_FEE = 1_000_000n;
const MAX_ACCOUNT_FEE = 5_000_000n;

/** How many relayer transactions may wait for their turn before we turn new ones away. */
const MAX_RELAYER_QUEUE = 20;

/** Leave a payment alone this long, because the request that sent it may still be waiting. */
const UNPAID_POST_LIFETIME_MS = 60 * 60_000;
const RECONCILE_AFTER_MS = 45_000;

export interface LiveDemoAccount {
  address: string;
  secretKey: string;
  balanceUsdc: string;
  creationTxHash: string;
  assetCode: string;
  assetIssuer: string;
}

export interface LiveSplitSummary {
  splitterContractId: string;
  splitterExplorerUrl: string;
  treasuryAddress: string;
  feeBps: number;
  creatorAmountUsdc: string;
  feeAmountUsdc: string;
  tipUsdc: string;
}

export interface SettledPayment {
  txHash: string;
  payer: string;
  payTo: string;
  settlementMs: number;
  amountUsdc: string;
  /** What the buyer gets. Null for a posting fee. */
  purchase: { stampedContent: string; autograph: AutographRecord } | null;
  split?: LiveSplitSummary;
}

export interface SplitterStatusInfo {
  contractId: string;
  explorerUrl: string;
  usdcSacId: string;
  adminAddress: string;
  treasuryAddress: string;
  feeBps: number;
  maxFeeBps: number;
  totalVolumeUsdc: string;
  totalPayments: number;
  passkeyWasmHash?: string | null;
}

export interface PasskeySignerInfo {
  signerId: string;
  kind: "webauthn" | "ed25519";
  publicKeyHex: string;
  label: string;
}

export interface PasskeyManagementChallengeResult {
  authEntryXdr: string;
  authEntryHashHex: string;
  signatureExpirationLedger: number;
  rpId: string;
}

function buildWebAuthnSignatureScVal(webauthn: {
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

function buildEd25519SignatureScVal(ed25519: {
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

export interface PasskeyAccountResult {
  contractId: string;
  explorerUrl: string;
  credentialId: string;
  balanceUsdc: string;
  deployTxHash: string;
  deployExplorerUrl: string;
  mintTxHash: string;
  rpId: string;
}

export interface PasskeyAuthChallengeResult {
  authEntryXdr: string;
  authEntryHashHex: string;
  signatureExpirationLedger: number;
  rpId: string;
  payTo: string;
  assetContractId: string;
  splitterContractId: string;
  treasuryAddress: string;
  feeBps: number;
  creatorAmountUsdc: string;
  feeAmountUsdc: string;
}

export interface LedgerAccountStatus {
  address: string;
  existsOnChain: boolean;
  hasUsdcTrustline: boolean;
  balanceUsdc: string;
  assetCode: string;
  assetIssuer: string;
}

interface InitializedRelayer {
  relayerKeypair: Keypair;
  testUsdc: Asset;
  usdcSacId: string;
  creatorAddresses: Record<string, string>;
  treasuryAddress: string | null;
  splitterContractId: string | null;
  splitterFeeBps: number;
  passkeyWasmHash: string | null;
}

/** The payer proved their wallet but already owns the secret, so nothing was submitted or charged. */
export class AlreadyBoughtError extends Error {
  constructor(readonly payer: string) {
    super("This wallet already bought this secret");
  }
}

/** This signed payment can't be used again. */
export class PaymentUsedError extends Error {
  constructor() {
    super("This payment was already used. Sign in with your wallet to read what you bought.");
  }
}

/** The payment may have gone through. The buyer must not pay again until we know. */
export class PaymentPendingError extends Error {
  constructor() {
    super(
      "Your payment was sent, but Stellar hasn't confirmed it yet. Don't pay again. Open this secret again in a minute.",
    );
  }
}

/** Stellar refused the transaction, so no money moved. */
class TransactionRejectedError extends Error {}

/**
 * Self-contained Stellar Testnet Relayer & Facilitator backed by Ink402Store (PostgreSQL):
 * - Persists Relayer/USDC-Issuer, Creator payout accounts, and a 500 USDC Demo Buyer wallet
 *   so Friendbot only runs ONCE (0-second restarts and zero Testnet account pollution!).
 * - Wraps buyer-signed 0-fee payment transactions in real Stellar FeeBumpTransactions.
 */
export class StellarTestnetRelayer {
  private readonly horizon: Horizon.Server;
  private readonly sorobanRpc: rpc.Server;
  private readonly store: Ink402Store;
  private initPromise: Promise<InitializedRelayer> | null = null;
  private relayerQueue: Promise<unknown> = Promise.resolve();
  private relayerQueueLength = 0;

  constructor(
    store: Ink402Store,
    horizonUrl: string = HORIZON_TESTNET_URL,
    sorobanRpcUrl: string = SOROBAN_RPC_TESTNET_URL,
  ) {
    this.store = store;
    this.horizon = new Horizon.Server(horizonUrl);
    this.sorobanRpc = new rpc.Server(sorobanRpcUrl);
  }

  private async accountExistsOnChain(publicKey: string): Promise<boolean> {
    try {
      await this.horizon.loadAccount(publicKey);
      return true;
    } catch {
      return false;
    }
  }

  async ensureInitialized(creatorSlugs: string[]): Promise<InitializedRelayer> {
    if (!this.initPromise) {
      this.initPromise = this.initialize(creatorSlugs).catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private async initialize(creatorSlugs: string[]): Promise<InitializedRelayer> {
    // 1. Load persisted Relayer from Postgres (or env), or mint & fund once via Friendbot
    let relayerKeypair: Keypair;
    const savedRelayer = await this.store.getSystemAccount("relayer");
    if (savedRelayer && (await this.accountExistsOnChain(savedRelayer.publicKey))) {
      relayerKeypair = Keypair.fromSecret(savedRelayer.secretKey);
      console.log(`[ink402-testnet] Reusing persisted Relayer ${relayerKeypair.publicKey()}`);
    } else {
      relayerKeypair = process.env.STELLAR_RELAYER_SECRET
        ? Keypair.fromSecret(process.env.STELLAR_RELAYER_SECRET)
        : Keypair.random();
      const relayerPub = relayerKeypair.publicKey();

      if (!(await this.accountExistsOnChain(relayerPub))) {
        console.log(`[ink402-testnet] Funding Testnet Relayer ${relayerPub} via Friendbot...`);
        const fbRes = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(relayerPub)}`);
        if (!fbRes.ok) {
          throw new Error(`Friendbot failed (${fbRes.status}): ${await fbRes.text()}`);
        }
      }

      await this.store.saveSystemAccount({
        role: "relayer",
        publicKey: relayerPub,
        secretKey: relayerKeypair.secret(),
        creationTxHash: null,
      });
    }

    const relayerPub = relayerKeypair.publicKey();
    const testUsdc = new Asset("USDC", relayerPub);

    // 2. Load or create persisted creator accounts for the demo secrets
    const rolesToEnsure = creatorSlugs.map((s) => `creator:${s}`);
    const creatorAddresses: Record<string, string> = {};
    const missingRoles: Array<{ role: string; keypair: Keypair }> = [];

    for (const role of rolesToEnsure) {
      const saved = await this.store.getSystemAccount(role);
      if (saved && (await this.accountExistsOnChain(saved.publicKey))) {
        creatorAddresses[role] = saved.publicKey;
      } else {
        missingRoles.push({ role, keypair: Keypair.random() });
      }
    }

    if (missingRoles.length > 0) {
      const relayerAccount = await this.horizon.loadAccount(relayerPub);
      const txBuilder = new TransactionBuilder(relayerAccount, {
        fee: "100000",
        networkPassphrase: Networks.TESTNET,
      });

      for (const { keypair } of missingRoles) {
        const pub = keypair.publicKey();
        txBuilder
          .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: pub }))
          .addOperation(Operation.createAccount({ destination: pub, startingBalance: "0" }))
          .addOperation(Operation.changeTrust({ source: pub, asset: testUsdc }))
          .addOperation(Operation.endSponsoringFutureReserves({ source: pub }));
      }

      const setupTx = txBuilder.setTimeout(60).build();
      setupTx.sign(relayerKeypair, ...missingRoles.map((m) => m.keypair));

      console.log(
        `[ink402-testnet] Creating ${missingRoles.length} sponsored creator accounts (one-time)...`,
      );
      const setupResult = await this.horizon.submitTransaction(setupTx);

      for (const { role, keypair } of missingRoles) {
        creatorAddresses[role] = keypair.publicKey();
        await this.store.saveSystemAccount({
          role,
          publicKey: keypair.publicKey(),
          // These only receive test money. The server never signs for them, so it keeps no key.
          secretKey: "n/a",
          creationTxHash: setupResult.hash,
        });
      }
    }

    const bySlug: Record<string, string> = {};
    for (const slug of creatorSlugs) {
      const addr = creatorAddresses[`creator:${slug}`];
      if (addr) bySlug[slug] = addr;
    }

    const usdcSacId = testUsdc.contractId(Networks.TESTNET);

    // 3. Load persisted Soroban Ink402Splitter contract & treasury (if deployed)
    const savedTreasury = await this.store.getSystemAccount(TREASURY_ROLE);
    const savedSplitter = await this.store.getSystemAccount(SPLITTER_CONTRACT_ROLE);
    const savedPasskeyWasm = await this.store.getSystemAccount(PASSKEY_WASM_ROLE);
    const splitterContractId =
      process.env.INK402_SPLITTER_CONTRACT_ID ?? savedSplitter?.publicKey ?? null;
    // The fee is stored in the secretKey column. 0 is a valid fee.
    const splitterFeeBps = savedSplitter ? Number(savedSplitter.secretKey) : 200;
    if (!Number.isInteger(splitterFeeBps) || splitterFeeBps < 0) {
      throw new Error(`Invalid saved splitter fee: ${savedSplitter?.secretKey}`);
    }
    const passkeyWasmHash =
      process.env.INK402_PASSKEY_WASM_HASH ?? savedPasskeyWasm?.publicKey ?? null;

    if (splitterContractId) {
      console.log(
        `[ink402-testnet] Soroban Ink402Splitter active: ${splitterContractId} (${(splitterFeeBps / 100).toFixed(2)}% fee)`,
      );
    }

    return {
      relayerKeypair,
      testUsdc,
      usdcSacId,
      creatorAddresses: bySlug,
      treasuryAddress: savedTreasury?.publicKey ?? null,
      splitterContractId,
      splitterFeeBps,
      passkeyWasmHash,
    };
  }

  /**
   * Run one relayer transaction at a time. Stellar numbers each account's transactions, so two
   * sent at the same moment would get the same number and one would fail.
   */
  private async withRelayerAccount<T>(run: (account: Horizon.AccountResponse) => Promise<T>) {
    if (this.relayerQueueLength >= MAX_RELAYER_QUEUE) {
      throw new Error("The server is busy. Please try again in a minute.");
    }
    this.relayerQueueLength += 1;
    const turn = this.relayerQueue.then(async () => {
      const { relayerKeypair } = await this.requireInitialized();
      return run(await this.horizon.loadAccount(relayerKeypair.publicKey()));
    });
    this.relayerQueue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      this.relayerQueueLength -= 1;
    }
  }

  private requireInitialized(): Promise<InitializedRelayer> {
    if (!this.initPromise) throw new Error("The relayer isn't initialized");
    return this.initPromise;
  }

  /** Build, check the cost of, and sign one contract call paid for by the relayer. */
  private async prepareAsRelayer(
    account: Horizon.AccountResponse,
    operation: xdr.Operation,
    maxFee: bigint,
  ): Promise<Transaction> {
    const { relayerKeypair } = await this.requireInitialized();
    const raw = new TransactionBuilder(account, {
      fee: FEE_BID,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(operation)
      .setTimeout(90)
      .build();
    // This simulates the call, so a call that would fail never costs us a fee.
    const prepared = await this.sorobanRpc.prepareTransaction(raw);
    if (BigInt(prepared.fee) > maxFee) {
      throw new Error("This transaction costs more than the server is willing to pay");
    }
    prepared.sign(relayerKeypair);
    return prepared;
  }

  private callAsRelayer(operation: xdr.Operation, maxFee: bigint) {
    return this.withRelayerAccount(async (account) =>
      this.submitSorobanTx(await this.prepareAsRelayer(account, operation, maxFee)),
    );
  }

  /**
   * Read live on-chain Ink402Splitter configuration & cumulative volume stats via Soroban RPC.
   */
  async getSplitterInfo(creatorSlugs: string[]): Promise<SplitterStatusInfo | null> {
    const init = await this.ensureInitialized(creatorSlugs);
    if (!init.splitterContractId) return null;

    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const contract = new Contract(init.splitterContractId);
    const simTx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(contract.call("get_config"))
      .setTimeout(30)
      .build();

    const sim = await this.sorobanRpc.simulateTransaction(simTx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error("Failed to read Ink402Splitter config from Soroban RPC");
    }

    const cfg = scValToNative(sim.result.retval) as {
      admin: string;
      treasury: string;
      fee_bps: number;
      max_fee_bps: number;
      total_volume: bigint;
      total_payments: bigint;
    };

    return {
      contractId: init.splitterContractId,
      explorerUrl: getStellarExplorerContractUrl(STELLAR_NETWORKS.testnet, init.splitterContractId),
      usdcSacId: init.usdcSacId,
      adminAddress: cfg.admin,
      treasuryAddress: cfg.treasury,
      feeBps: Number(cfg.fee_bps),
      maxFeeBps: Number(cfg.max_fee_bps),
      totalVolumeUsdc: atomicUnitsToUsdc(BigInt(cfg.total_volume)),
      totalPayments: Number(cfg.total_payments),
      passkeyWasmHash: init.passkeyWasmHash,
    };
  }

  /** Create a new funded test wallet. Its key goes only to the caller and is never stored. */
  async createDemoBuyer(creatorSlugs: string[], initialUsdc: string): Promise<LiveDemoAccount> {
    const { relayerKeypair, testUsdc } = await this.ensureInitialized(creatorSlugs);
    const buyerKeypair = Keypair.random();
    const buyerPub = buyerKeypair.publicKey();

    const result = await this.withRelayerAccount((relayerAccount) => {
      const tx = new TransactionBuilder(relayerAccount, {
        fee: FEE_BID,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: buyerPub }))
        .addOperation(Operation.createAccount({ destination: buyerPub, startingBalance: "0" }))
        .addOperation(Operation.changeTrust({ source: buyerPub, asset: testUsdc }))
        .addOperation(
          Operation.payment({ destination: buyerPub, asset: testUsdc, amount: initialUsdc }),
        )
        .addOperation(Operation.endSponsoringFutureReserves({ source: buyerPub }))
        .addMemo(Memo.text("ink402 demo wallet"))
        .setTimeout(60)
        .build();
      tx.sign(relayerKeypair, buyerKeypair);
      return this.horizon.submitTransaction(tx);
    });

    return {
      address: buyerPub,
      secretKey: buyerKeypair.secret(),
      balanceUsdc: initialUsdc,
      creationTxHash: result.hash,
      assetCode: testUsdc.getCode(),
      assetIssuer: relayerKeypair.publicKey(),
    };
  }

  /** Smart accounts hold USDC directly. Classic accounts need a trustline first. */
  async canReceiveUsdc(address: string, creatorSlugs: string[]): Promise<boolean> {
    if (address.startsWith("C")) return true;
    return (await this.getLedgerStatus(address, creatorSlugs)).hasUsdcTrustline;
  }

  async getUsdcBalance(address: string, creatorSlugs: string[]): Promise<string> {
    const { relayerKeypair, testUsdc, usdcSacId } = await this.ensureInitialized(creatorSlugs);

    // Soroban Smart Account (C...) holds USDC directly via the Stellar Asset Contract (SAC)
    if (address.startsWith("C")) {
      const relayerAccount = await this.horizon.loadAccount(relayerKeypair.publicKey());
      const sac = new Contract(usdcSacId);
      const simTx = new TransactionBuilder(relayerAccount, {
        fee: "100",
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(sac.call("balance", new Address(address).toScVal()))
        .setTimeout(30)
        .build();
      const sim = await this.sorobanRpc.simulateTransaction(simTx);
      if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
        return "0.00";
      }
      const atomic = BigInt(scValToNative(sim.result.retval));
      return atomicUnitsToUsdc(atomic);
    }

    const account = await this.horizon.loadAccount(address);
    const line = account.balances.find(
      (b) =>
        b.asset_type !== "native" &&
        b.asset_type !== "liquidity_pool_shares" &&
        b.asset_code === testUsdc.getCode() &&
        b.asset_issuer === testUsdc.getIssuer(),
    );
    if (!line || !("balance" in line)) return "0.00";
    const num = Number(line.balance);
    return Number.isFinite(num) ? num.toFixed(2) : "0.00";
  }

  /**
   * The author's own wallet, as stored on the secret. Only the built-in demo secrets
   * pay a server-created account, because nobody wrote them. Posting fees go to the treasury.
   */
  async resolvePayTo(
    creatorSlug: string,
    creatorSlugs: string[],
    purpose: PaymentPurpose = "reveal",
  ): Promise<string> {
    const { creatorAddresses, treasuryAddress } = await this.ensureInitialized(creatorSlugs);
    if (purpose === "post") {
      if (!treasuryAddress) throw new Error("No treasury is set up to receive posting fees");
      return treasuryAddress;
    }
    const demoAddress = creatorAddresses[creatorSlug];
    if (demoAddress) return demoAddress;
    const item = await this.store.getItemBySlug(creatorSlug);
    if (!item) throw new Error(`No secret found for "${creatorSlug}"`);
    return item.creatorAddress;
  }

  async buildGaslessPaymentTxXdr(params: {
    buyerAddress: string;
    creatorSlug: string;
    amountUsdc: string;
    tipUsdc?: string;
    clearSignOnly?: boolean;
    creatorSlugs: string[];
    purpose?: PaymentPurpose;
  }): Promise<{
    innerTxXdr: string;
    networkPassphrase: string;
    payTo: string;
    assetCode: string;
    assetIssuer: string;
    assetContractId: string;
    splitterContractId?: string;
    treasuryAddress?: string;
    feeBps?: number;
    creatorAmountUsdc?: string;
    feeAmountUsdc?: string;
  }> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    const { relayerKeypair, testUsdc, usdcSacId, splitterContractId, treasuryAddress } = init;
    const payTo = await this.resolvePayTo(params.creatorSlug, params.creatorSlugs, params.purpose);
    const buyerAccount = await this.horizon.loadAccount(params.buyerAddress);
    const amountAtomic = BigInt(usdcToAtomicUnits(params.amountUsdc));
    const tipAtomic = BigInt(usdcToAtomicUnits(params.tipUsdc ?? "0"));
    const { creatorAtomic, feeAtomic } = splitAmount(amountAtomic, tipAtomic, init.splitterFeeBps);

    const { contractRef, memo } = paymentReference(
      params.creatorSlug,
      params.buyerAddress,
      params.purpose,
    );

    // Clear-signed 2-op atomic split for Ledger Nano S v5.5 (no Hash/Blind signing needed!)
    // Classic payments can't reach a C... author, so those go through the splitter below.
    if (params.clearSignOnly && treasuryAddress && !payTo.startsWith("C")) {
      const txBuilder = new TransactionBuilder(buyerAccount, {
        fee: "0",
        networkPassphrase: Networks.TESTNET,
      }).addOperation(
        Operation.payment({
          destination: payTo,
          asset: testUsdc,
          amount: atomicUnitsToUsdc(creatorAtomic),
        }),
      );
      if (feeAtomic > 0n) {
        txBuilder.addOperation(
          Operation.payment({
            destination: treasuryAddress,
            asset: testUsdc,
            amount: atomicUnitsToUsdc(feeAtomic),
          }),
        );
      }
      const innerTx = txBuilder.addMemo(Memo.text(memo)).setTimeout(120).build();

      return {
        innerTxXdr: innerTx.toXDR(),
        networkPassphrase: Networks.TESTNET,
        payTo,
        assetCode: testUsdc.getCode(),
        assetIssuer: relayerKeypair.publicKey(),
        assetContractId: usdcSacId,
        splitterContractId: splitterContractId ?? undefined,
        treasuryAddress,
        feeBps: init.splitterFeeBps,
        creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
        feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
      };
    }

    // Prefer Soroban Ink402Splitter for atomic non-custodial creator + treasury split
    if (splitterContractId && treasuryAddress) {
      const contract = new Contract(splitterContractId);
      const rawTx = new TransactionBuilder(buyerAccount, {
        fee: "100",
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(
          contract.call(
            "pay",
            new Address(params.buyerAddress).toScVal(),
            new Address(payTo).toScVal(),
            new Address(usdcSacId).toScVal(),
            nativeToScVal(amountAtomic, { type: "i128" }),
            nativeToScVal(tipAtomic, { type: "i128" }),
            nativeToScVal(contractRef, { type: "string" }),
          ),
        )
        .setTimeout(90)
        .build();

      const preparedTx = await this.sorobanRpc.prepareTransaction(rawTx);

      return {
        innerTxXdr: preparedTx.toXDR(),
        networkPassphrase: Networks.TESTNET,
        payTo,
        assetCode: testUsdc.getCode(),
        assetIssuer: relayerKeypair.publicKey(),
        assetContractId: usdcSacId,
        splitterContractId,
        treasuryAddress,
        feeBps: init.splitterFeeBps,
        creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
        feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
      };
    }

    // Fallback: classic Stellar payment if no Soroban splitter is deployed
    const innerTx = new TransactionBuilder(buyerAccount, {
      fee: "0",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: payTo,
          asset: testUsdc,
          amount: params.amountUsdc,
        }),
      )
      .addMemo(Memo.text(memo))
      .setTimeout(90)
      .build();

    return {
      innerTxXdr: innerTx.toXDR(),
      networkPassphrase: Networks.TESTNET,
      payTo,
      assetCode: testUsdc.getCode(),
      assetIssuer: relayerKeypair.publicKey(),
      assetContractId: usdcSacId,
    };
  }

  private async waitForSorobanTx(
    txHash: string,
  ): Promise<{ txHash: string; ledger: number; returnValue?: xdr.ScVal }> {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      // A failed lookup says nothing about the transaction, so keep asking.
      const txStatus = await this.sorobanRpc.getTransaction(txHash).catch(() => null);
      if (txStatus?.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { txHash, ledger: txStatus.ledger, returnValue: txStatus.returnValue };
      }
      if (txStatus?.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new TransactionRejectedError(`The transaction failed on Stellar (hash=${txHash})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    throw new Error(`Timed out waiting for Stellar to confirm the transaction (hash=${txHash})`);
  }

  private async submitSorobanTx(
    tx: Transaction | ReturnType<typeof TransactionBuilder.buildFeeBumpTransaction>,
  ): Promise<{ txHash: string; ledger: number; returnValue?: xdr.ScVal }> {
    const sendRes = await this.sorobanRpc.sendTransaction(tx);
    if (sendRes.status === "ERROR" || sendRes.status === "TRY_AGAIN_LATER") {
      throw new TransactionRejectedError(
        `Stellar refused the transaction: ${sendRes.errorResult?.toXDR("base64") ?? sendRes.status}`,
      );
    }
    return this.waitForSorobanTx(sendRes.hash);
  }

  getPasskeyConfig(): { rpId: string } {
    return { rpId: WEBAUTHN_RP_ID };
  }

  /**
   * Deploy a fresh Soroban PasskeyAccount (secp256r1 __check_auth) smart account on Testnet
   * and mint initial Testnet USDC directly to its C... contract address (0 XLM needed!).
   */
  async deployPasskeyAccount(params: {
    credentialId: string;
    publicKeyHex: string;
    creatorSlugs: string[];
    initialUsdc?: string;
  }): Promise<PasskeyAccountResult> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    if (!init.passkeyWasmHash) {
      throw new Error("PasskeyAccount WASM hash is not configured. Run upload-passkey-wasm.ts.");
    }

    const pubKeyBytes = Buffer.from(params.publicKeyHex, "hex");
    if (pubKeyBytes.length !== 65 || pubKeyBytes[0] !== 0x04) {
      throw new Error("Expected 65-byte uncompressed secp256r1 public key (0x04 || x || y)");
    }

    const relayerPub = init.relayerKeypair.publicKey();
    // The key is part of the address, so nobody can take a buyer's address with another key.
    const salt = createHash("sha256").update(params.credentialId).update(pubKeyBytes).digest();

    // 1. Deploy PasskeyAccount instance with constructor(public_key, credential_id)
    const deployResult = await this.callAsRelayer(
      Operation.createCustomContract({
        address: Address.fromString(relayerPub),
        wasmHash: Buffer.from(init.passkeyWasmHash, "hex"),
        salt,
        constructorArgs: [
          nativeToScVal(pubKeyBytes, { type: "bytes" }),
          nativeToScVal(Buffer.from(params.credentialId, "utf8"), { type: "bytes" }),
        ],
      }),
      MAX_ACCOUNT_FEE,
    );

    if (!deployResult.returnValue) {
      throw new Error("PasskeyAccount deployment did not return contract address");
    }
    const contractId = Address.fromScVal(deployResult.returnValue).toString();

    // 2. Mint initial Testnet USDC directly to the new C... Smart Account via USDC SAC
    const initialUsdc = params.initialUsdc ?? "500.00";
    const initialAtomic = BigInt(usdcToAtomicUnits(initialUsdc));
    const mintResult = await this.callAsRelayer(
      new Contract(init.usdcSacId).call(
        "mint",
        new Address(contractId).toScVal(),
        nativeToScVal(initialAtomic, { type: "i128" }),
      ),
      MAX_ACCOUNT_FEE,
    );

    return {
      contractId,
      explorerUrl: getStellarExplorerContractUrl(STELLAR_NETWORKS.testnet, contractId),
      credentialId: params.credentialId,
      balanceUsdc: initialUsdc,
      deployTxHash: deployResult.txHash,
      deployExplorerUrl: getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, deployResult.txHash),
      mintTxHash: mintResult.txHash,
      rpId: WEBAUTHN_RP_ID,
    };
  }

  /**
   * Simulate Ink402Splitter.pay() for a C... Passkey Smart Account and return the exact
   * unsigned SorobanAuthorizationEntry + 32-byte preimage hash for Touch ID / WebAuthn signing.
   */
  async buildPasskeyAuthChallenge(params: {
    smartAccountAddress: string;
    creatorSlug: string;
    amountUsdc: string;
    tipUsdc?: string;
    creatorSlugs: string[];
    purpose?: PaymentPurpose;
  }): Promise<PasskeyAuthChallengeResult> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    if (!init.splitterContractId || !init.treasuryAddress) {
      throw new Error("Soroban Ink402Splitter is not configured on this server");
    }

    const payTo = await this.resolvePayTo(params.creatorSlug, params.creatorSlugs, params.purpose);
    const amountAtomic = BigInt(usdcToAtomicUnits(params.amountUsdc));
    const tipAtomic = BigInt(usdcToAtomicUnits(params.tipUsdc ?? "0"));
    const { creatorAtomic, feeAtomic } = splitAmount(amountAtomic, tipAtomic, init.splitterFeeBps);

    const { contractRef } = paymentReference(
      params.creatorSlug,
      params.smartAccountAddress,
      params.purpose,
    );
    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const splitter = new Contract(init.splitterContractId);
    const simTx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        splitter.call(
          "pay",
          new Address(params.smartAccountAddress).toScVal(),
          new Address(payTo).toScVal(),
          new Address(init.usdcSacId).toScVal(),
          nativeToScVal(amountAtomic, { type: "i128" }),
          nativeToScVal(tipAtomic, { type: "i128" }),
          nativeToScVal(contractRef, { type: "string" }),
        ),
      )
      .setTimeout(90)
      .build();

    const sim = await this.sorobanRpc.simulateTransaction(simTx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.auth?.length) {
      throw new Error(
        `Passkey simulation failed: ${"error" in sim ? sim.error : "no auth entries returned"}`,
      );
    }

    const rawEntry = sim.result.auth[0];
    if (!rawEntry) {
      throw new Error("Missing SorobanAuthorizationEntry from simulation");
    }

    const signatureExpirationLedger = sim.latestLedger + 30;
    let capturedHashHex = "";
    const preparedEntry = await authorizeEntry(
      rawEntry,
      async (_preimage, payload) => {
        capturedHashHex = Buffer.from(payload).toString("hex");
        return { signatureScVal: xdr.ScVal.scvVoid() };
      },
      signatureExpirationLedger,
      Networks.TESTNET,
    );

    if (!capturedHashHex) {
      throw new Error("Failed to derive Soroban authorization preimage hash");
    }

    return {
      authEntryXdr: preparedEntry.toXDR("base64"),
      authEntryHashHex: capturedHashHex,
      signatureExpirationLedger,
      rpId: WEBAUTHN_RP_ID,
      payTo,
      assetContractId: init.usdcSacId,
      splitterContractId: init.splitterContractId,
      treasuryAddress: init.treasuryAddress,
      feeBps: init.splitterFeeBps,
      creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
      feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
    };
  }

  /**
   * List all registered signers (devices + Emergency Recovery Keys) on a PasskeyAccount v2 contract.
   */
  async listPasskeySigners(
    contractId: string,
    creatorSlugs: string[],
  ): Promise<PasskeySignerInfo[]> {
    const init = await this.ensureInitialized(creatorSlugs);
    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const contract = new Contract(contractId);
    const simTx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(contract.call("list_signers"))
      .setTimeout(30)
      .build();

    const sim = await this.sorobanRpc.simulateTransaction(simTx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error(
        `Failed to read PasskeyAccount signers: ${rpc.Api.isSimulationError(sim) ? sim.error : "unknown error"}`,
      );
    }

    const rawList = scValToNative(sim.result.retval) as Array<{
      signer_id: Buffer | Uint8Array;
      key: [string, Buffer | Uint8Array];
      label: string;
    }>;

    return rawList.map((rec) => {
      const [variant, keyBytes] = rec.key;
      return {
        signerId: Buffer.from(rec.signer_id).toString("utf8"),
        kind: variant === "Ed25519" ? "ed25519" : "webauthn",
        publicKeyHex: Buffer.from(keyBytes).toString("hex"),
        label: rec.label,
      };
    });
  }

  /**
   * Simulate PasskeyAccount.add_signer(...) and return the unsigned Soroban auth entry
   * + 32-byte hash for an existing registered passkey to approve with Touch ID.
   */
  async preparePasskeyAddSigner(params: {
    contractId: string;
    signerId: string;
    signerKind: "webauthn" | "ed25519";
    publicKeyHex: string;
    label: string;
    creatorSlugs: string[];
  }): Promise<PasskeyManagementChallengeResult> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const contract = new Contract(params.contractId);

    const keyScVal =
      params.signerKind === "ed25519"
        ? xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol("Ed25519"),
            xdr.ScVal.scvBytes(Buffer.from(params.publicKeyHex, "hex")),
          ])
        : xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol("WebAuthn"),
            xdr.ScVal.scvBytes(Buffer.from(params.publicKeyHex, "hex")),
          ]);

    const simTx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        contract.call(
          "add_signer",
          nativeToScVal(Buffer.from(params.signerId, "utf8"), { type: "bytes" }),
          keyScVal,
          nativeToScVal(params.label, { type: "string" }),
        ),
      )
      .setTimeout(60)
      .build();

    const sim = await this.sorobanRpc.simulateTransaction(simTx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.auth?.length) {
      throw new Error(
        `add_signer simulation failed: ${rpc.Api.isSimulationError(sim) ? sim.error : "missing auth entry"}`,
      );
    }

    const latestLedger = await this.sorobanRpc.getLatestLedger();
    const signatureExpirationLedger = latestLedger.sequence + 100;
    const authEntry = sim.result.auth[0];
    if (!authEntry) {
      throw new Error("Passkey management simulation returned no auth entry");
    }
    const authEntryXdr = authEntry.toXDR("base64");

    let authEntryHashHex = "";
    await authorizeEntry(
      xdr.SorobanAuthorizationEntry.fromXDR(authEntryXdr, "base64"),
      async (preimage) => {
        authEntryHashHex = createHash("sha256").update(preimage.toXDR()).digest("hex");
        return { signatureScVal: xdr.ScVal.scvVoid() };
      },
      signatureExpirationLedger,
      Networks.TESTNET,
    );

    return {
      authEntryXdr,
      authEntryHashHex,
      signatureExpirationLedger,
      rpId: this.getPasskeyConfig().rpId,
    };
  }

  /**
   * Simulate PasskeyAccount.remove_signer(...) and return the unsigned Soroban auth entry
   * + 32-byte hash for an existing registered passkey to approve revoking a lost device.
   */
  async preparePasskeyRemoveSigner(params: {
    contractId: string;
    signerId: string;
    creatorSlugs: string[];
  }): Promise<PasskeyManagementChallengeResult> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const contract = new Contract(params.contractId);

    const simTx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        contract.call(
          "remove_signer",
          nativeToScVal(Buffer.from(params.signerId, "utf8"), { type: "bytes" }),
        ),
      )
      .setTimeout(60)
      .build();

    const sim = await this.sorobanRpc.simulateTransaction(simTx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.auth?.length) {
      throw new Error(
        `remove_signer simulation failed: ${rpc.Api.isSimulationError(sim) ? sim.error : "missing auth entry"}`,
      );
    }

    const latestLedger = await this.sorobanRpc.getLatestLedger();
    const signatureExpirationLedger = latestLedger.sequence + 100;
    const authEntry = sim.result.auth[0];
    if (!authEntry) {
      throw new Error("Passkey management simulation returned no auth entry");
    }
    const authEntryXdr = authEntry.toXDR("base64");

    let authEntryHashHex = "";
    await authorizeEntry(
      xdr.SorobanAuthorizationEntry.fromXDR(authEntryXdr, "base64"),
      async (preimage) => {
        authEntryHashHex = createHash("sha256").update(preimage.toXDR()).digest("hex");
        return { signatureScVal: xdr.ScVal.scvVoid() };
      },
      signatureExpirationLedger,
      Networks.TESTNET,
    );

    return {
      authEntryXdr,
      authEntryHashHex,
      signatureExpirationLedger,
      rpId: this.getPasskeyConfig().rpId,
    };
  }

  /**
   * Submit a signed PasskeyAccount management operation (add_signer / remove_signer)
   * authorized by either an existing Touch ID passkey OR an Ed25519 Emergency Recovery Card,
   * gaslessly via the relayer, and return the updated on-chain signer list.
   */
  async submitPasskeyManagementTx(params: {
    contractId: string;
    authEntryXdr: string;
    signatureExpirationLedger: number;
    webauthn?: {
      credentialId?: string;
      signatureBase64: string;
      authenticatorDataBase64: string;
      clientDataJsonBase64: string;
    };
    ed25519?: {
      signerId: string;
      signatureBase64: string;
    };
    creatorSlugs: string[];
  }): Promise<{ txHash: string; explorerUrl: string; signers: PasskeySignerInfo[] }> {
    await this.ensureInitialized(params.creatorSlugs);
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(params.authEntryXdr, "base64");
    const call = requireSignerChange(entry, params.contractId);

    const accountSigScVal = params.ed25519
      ? buildEd25519SignatureScVal(params.ed25519)
      : params.webauthn
        ? buildWebAuthnSignatureScVal(params.webauthn)
        : null;
    if (!accountSigScVal) {
      throw new Error("Either webauthn or ed25519 recovery signature is required");
    }

    const signedEntry = await authorizeEntry(
      entry,
      async () => ({ signatureScVal: accountSigScVal }),
      params.signatureExpirationLedger,
      Networks.TESTNET,
    );

    const { txHash } = await this.callAsRelayer(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(call),
        auth: [signedEntry],
      }),
      MAX_PAYMENT_FEE,
    );
    const signers = await this.listPasskeySigners(params.contractId, params.creatorSlugs);

    return {
      txHash,
      explorerUrl: getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, txHash),
      signers,
    };
  }

  /**
   * Put a public timestamp on Stellar for a @handle claim: a hash in the memo of a transaction
   * that does nothing else. It stores no data, because that would lock up relayer XLM per handle.
   */
  async anchorHandleAttestation(
    handle: string,
    walletAddress: string,
    creatorSlugs: string[],
  ): Promise<{ txHash: string; explorerUrl: string }> {
    const { relayerKeypair } = await this.ensureInitialized(creatorSlugs);
    const commitment = createHash("sha256")
      .update(`ink402:handle:@${handle.toLowerCase()}:${walletAddress}`)
      .digest();

    const submitted = await this.withRelayerAccount((relayerAccount) => {
      const tx = new TransactionBuilder(relayerAccount, {
        fee: FEE_BID,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(Operation.bumpSequence({ bumpTo: "0" }))
        .addMemo(Memo.hash(commitment))
        .setTimeout(30)
        .build();
      tx.sign(relayerKeypair);
      return this.horizon.submitTransaction(tx);
    });
    return {
      txHash: submitted.hash,
      explorerUrl: getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, submitted.hash),
    };
  }

  private async expectedPayment(
    item: SeededCatalogItem,
    priceUsdc: string,
    creatorSlugs: string[],
    purpose: PaymentPurpose = "reveal",
  ): Promise<ExpectedPayment> {
    const init = await this.ensureInitialized(creatorSlugs);
    return {
      purpose,
      itemSlug: item.slug,
      payTo: await this.resolvePayTo(item.slug, creatorSlugs, purpose),
      priceUsdc,
      feeBps: init.splitterFeeBps,
      usdc: init.testUsdc,
      usdcContractId: init.usdcSacId,
      splitterContractId: init.splitterContractId,
      treasuryAddress: init.treasuryAddress,
    };
  }

  /** Settle a payment signed with a passkey. The smart account checks the signature on-chain. */
  async settlePasskeyPayment(params: {
    item: SeededCatalogItem;
    priceUsdc: string;
    authEntryXdr: string;
    webauthn: Parameters<typeof buildWebAuthnSignatureScVal>[0];
    smartAccountAddress: string;
    signatureExpirationLedger: number;
    creatorSlugs: string[];
    purpose?: PaymentPurpose;
  }): Promise<SettledPayment> {
    const startedAt = Date.now();
    const expected = await this.expectedPayment(
      params.item,
      params.priceUsdc,
      params.creatorSlugs,
      params.purpose,
    );
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(params.authEntryXdr, "base64");
    const { nonce } = requireOwnAuthorization(entry, params.smartAccountAddress);
    const call = requireContractCall(entry);
    const payment = checkSplitterCall(call, params.smartAccountAddress, expected);

    const signatureScVal = buildWebAuthnSignatureScVal(params.webauthn);
    const signedEntry = await authorizeEntry(
      entry,
      async () => ({ signatureScVal }),
      params.signatureExpirationLedger,
      Networks.TESTNET,
    );
    const operation = Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(call),
      auth: [signedEntry],
    });

    return this.withRelayerAccount(async (account) => {
      const tx = await this.prepareAsRelayer(account, operation, MAX_PAYMENT_FEE);
      // The simulation passed, so the passkey signature is real and its nonce is unused.
      if (
        expected.purpose === "reveal" &&
        (await this.store.getEntitlement(params.item.slug, payment.payer))
      ) {
        throw new AlreadyBoughtError(payment.payer);
      }
      // A smart account accepts each nonce once, so it identifies the payment.
      const id = `passkey:${payment.payer}:${nonce}`;
      return this.payOnce({
        id,
        tx,
        validUntil: tx,
        item: params.item,
        expected,
        payment,
        startedAt,
      });
    });
  }

  /** Settle a payment transaction signed by a G... wallet. The relayer only pays the fee. */
  async settleSignedPayment(params: {
    item: SeededCatalogItem;
    priceUsdc: string;
    signedTransactionXdr: string;
    creatorSlugs: string[];
    purpose?: PaymentPurpose;
  }): Promise<SettledPayment> {
    const startedAt = Date.now();
    const { relayerKeypair } = await this.ensureInitialized(params.creatorSlugs);
    const expected = await this.expectedPayment(
      params.item,
      params.priceUsdc,
      params.creatorSlugs,
      params.purpose,
    );
    const signed = TransactionBuilder.fromXDR(params.signedTransactionXdr, Networks.TESTNET);
    if (!(signed instanceof Transaction)) {
      throw new Error("Expected a standard inner Stellar Transaction XDR");
    }
    const payment = checkSignedPayment(signed, expected);
    if (BigInt(signed.fee) > MAX_PAYMENT_FEE) {
      throw new Error("This transaction costs more than the server is willing to pay");
    }
    if (expected.purpose === "reveal") await this.stopIfAlreadyBought(params.item.slug, signed);

    // Find out for free if the payment would fail. Once sent, a failed payment costs us a fee.
    const affordable = payment.viaContract
      ? rpc.Api.isSimulationSuccess(await this.sorobanRpc.simulateTransaction(signed))
      : Number(await this.getUsdcBalance(payment.payer, params.creatorSlugs)) >=
        Number(atomicUnitsToUsdc(payment.creatorAtomic + payment.feeAtomic));
    if (!affordable) {
      throw new Error("The payment would fail. Check that this wallet has enough USDC.");
    }

    const tx = TransactionBuilder.buildFeeBumpTransaction(
      relayerKeypair,
      (BigInt(signed.fee) + BigInt(MAX_CLASSIC_FEE)).toString(),
      signed,
      Networks.TESTNET,
    );
    tx.sign(relayerKeypair);
    const id = Buffer.from(signed.hash()).toString("hex");
    return this.payOnce({
      id,
      tx,
      validUntil: signed,
      item: params.item,
      expected,
      payment,
      startedAt,
    });
  }

  /**
   * Send a checked payment and record what it paid for. The payment is saved before it's sent, so if
   * anything goes wrong after that, `reconcilePendingPayments` still finishes the purchase.
   */
  private async payOnce(params: {
    id: string;
    tx: Transaction | ReturnType<typeof TransactionBuilder.buildFeeBumpTransaction>;
    validUntil: Transaction;
    item: SeededCatalogItem;
    expected: ExpectedPayment;
    payment: CheckedPayment;
    startedAt: number;
  }): Promise<SettledPayment> {
    const { item, expected, payment } = params;
    const settlement: SettlementRecord = {
      id: params.id,
      txHash: Buffer.from(params.tx.hash()).toString("hex"),
      itemSlug: item.slug,
      buyerAddress: payment.payer,
      payTo: expected.payTo,
      amountUsdc: expected.priceUsdc,
      purpose: expected.purpose,
      expiresAtIso: new Date(Number(params.validUntil.timeBounds?.maxTime) * 1000).toISOString(),
    };
    const claim = await this.store.claimSettlement(settlement);
    if (claim === "used") throw new PaymentUsedError();
    if (claim !== "claimed") throw new PaymentPendingError();

    let purchase: SettledPayment["purchase"];
    try {
      await this.submitSorobanTx(params.tx);
      purchase = await this.recordPayment(settlement, item);
    } catch (err) {
      if (err instanceof TransactionRejectedError) {
        await this.store.failSettlement(settlement.id);
        throw err;
      }
      console.error(`[ink402] Payment ${settlement.txHash} is unconfirmed:`, err);
      throw new PaymentPendingError();
    }

    const { splitterContractId, treasuryAddress } = expected;
    return {
      purchase,
      txHash: settlement.txHash,
      payer: payment.payer,
      payTo: expected.payTo,
      settlementMs: Date.now() - params.startedAt,
      amountUsdc: expected.priceUsdc,
      split:
        splitterContractId && treasuryAddress
          ? {
              splitterContractId,
              splitterExplorerUrl: getStellarExplorerContractUrl(
                STELLAR_NETWORKS.testnet,
                splitterContractId,
              ),
              treasuryAddress,
              feeBps: expected.feeBps,
              creatorAmountUsdc: atomicUnitsToUsdc(payment.creatorAtomic),
              feeAmountUsdc: atomicUnitsToUsdc(payment.feeAtomic),
              tipUsdc: atomicUnitsToUsdc(payment.tipAtomic),
            }
          : undefined,
    };
  }

  /** Give the payer what they paid for. Posting puts the secret on the wall and hands out nothing. */
  private async recordPayment(settlement: SettlementRecord, item: SeededCatalogItem) {
    if (settlement.purpose === "reveal") return this.recordPurchase(settlement, item);
    if (!(await this.store.completePosting(settlement.id, item.slug))) {
      throw new Error("The posting fee was already recorded");
    }
    return null;
  }

  private async recordPurchase(settlement: SettlementRecord, item: SeededCatalogItem) {
    const { itemSlug, buyerAddress, txHash, amountUsdc } = settlement;
    const { stampedContent, autographId, autographedSha256 } = stampContentWithAutograph(
      item,
      buyerAddress,
      txHash,
    );
    const settledAtIso = new Date().toISOString();
    const autograph: AutographRecord = {
      autographId,
      itemSlug,
      creatorAddress: settlement.payTo,
      buyerAddress,
      txHash,
      originalSha256: item.originalSha256,
      autographedSha256,
      tier: item.autographTier,
      settledAtIso,
    };
    const saved = await this.store.completeSettlement(settlement.id, autograph, {
      itemSlug,
      buyerAddress,
      txHash,
      nonce: settlement.id,
      amountUsdc,
      autographId,
      grantedAtIso: settledAtIso,
    });
    if (!saved) throw new Error("The purchase was already recorded");
    return { stampedContent, autograph };
  }

  /** Forget drafts that were never paid for. */
  async deleteUnpaidPosts(): Promise<void> {
    await this.store.deleteUnpaidPosts(new Date(Date.now() - UNPAID_POST_LIFETIME_MS));
  }

  /** Finish payments whose outcome we never saw, for example because the server stopped. */
  async reconcilePendingPayments(): Promise<void> {
    const pending = await this.store.listPendingSettlements(
      new Date(Date.now() - RECONCILE_AFTER_MS),
    );
    for (const settlement of pending) {
      try {
        const outcome = await this.lookUpOutcome(settlement);
        if (outcome === "failed") await this.store.failSettlement(settlement.id);
        if (outcome !== "paid") continue;
        const item = await this.store.getItemBySlug(settlement.itemSlug);
        if (item) await this.recordPayment(settlement, item);
      } catch (err) {
        console.error(`[ink402] Could not check payment ${settlement.txHash}:`, err);
      }
    }
  }

  private async lookUpOutcome(
    settlement: SettlementRecord,
  ): Promise<"paid" | "failed" | "unknown"> {
    // Read the ledger clock before the lookup. A payment that is missing after its deadline
    // has passed on the ledger itself can never arrive.
    const latest = await this.horizon.ledgers().order("desc").limit(1).call();
    const ledgerTime = new Date(latest.records[0]?.closed_at ?? 0).getTime();
    try {
      const found = await this.horizon.transactions().transaction(settlement.txHash).call();
      return found.successful ? "paid" : "failed";
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err;
      return ledgerTime > new Date(settlement.expiresAtIso).getTime() ? "failed" : "unknown";
    }
  }

  async getLedgerStatus(address: string, creatorSlugs: string[]): Promise<LedgerAccountStatus> {
    const { relayerKeypair, testUsdc } = await this.ensureInitialized(creatorSlugs);
    const assetIssuer = relayerKeypair.publicKey();
    try {
      const account = await this.horizon.loadAccount(address);
      const line = account.balances.find(
        (b) =>
          b.asset_type !== "native" &&
          b.asset_type !== "liquidity_pool_shares" &&
          b.asset_code === testUsdc.getCode() &&
          b.asset_issuer === assetIssuer,
      );
      const balanceUsdc =
        line && "balance" in line && Number.isFinite(Number(line.balance))
          ? Number(line.balance).toFixed(2)
          : "0.00";
      return {
        address,
        existsOnChain: true,
        hasUsdcTrustline: Boolean(line),
        balanceUsdc,
        assetCode: testUsdc.getCode(),
        assetIssuer,
      };
    } catch {
      return {
        address,
        existsOnChain: false,
        hasUsdcTrustline: false,
        balanceUsdc: "0.00",
        assetCode: testUsdc.getCode(),
        assetIssuer,
      };
    }
  }

  /**
   * Ensure the Ledger account exists on Testnet (via Friendbot if new) and return
   * a clear-signed 1-op changeTrust transaction so the user can activate Testnet USDC on Nano S.
   */
  async prepareLedgerTrustline(
    address: string,
    creatorSlugs: string[],
  ): Promise<{ unsignedTxXdr: string; networkPassphrase: string }> {
    const { testUsdc } = await this.ensureInitialized(creatorSlugs);
    if (!(await this.accountExistsOnChain(address))) {
      const fbRes = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(address)}`);
      if (!fbRes.ok) {
        throw new Error(`Friendbot funding failed (${fbRes.status}): ${await fbRes.text()}`);
      }
    }
    const ledgerAccount = await this.horizon.loadAccount(address);
    const tx = new TransactionBuilder(ledgerAccount, {
      fee: "100000",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.changeTrust({ asset: testUsdc }))
      .addMemo(Memo.text("ink402:enable-usdc"))
      .setTimeout(120)
      .build();

    return { unsignedTxXdr: tx.toXDR(), networkPassphrase: Networks.TESTNET };
  }

  async completeLedgerTrustline(params: {
    signedTxXdr: string;
    address: string;
    creatorSlugs: string[];
    initialUsdc?: string;
  }): Promise<{ trustlineTxHash: string; fundTxHash: string; balanceUsdc: string }> {
    const { relayerKeypair, testUsdc } = await this.ensureInitialized(params.creatorSlugs);
    const parsed = TransactionBuilder.fromXDR(params.signedTxXdr, Networks.TESTNET);
    if (!(parsed instanceof Transaction) || parsed.source !== params.address) {
      throw new Error("Invalid Ledger-signed trustline transaction");
    }

    const [operation] = parsed.operations;
    if (
      parsed.operations.length !== 1 ||
      operation?.type !== "changeTrust" ||
      !(operation.line instanceof Asset) ||
      !operation.line.equals(testUsdc)
    ) {
      throw new Error("Expected a transaction that only enables test USDC");
    }

    const trustRes = await this.horizon.submitTransaction(parsed);

    const amount = params.initialUsdc ?? "500.00";
    const fundRes = await this.withRelayerAccount((relayerAccount) => {
      const fundTx = new TransactionBuilder(relayerAccount, {
        fee: FEE_BID,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(Operation.payment({ destination: params.address, asset: testUsdc, amount }))
        .addMemo(Memo.text("ink402:ledger-faucet"))
        .setTimeout(60)
        .build();
      fundTx.sign(relayerKeypair);
      return this.horizon.submitTransaction(fundTx);
    });

    const balanceUsdc = await this.getUsdcBalance(params.address, params.creatorSlugs);
    return {
      trustlineTxHash: trustRes.hash,
      fundTxHash: fundRes.hash,
      balanceUsdc,
    };
  }

  /**
   * Call this only once the payer's signature is verified, right before submitting.
   * Signed transactions are public after they settle, so an old one must not count as proof:
   * it has to be the wallet's next transaction and still be in time.
   */
  private async stopIfAlreadyBought(slug: string, tx: Transaction): Promise<void> {
    if (!(await this.store.getEntitlement(slug, tx.source))) return;
    const account = await this.horizon.loadAccount(tx.source);
    const isNext = BigInt(tx.sequence) === BigInt(account.sequenceNumber()) + 1n;
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    if (!isNext || maxTime * 1000 <= Date.now()) {
      throw new PaymentUsedError();
    }
    throw new AlreadyBoughtError(tx.source);
  }
}
