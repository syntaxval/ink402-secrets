import { createHash, randomBytes } from "node:crypto";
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
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { Ink402Store } from "./store.js";

const HORIZON_TESTNET_URL =
  process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const SOROBAN_RPC_TESTNET_URL =
  process.env.STELLAR_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const DEMO_BUYER_ROLE = "demo_buyer";
const TREASURY_ROLE = "treasury";
const SPLITTER_CONTRACT_ROLE = "contract:splitter";
const BUDGET_VAULT_ROLE = "contract:budget_vault";
const PASSKEY_WASM_ROLE = "wasm:passkey_account";
const WEBAUTHN_RP_ID = process.env.WEBAUTHN_RP_ID ?? "localhost";
const BPS_DENOMINATOR = 10_000n;

export interface LiveDemoAccount {
  address: string;
  secretKey: string;
  balanceUsdc: string;
  creationTxHash: string;
  assetCode: string;
  assetIssuer: string;
  reused: boolean;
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

export interface LiveSettlementResult {
  txHash: string;
  ledger: number;
  settlementMs: number;
  payer: string;
  payTo: string;
  amountUsdc: string;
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
  budgetVaultContractId?: string | null;
  budgetVaultExplorerUrl?: string | null;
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

export interface AgentBudgetStatus {
  vaultContractId: string;
  vaultExplorerUrl: string;
  owner: string;
  agent: string;
  totalCapUsdc: string;
  perTxCapUsdc: string;
  spentUsdc: string;
  remainingUsdc: string;
  expiresAtLedger: number;
  currentLedger: number;
  active: boolean;
  isExpired: boolean;
}

interface InitializedRelayer {
  relayerKeypair: Keypair;
  testUsdc: Asset;
  usdcSacId: string;
  creatorAddresses: Record<string, string>;
  treasuryAddress: string | null;
  splitterContractId: string | null;
  splitterFeeBps: number;
  budgetVaultContractId: string | null;
  passkeyWasmHash: string | null;
}

/** The payer proved their wallet but already owns the secret, so nothing was submitted or charged. */
export class AlreadyBoughtError extends Error {
  constructor(readonly payer: string) {
    super("This wallet already bought this secret");
  }
}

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
          secretKey: keypair.secret(),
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
    const savedBudgetVault = await this.store.getSystemAccount(BUDGET_VAULT_ROLE);
    const savedPasskeyWasm = await this.store.getSystemAccount(PASSKEY_WASM_ROLE);
    const splitterContractId =
      process.env.INK402_SPLITTER_CONTRACT_ID ?? savedSplitter?.publicKey ?? null;
    const splitterFeeBps = savedSplitter ? Number(savedSplitter.secretKey) || 200 : 200;
    const budgetVaultContractId =
      process.env.INK402_BUDGET_VAULT_CONTRACT_ID ?? savedBudgetVault?.publicKey ?? null;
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
      budgetVaultContractId,
      passkeyWasmHash,
    };
  }

  private buildSaltedCommitment(itemSlug: string): { commitment: string; memo: string } {
    const salt = randomBytes(16).toString("hex");
    const digest = createHash("sha256").update(`ink402:${itemSlug}:${salt}`).digest("hex");
    // Opaque 32-char commitment for Soroban contracts, 28-byte max memo for classic Ledger clear-sign
    return {
      commitment: `c:${digest.slice(0, 32)}`,
      memo: `ink402:${digest.slice(0, 21)}`,
    };
  }

  private computeLocalSplit(
    amountAtomic: bigint,
    tipAtomic: bigint,
    feeBps: number,
  ): { creatorAtomic: bigint; feeAtomic: bigint; totalAtomic: bigint } {
    const feeAtomic = (amountAtomic * BigInt(feeBps)) / BPS_DENOMINATOR;
    const creatorAtomic = amountAtomic - feeAtomic + tipAtomic;
    return {
      creatorAtomic,
      feeAtomic,
      totalAtomic: amountAtomic + tipAtomic,
    };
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
      budgetVaultContractId: init.budgetVaultContractId,
      budgetVaultExplorerUrl: init.budgetVaultContractId
        ? getStellarExplorerContractUrl(STELLAR_NETWORKS.testnet, init.budgetVaultContractId)
        : null,
      passkeyWasmHash: init.passkeyWasmHash,
    };
  }

  /**
   * Returns the persisted 500.00 USDC Testnet Demo Buyer wallet (instant!),
   * or creates a brand-new 0-XLM Sponsored-Reserve account once if none exists (or fresh=true).
   */
  async getOrCreateDemoBuyer(
    creatorSlugs: string[],
    options: { fresh?: boolean; initialUsdc?: string } = {},
  ): Promise<LiveDemoAccount> {
    const initialUsdc = options.initialUsdc ?? "500.00";
    const { relayerKeypair, testUsdc } = await this.ensureInitialized(creatorSlugs);

    if (!options.fresh) {
      const saved = await this.store.getSystemAccount(DEMO_BUYER_ROLE);
      if (saved && (await this.accountExistsOnChain(saved.publicKey))) {
        const balanceUsdc = await this.getUsdcBalance(saved.publicKey, creatorSlugs);
        return {
          address: saved.publicKey,
          secretKey: saved.secretKey,
          balanceUsdc,
          creationTxHash: saved.creationTxHash ?? "",
          assetCode: testUsdc.getCode(),
          assetIssuer: relayerKeypair.publicKey(),
          reused: true,
        };
      }
    }

    const buyerKeypair = Keypair.random();
    const buyerPub = buyerKeypair.publicKey();
    const relayerAccount = await this.horizon.loadAccount(relayerKeypair.publicKey());

    const tx = new TransactionBuilder(relayerAccount, {
      fee: "100000",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: buyerPub }))
      .addOperation(Operation.createAccount({ destination: buyerPub, startingBalance: "0" }))
      .addOperation(Operation.changeTrust({ source: buyerPub, asset: testUsdc }))
      .addOperation(
        Operation.payment({
          destination: buyerPub,
          asset: testUsdc,
          amount: initialUsdc,
        }),
      )
      .addOperation(Operation.endSponsoringFutureReserves({ source: buyerPub }))
      .addMemo(Memo.text("ink402 demo wallet"))
      .setTimeout(60)
      .build();

    tx.sign(relayerKeypair, buyerKeypair);
    const result = await this.horizon.submitTransaction(tx);

    await this.store.saveSystemAccount({
      role: DEMO_BUYER_ROLE,
      publicKey: buyerPub,
      secretKey: buyerKeypair.secret(),
      creationTxHash: result.hash,
    });

    return {
      address: buyerPub,
      secretKey: buyerKeypair.secret(),
      balanceUsdc: initialUsdc,
      creationTxHash: result.hash,
      assetCode: testUsdc.getCode(),
      assetIssuer: relayerKeypair.publicKey(),
      reused: false,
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
   * pay a server-created account, because nobody wrote them.
   */
  async resolvePayTo(creatorSlug: string, creatorSlugs: string[]): Promise<string> {
    const { creatorAddresses } = await this.ensureInitialized(creatorSlugs);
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
    const payTo = await this.resolvePayTo(params.creatorSlug, params.creatorSlugs);
    const buyerAccount = await this.horizon.loadAccount(params.buyerAddress);
    const amountAtomic = BigInt(usdcToAtomicUnits(params.amountUsdc));
    const tipAtomic = BigInt(usdcToAtomicUnits(params.tipUsdc ?? "0"));
    const { creatorAtomic, feeAtomic } = this.computeLocalSplit(
      amountAtomic,
      tipAtomic,
      init.splitterFeeBps,
    );

    const { commitment, memo } = this.buildSaltedCommitment(params.creatorSlug);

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
            nativeToScVal(commitment, { type: "string" }),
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
      const txStatus = await this.sorobanRpc.getTransaction(txHash);
      if (txStatus.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { txHash, ledger: txStatus.ledger, returnValue: txStatus.returnValue };
      }
      if (txStatus.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`Soroban transaction failed on-chain (hash=${txHash})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    throw new Error(`Timed out waiting for Soroban transaction finality (hash=${txHash})`);
  }

  private async submitSorobanTx(
    tx: Transaction | ReturnType<typeof TransactionBuilder.buildFeeBumpTransaction>,
  ): Promise<{ txHash: string; ledger: number; returnValue?: xdr.ScVal }> {
    const sendRes = await this.sorobanRpc.sendTransaction(tx);
    if (sendRes.status === "ERROR") {
      throw new Error(
        `Soroban RPC rejected transaction: ${sendRes.errorResult?.toXDR("base64") ?? sendRes.status}`,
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
    const salt = createHash("sha256").update(params.credentialId).digest();

    // 1. Deploy PasskeyAccount instance with constructor(public_key, credential_id)
    const relayerAccount1 = await this.horizon.loadAccount(relayerPub);
    const deployRaw = new TransactionBuilder(relayerAccount1, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.createCustomContract({
          address: Address.fromString(relayerPub),
          wasmHash: Buffer.from(init.passkeyWasmHash, "hex"),
          salt,
          constructorArgs: [
            nativeToScVal(pubKeyBytes, { type: "bytes" }),
            nativeToScVal(Buffer.from(params.credentialId, "utf8"), { type: "bytes" }),
          ],
        }),
      )
      .setTimeout(60)
      .build();

    const deployPrepared = await this.sorobanRpc.prepareTransaction(deployRaw);
    deployPrepared.sign(init.relayerKeypair);
    const deployResult = await this.submitSorobanTx(deployPrepared);

    if (!deployResult.returnValue) {
      throw new Error("PasskeyAccount deployment did not return contract address");
    }
    const contractId = Address.fromScVal(deployResult.returnValue).toString();

    // 2. Mint initial Testnet USDC directly to the new C... Smart Account via USDC SAC
    const initialUsdc = params.initialUsdc ?? "500.00";
    const initialAtomic = BigInt(usdcToAtomicUnits(initialUsdc));
    const relayerAccount2 = await this.horizon.loadAccount(relayerPub);
    const sac = new Contract(init.usdcSacId);
    const mintRaw = new TransactionBuilder(relayerAccount2, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        sac.call(
          "mint",
          new Address(contractId).toScVal(),
          nativeToScVal(initialAtomic, { type: "i128" }),
        ),
      )
      .setTimeout(60)
      .build();

    const mintPrepared = await this.sorobanRpc.prepareTransaction(mintRaw);
    mintPrepared.sign(init.relayerKeypair);
    const mintResult = await this.submitSorobanTx(mintPrepared);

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
  }): Promise<PasskeyAuthChallengeResult> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    if (!init.splitterContractId || !init.treasuryAddress) {
      throw new Error("Soroban Ink402Splitter is not configured on this server");
    }

    const payTo = await this.resolvePayTo(params.creatorSlug, params.creatorSlugs);
    const amountAtomic = BigInt(usdcToAtomicUnits(params.amountUsdc));
    const tipAtomic = BigInt(usdcToAtomicUnits(params.tipUsdc ?? "0"));
    const { creatorAtomic, feeAtomic } = this.computeLocalSplit(
      amountAtomic,
      tipAtomic,
      init.splitterFeeBps,
    );

    const { commitment } = this.buildSaltedCommitment(params.creatorSlug);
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
          nativeToScVal(commitment, { type: "string" }),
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
    const init = await this.ensureInitialized(params.creatorSlugs);
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(params.authEntryXdr, "base64");
    const rootFn = entry.rootInvocation.function;
    if (rootFn.type !== "sorobanAuthorizedFunctionTypeContractFn") {
      throw new Error("Authorization entry must invoke a Soroban contract function");
    }
    const invokeArgs = rootFn.contractFn;
    const targetContract = Address.fromScAddress(invokeArgs.contractAddress).toString();
    const fnName = invokeArgs.functionName.toString();
    if (
      targetContract !== params.contractId ||
      (fnName !== "add_signer" && fnName !== "remove_signer")
    ) {
      throw new Error("Authorization does not target PasskeyAccount add_signer/remove_signer");
    }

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

    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const rawTx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func: xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs),
          auth: [signedEntry],
        }),
      )
      .setTimeout(60)
      .build();

    const preparedTx = await this.sorobanRpc.prepareTransaction(rawTx);
    preparedTx.sign(init.relayerKeypair);
    const { txHash } = await this.submitSorobanTx(preparedTx);
    const signers = await this.listPasskeySigners(params.contractId, params.creatorSlugs);

    return {
      txHash,
      explorerUrl: getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, txHash),
      signers,
    };
  }

  /**
   * Background $0-gas Stellar anchor for a cryptographically attested @handle -> wallet binding.
   * Posts a lightweight manageData / memo-hash proof from the relayer so the attestation
   * has a permanent, publicly verifiable Stellar ledger timestamp & explorer URL.
   */
  async anchorHandleAttestation(
    handle: string,
    walletAddress: string,
    creatorSlugs: string[],
  ): Promise<{ txHash: string; explorerUrl: string }> {
    const init = await this.ensureInitialized(creatorSlugs);
    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const commitment = createHash("sha256")
      .update(`ink402:handle:@${handle.toLowerCase()}:${walletAddress}`)
      .digest();

    const tx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.manageData({
          name: `ink402:@${handle.toLowerCase()}`.slice(0, 64),
          value: commitment,
        }),
      )
      .addMemo(Memo.hash(commitment))
      .setTimeout(30)
      .build();

    tx.sign(init.relayerKeypair);
    const submitted = await this.horizon.submitTransaction(tx);
    return {
      txHash: submitted.hash,
      explorerUrl: getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, submitted.hash),
    };
  }

  /**
   * Attach a browser WebAuthn secp256r1 assertion to the SorobanAuthorizationEntry,
   * verify it on-chain via PasskeyAccount.__check_auth, and settle Ink402Splitter.pay() gaslessly!
   */
  async settlePasskeyPayment(params: {
    authEntryXdr: string;
    webauthn: {
      credentialId?: string;
      signatureBase64: string;
      authenticatorDataBase64: string;
      clientDataJsonBase64: string;
    };
    smartAccountAddress: string;
    creatorSlug: string;
    expectedAmountUsdc: string;
    signatureExpirationLedger: number;
    creatorSlugs: string[];
  }): Promise<LiveSettlementResult> {
    const startedAt = Date.now();
    const init = await this.ensureInitialized(params.creatorSlugs);
    if (!init.splitterContractId || !init.treasuryAddress) {
      throw new Error("Soroban Ink402Splitter is not configured on this server");
    }

    const expectedPayTo = await this.resolvePayTo(params.creatorSlug, params.creatorSlugs);
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(params.authEntryXdr, "base64");

    // Verify rootInvocation targets Ink402Splitter.pay with exact expected payment parameters
    const rootFn = entry.rootInvocation.function;
    if (rootFn.type !== "sorobanAuthorizedFunctionTypeContractFn") {
      throw new Error("Authorization entry must invoke a Soroban contract function");
    }
    const invokeArgs = rootFn.contractFn;
    const targetContract = Address.fromScAddress(invokeArgs.contractAddress).toString();
    if (targetContract !== init.splitterContractId) {
      throw new Error("Authorization entry does not target Ink402Splitter");
    }
    if (invokeArgs.functionName.toString() !== "pay") {
      throw new Error("Authorization entry must call Ink402Splitter.pay");
    }
    const [buyerSc, creatorSc, tokenSc, amountSc, tipSc] = invokeArgs.args;
    if (invokeArgs.args.length !== 6 || !buyerSc || !creatorSc || !tokenSc || !amountSc || !tipSc) {
      throw new Error("Expected 6 arguments in Ink402Splitter.pay authorization");
    }

    const buyerArg = String(scValToNative(buyerSc));
    const creatorArg = String(scValToNative(creatorSc));
    const tokenArg = String(scValToNative(tokenSc));
    const amountAtomic = BigInt(scValToNative(amountSc));
    const tipAtomic = BigInt(scValToNative(tipSc));

    if (buyerArg !== params.smartAccountAddress) {
      throw new Error("Authorization buyer does not match Passkey Smart Account");
    }
    if (creatorArg !== expectedPayTo) {
      throw new Error("Authorization creator does not match item payTo");
    }
    if (tokenArg !== init.usdcSacId) {
      throw new Error("Authorization token does not match Testnet USDC SAC");
    }
    if (amountAtomic !== BigInt(usdcToAtomicUnits(params.expectedAmountUsdc))) {
      throw new Error("Authorization amount does not match required 402 price");
    }
    if (tipAtomic < 0n) {
      throw new Error("Tip amount cannot be negative");
    }

    // Build AccountSignature::WebAuthn Soroban ScVal (v2 with credential_id, or v1 fallback)
    const webAuthnSigScVal = buildWebAuthnSignatureScVal(params.webauthn);

    const signedEntry = await authorizeEntry(
      entry,
      async () => ({ signatureScVal: webAuthnSigScVal }),
      params.signatureExpirationLedger,
      Networks.TESTNET,
    );

    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const invokeOp = Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs),
      auth: [signedEntry],
    });

    const rawTx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(invokeOp)
      .setTimeout(90)
      .build();

    // prepareTransaction simulates the full PasskeyAccount.__check_auth + secp256r1_verify!
    const preparedTx = await this.sorobanRpc.prepareTransaction(rawTx);
    // The simulation passed, so the passkey signature is real and its nonce is unused.
    if (await this.store.getEntitlement(params.creatorSlug, params.smartAccountAddress)) {
      throw new AlreadyBoughtError(params.smartAccountAddress);
    }
    preparedTx.sign(init.relayerKeypair);

    const submitted = await this.submitSorobanTx(preparedTx);
    const { creatorAtomic, feeAtomic } = this.computeLocalSplit(
      amountAtomic,
      tipAtomic,
      init.splitterFeeBps,
    );

    return {
      txHash: submitted.txHash,
      ledger: submitted.ledger,
      settlementMs: Date.now() - startedAt,
      payer: params.smartAccountAddress,
      payTo: expectedPayTo,
      amountUsdc: params.expectedAmountUsdc,
      split: {
        splitterContractId: init.splitterContractId,
        splitterExplorerUrl: getStellarExplorerContractUrl(
          STELLAR_NETWORKS.testnet,
          init.splitterContractId,
        ),
        treasuryAddress: init.treasuryAddress,
        feeBps: init.splitterFeeBps,
        creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
        feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
        tipUsdc: atomicUnitsToUsdc(tipAtomic),
      },
    };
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

    const trustRes = await this.horizon.submitTransaction(parsed);

    const amount = params.initialUsdc ?? "500.00";
    const relayerAccount = await this.horizon.loadAccount(relayerKeypair.publicKey());
    const fundTx = new TransactionBuilder(relayerAccount, {
      fee: "100000",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: params.address,
          asset: testUsdc,
          amount,
        }),
      )
      .addMemo(Memo.text("ink402:ledger-faucet"))
      .setTimeout(60)
      .build();
    fundTx.sign(relayerKeypair);
    const fundRes = await this.horizon.submitTransaction(fundTx);

    const balanceUsdc = await this.getUsdcBalance(params.address, params.creatorSlugs);
    return {
      trustlineTxHash: trustRes.hash,
      fundTxHash: fundRes.hash,
      balanceUsdc,
    };
  }

  /**
   * Step 1 of Ledger-governed AI Agent Budget: build a clear-signed Ledger payment funding
   * the budget cap (works natively on Nano S v5.5 without blind signing!).
   */
  async prepareBudgetApprovalTx(params: {
    ledgerAddress: string;
    totalCapUsdc: string;
    perTxCapUsdc: string;
    creatorSlugs: string[];
  }): Promise<{ unsignedTxXdr: string; networkPassphrase: string; vaultContractId: string }> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    if (!init.budgetVaultContractId) {
      throw new Error("Ink402BudgetVault is not deployed. Run deploy-budget-vault.ts.");
    }
    const ledgerAccount = await this.horizon.loadAccount(params.ledgerAddress);
    const memo = `ink402:cap:${params.perTxCapUsdc}`.slice(0, 28);
    const tx = new TransactionBuilder(ledgerAccount, {
      fee: "0",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: init.relayerKeypair.publicKey(),
          asset: init.testUsdc,
          amount: params.totalCapUsdc,
        }),
      )
      .addMemo(Memo.text(memo))
      .setTimeout(120)
      .build();

    return {
      unsignedTxXdr: tx.toXDR(),
      networkPassphrase: Networks.TESTNET,
      vaultContractId: init.budgetVaultContractId,
    };
  }

  /**
   * Step 2 of Ledger-governed AI Agent Budget: settle the Ledger-signed approval tx,
   * create a 0-XLM sponsored agent session account, and lock the USDC cap in Soroban BudgetVault!
   */
  async activateBudgetVault(params: {
    signedApprovalTxXdr: string;
    ledgerAddress: string;
    totalCapUsdc: string;
    perTxCapUsdc: string;
    durationHours: number;
    creatorSlugs: string[];
  }): Promise<{
    vaultContractId: string;
    vaultExplorerUrl: string;
    approvalTxHash: string;
    createTxHash: string;
    createExplorerUrl: string;
    agentAddress: string;
    agentSecretKey: string;
    policy: AgentBudgetStatus;
  }> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    if (!init.budgetVaultContractId) {
      throw new Error("Ink402BudgetVault is not deployed.");
    }

    const parsed = TransactionBuilder.fromXDR(params.signedApprovalTxXdr, Networks.TESTNET);
    if (!(parsed instanceof Transaction) || parsed.source !== params.ledgerAddress) {
      throw new Error("Approval transaction must be signed by the connected Ledger account");
    }
    const op = parsed.operations[0];
    if (
      parsed.operations.length !== 1 ||
      op?.type !== "payment" ||
      op.destination !== init.relayerKeypair.publicKey() ||
      BigInt(usdcToAtomicUnits(op.amount)) !== BigInt(usdcToAtomicUnits(params.totalCapUsdc))
    ) {
      throw new Error("Approval transaction does not match requested budget cap");
    }

    // 1. Submit Ledger-signed funding tx via gasless FeeBump
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      init.relayerKeypair,
      "200000",
      parsed,
      Networks.TESTNET,
    );
    feeBump.sign(init.relayerKeypair);
    const approvalRes = await this.horizon.submitTransaction(feeBump);

    // 2. Provision a 0-XLM sponsored account for the scoped AI Agent Session Key
    const agentKeypair = Keypair.random();
    const agentPub = agentKeypair.publicKey();
    const relayerPub = init.relayerKeypair.publicKey();
    const relayerAcc1 = await this.horizon.loadAccount(relayerPub);
    const agentSetupTx = new TransactionBuilder(relayerAcc1, {
      fee: "100000",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: agentPub }))
      .addOperation(Operation.createAccount({ destination: agentPub, startingBalance: "0" }))
      .addOperation(Operation.endSponsoringFutureReserves({ source: agentPub }))
      .setTimeout(60)
      .build();
    agentSetupTx.sign(init.relayerKeypair, agentKeypair);
    await this.horizon.submitTransaction(agentSetupTx);

    // 3. Call Ink402BudgetVault.create_budget() on Soroban Testnet
    const latestLedger = (await this.sorobanRpc.getLatestLedger()).sequence;
    const ledgersDuration = Math.max(120, Math.round(params.durationHours * 720));
    const expiresAtLedger = latestLedger + ledgersDuration;
    const totalCapAtomic = BigInt(usdcToAtomicUnits(params.totalCapUsdc));
    const perTxCapAtomic = BigInt(usdcToAtomicUnits(params.perTxCapUsdc));

    const relayerAcc2 = await this.horizon.loadAccount(relayerPub);
    const vault = new Contract(init.budgetVaultContractId);
    const createRaw = new TransactionBuilder(relayerAcc2, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        vault.call(
          "create_budget",
          new Address(relayerPub).toScVal(),
          new Address(params.ledgerAddress).toScVal(),
          new Address(agentPub).toScVal(),
          new Address(init.usdcSacId).toScVal(),
          nativeToScVal(totalCapAtomic, { type: "i128" }),
          nativeToScVal(perTxCapAtomic, { type: "i128" }),
          nativeToScVal(expiresAtLedger, { type: "u32" }),
        ),
      )
      .setTimeout(60)
      .build();

    const createPrepared = await this.sorobanRpc.prepareTransaction(createRaw);
    createPrepared.sign(init.relayerKeypair);
    const createRes = await this.submitSorobanTx(createPrepared);

    const policy: AgentBudgetStatus = {
      vaultContractId: init.budgetVaultContractId,
      vaultExplorerUrl: getStellarExplorerContractUrl(
        STELLAR_NETWORKS.testnet,
        init.budgetVaultContractId,
      ),
      owner: params.ledgerAddress,
      agent: agentPub,
      totalCapUsdc: params.totalCapUsdc,
      perTxCapUsdc: params.perTxCapUsdc,
      spentUsdc: "0.00",
      remainingUsdc: params.totalCapUsdc,
      expiresAtLedger,
      currentLedger: latestLedger,
      active: true,
      isExpired: false,
    };

    return {
      vaultContractId: init.budgetVaultContractId,
      vaultExplorerUrl: policy.vaultExplorerUrl,
      approvalTxHash: approvalRes.hash,
      createTxHash: createRes.txHash,
      createExplorerUrl: getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, createRes.txHash),
      agentAddress: agentPub,
      agentSecretKey: agentKeypair.secret(),
      policy,
    };
  }

  async getBudgetPolicy(
    agentAddress: string,
    creatorSlugs: string[],
  ): Promise<AgentBudgetStatus | null> {
    const init = await this.ensureInitialized(creatorSlugs);
    if (!init.budgetVaultContractId) return null;

    const relayerAccount = await this.horizon.loadAccount(init.relayerKeypair.publicKey());
    const vault = new Contract(init.budgetVaultContractId);
    const simTx = new TransactionBuilder(relayerAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(vault.call("get_budget", new Address(agentAddress).toScVal()))
      .setTimeout(30)
      .build();

    const sim = await this.sorobanRpc.simulateTransaction(simTx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) return null;
    const raw = scValToNative(sim.result.retval) as {
      owner: string;
      agent: string;
      total_cap: bigint;
      per_tx_cap: bigint;
      spent: bigint;
      expires_at_ledger: number;
      active: boolean;
    } | null;
    if (!raw) return null;

    const totalCap = BigInt(raw.total_cap);
    const spent = BigInt(raw.spent);
    const remaining = totalCap > spent ? totalCap - spent : 0n;
    const currentLedger = sim.latestLedger;
    const expiresAtLedger = Number(raw.expires_at_ledger);

    return {
      vaultContractId: init.budgetVaultContractId,
      vaultExplorerUrl: getStellarExplorerContractUrl(
        STELLAR_NETWORKS.testnet,
        init.budgetVaultContractId,
      ),
      owner: raw.owner,
      agent: raw.agent,
      totalCapUsdc: atomicUnitsToUsdc(totalCap),
      perTxCapUsdc: atomicUnitsToUsdc(BigInt(raw.per_tx_cap)),
      spentUsdc: atomicUnitsToUsdc(spent),
      remainingUsdc: atomicUnitsToUsdc(remaining),
      expiresAtLedger,
      currentLedger,
      active: Boolean(raw.active),
      isExpired: currentLedger > expiresAtLedger,
    };
  }

  async buildAgentVaultSpendTx(params: {
    agentAddress: string;
    creatorSlug: string;
    amountUsdc: string;
    tipUsdc?: string;
    creatorSlugs: string[];
  }): Promise<{
    innerTxXdr?: string;
    networkPassphrase: string;
    payTo: string;
    assetContractId: string;
    budgetVaultContractId: string;
    treasuryAddress: string;
    feeBps: number;
    creatorAmountUsdc: string;
    feeAmountUsdc: string;
    escalationReason?: string;
  }> {
    const init = await this.ensureInitialized(params.creatorSlugs);
    if (!init.budgetVaultContractId || !init.treasuryAddress) {
      throw new Error("Ink402BudgetVault is not configured");
    }

    const payTo = await this.resolvePayTo(params.creatorSlug, params.creatorSlugs);
    const amountAtomic = BigInt(usdcToAtomicUnits(params.amountUsdc));
    const tipAtomic = BigInt(usdcToAtomicUnits(params.tipUsdc ?? "0"));
    const totalAtomic = amountAtomic + tipAtomic;
    const { creatorAtomic, feeAtomic } = this.computeLocalSplit(
      amountAtomic,
      tipAtomic,
      init.splitterFeeBps,
    );

    const policy = await this.getBudgetPolicy(params.agentAddress, params.creatorSlugs);
    if (!policy?.active) {
      return {
        networkPassphrase: Networks.TESTNET,
        payTo,
        assetContractId: init.usdcSacId,
        budgetVaultContractId: init.budgetVaultContractId,
        treasuryAddress: init.treasuryAddress,
        feeBps: init.splitterFeeBps,
        creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
        feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
        escalationReason: "No active on-chain BudgetVault policy — approve with Ledger",
      };
    }
    if (policy.isExpired) {
      return {
        networkPassphrase: Networks.TESTNET,
        payTo,
        assetContractId: init.usdcSacId,
        budgetVaultContractId: init.budgetVaultContractId,
        treasuryAddress: init.treasuryAddress,
        feeBps: init.splitterFeeBps,
        creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
        feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
        escalationReason: "Agent budget expired on-chain — renew or approve with Ledger",
      };
    }
    if (totalAtomic > BigInt(usdcToAtomicUnits(policy.perTxCapUsdc))) {
      return {
        networkPassphrase: Networks.TESTNET,
        payTo,
        assetContractId: init.usdcSacId,
        budgetVaultContractId: init.budgetVaultContractId,
        treasuryAddress: init.treasuryAddress,
        feeBps: init.splitterFeeBps,
        creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
        feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
        escalationReason: `Price (${atomicUnitsToUsdc(totalAtomic)} USDC) exceeds Agent per-tx cap (${policy.perTxCapUsdc} USDC) — Ledger hardware approval required`,
      };
    }
    if (totalAtomic > BigInt(usdcToAtomicUnits(policy.remainingUsdc))) {
      return {
        networkPassphrase: Networks.TESTNET,
        payTo,
        assetContractId: init.usdcSacId,
        budgetVaultContractId: init.budgetVaultContractId,
        treasuryAddress: init.treasuryAddress,
        feeBps: init.splitterFeeBps,
        creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
        feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
        escalationReason: `Price exceeds remaining Agent budget (${policy.remainingUsdc} USDC) — Ledger hardware approval required`,
      };
    }

    const { commitment } = this.buildSaltedCommitment(params.creatorSlug);
    const agentAccount = await this.horizon.loadAccount(params.agentAddress);
    const vault = new Contract(init.budgetVaultContractId);
    const rawTx = new TransactionBuilder(agentAccount, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        vault.call(
          "spend",
          new Address(params.agentAddress).toScVal(),
          new Address(payTo).toScVal(),
          nativeToScVal(amountAtomic, { type: "i128" }),
          nativeToScVal(tipAtomic, { type: "i128" }),
          nativeToScVal(commitment, { type: "string" }),
        ),
      )
      .setTimeout(90)
      .build();

    const preparedTx = await this.sorobanRpc.prepareTransaction(rawTx);
    return {
      innerTxXdr: preparedTx.toXDR(),
      networkPassphrase: Networks.TESTNET,
      payTo,
      assetContractId: init.usdcSacId,
      budgetVaultContractId: init.budgetVaultContractId,
      treasuryAddress: init.treasuryAddress,
      feeBps: init.splitterFeeBps,
      creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
      feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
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
      throw new Error("This payment was already used or has expired");
    }
    throw new AlreadyBoughtError(tx.source);
  }

  private async submitFeeBumpViaSorobanRpc(
    feeBumpTx: ReturnType<typeof TransactionBuilder.buildFeeBumpTransaction>,
  ): Promise<{ txHash: string; ledger: number }> {
    const res = await this.submitSorobanTx(feeBumpTx);
    return { txHash: res.txHash, ledger: res.ledger };
  }

  async settleGaslessPaymentXdr(params: {
    signedInnerTxXdr: string;
    creatorSlug: string;
    expectedAmountUsdc: string;
    creatorSlugs: string[];
  }): Promise<LiveSettlementResult> {
    const startedAt = Date.now();
    const init = await this.ensureInitialized(params.creatorSlugs);
    const { relayerKeypair, testUsdc, usdcSacId, splitterContractId, treasuryAddress } = init;
    const expectedPayTo = await this.resolvePayTo(params.creatorSlug, params.creatorSlugs);

    const parsed = TransactionBuilder.fromXDR(params.signedInnerTxXdr, Networks.TESTNET);
    if (!(parsed instanceof Transaction)) {
      throw new Error("Expected a standard inner Stellar Transaction XDR");
    }

    if (parsed.operations.length < 1 || parsed.operations.length > 2) {
      throw new Error("Payment transaction must contain 1 or 2 operations");
    }

    const buyerKeypair = Keypair.fromPublicKey(parsed.source);
    const txHashBytes = parsed.hash();
    const hasValidBuyerSig = parsed.signatures.some((sig) =>
      buyerKeypair.verify(txHashBytes, sig.signature),
    );
    if (!hasValidBuyerSig) {
      throw new Error("Invalid or missing buyer Ed25519 signature on inner transaction");
    }

    const op = parsed.operations[0];

    // Path A: Soroban Ink402Splitter.pay() or Ink402BudgetVault.spend()
    if (op?.type === "invokeHostFunction" && parsed.operations.length === 1) {
      if (op.func.type !== "hostFunctionTypeInvokeContract") {
        throw new Error("Expected Soroban invokeContract host function");
      }

      const invokeArgs = op.func.invokeContract;
      const targetContract = Address.fromScAddress(invokeArgs.contractAddress).toString();
      const fnName = invokeArgs.functionName.toString();

      // Path A1: Agent BudgetVault.spend(agent, creator, amount, tip, item_slug)
      if (
        init.budgetVaultContractId &&
        targetContract === init.budgetVaultContractId &&
        fnName === "spend"
      ) {
        if (!treasuryAddress) throw new Error("Treasury not configured");
        const [agentSc, creatorSc, amountSc, tipSc] = invokeArgs.args;
        if (invokeArgs.args.length !== 5 || !agentSc || !creatorSc || !amountSc || !tipSc) {
          throw new Error("Expected 5 arguments for Ink402BudgetVault.spend");
        }
        const agentArg = String(scValToNative(agentSc));
        const creatorArg = String(scValToNative(creatorSc));
        const amountAtomic = BigInt(scValToNative(amountSc));
        const tipAtomic = BigInt(scValToNative(tipSc));

        if (agentArg !== parsed.source) {
          throw new Error("Vault spend agent does not match transaction source");
        }
        if (creatorArg !== expectedPayTo) {
          throw new Error("Vault spend creator does not match item payTo");
        }
        if (amountAtomic !== BigInt(usdcToAtomicUnits(params.expectedAmountUsdc))) {
          throw new Error("Vault spend amount does not match required 402 price");
        }
        if (tipAtomic < 0n) {
          throw new Error("Tip amount cannot be negative");
        }

        await this.stopIfAlreadyBought(params.creatorSlug, parsed);
        const outerFee = (BigInt(parsed.fee) + 200_000n).toString();
        const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
          relayerKeypair,
          outerFee,
          parsed,
          Networks.TESTNET,
        );
        feeBumpTx.sign(relayerKeypair);

        const submitted = await this.submitFeeBumpViaSorobanRpc(feeBumpTx);
        const { creatorAtomic, feeAtomic } = this.computeLocalSplit(
          amountAtomic,
          tipAtomic,
          init.splitterFeeBps,
        );

        return {
          txHash: submitted.txHash,
          ledger: submitted.ledger,
          settlementMs: Date.now() - startedAt,
          payer: parsed.source,
          payTo: expectedPayTo,
          amountUsdc: params.expectedAmountUsdc,
          split: {
            splitterContractId: init.budgetVaultContractId,
            splitterExplorerUrl: getStellarExplorerContractUrl(
              STELLAR_NETWORKS.testnet,
              init.budgetVaultContractId,
            ),
            treasuryAddress,
            feeBps: init.splitterFeeBps,
            creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
            feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
            tipUsdc: atomicUnitsToUsdc(tipAtomic),
          },
        };
      }

      // Path A2: Ink402Splitter.pay(buyer, creator, token, amount, tip, item_slug)
      if (!splitterContractId || !treasuryAddress) {
        throw new Error("Soroban Ink402Splitter is not configured on this server");
      }
      if (targetContract !== splitterContractId) {
        throw new Error("Contract invocation does not target Ink402Splitter");
      }
      if (fnName !== "pay") {
        throw new Error(`Unexpected splitter function "${fnName}" (expected "pay")`);
      }

      const [buyerSc, creatorSc, tokenSc, amountSc, tipSc] = invokeArgs.args;
      if (
        invokeArgs.args.length !== 6 ||
        !buyerSc ||
        !creatorSc ||
        !tokenSc ||
        !amountSc ||
        !tipSc
      ) {
        throw new Error("Expected 6 arguments for Ink402Splitter.pay");
      }

      const buyerArg = String(scValToNative(buyerSc));
      const creatorArg = String(scValToNative(creatorSc));
      const tokenArg = String(scValToNative(tokenSc));
      const amountAtomic = BigInt(scValToNative(amountSc));
      const tipAtomic = BigInt(scValToNative(tipSc));

      if (buyerArg !== parsed.source) {
        throw new Error("Splitter buyer argument does not match transaction source");
      }
      if (creatorArg !== expectedPayTo) {
        throw new Error("Splitter creator argument does not match item payTo address");
      }
      if (tokenArg !== usdcSacId) {
        throw new Error("Splitter token argument does not match Testnet USDC SAC");
      }

      const expectedAtomic = BigInt(usdcToAtomicUnits(params.expectedAmountUsdc));
      if (amountAtomic !== expectedAtomic) {
        throw new Error("Splitter amount does not match required 402 price");
      }
      if (tipAtomic < 0n) {
        throw new Error("Tip amount cannot be negative");
      }

      await this.stopIfAlreadyBought(params.creatorSlug, parsed);
      const outerFee = (BigInt(parsed.fee) + 200_000n).toString();
      const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
        relayerKeypair,
        outerFee,
        parsed,
        Networks.TESTNET,
      );
      feeBumpTx.sign(relayerKeypair);

      const submitted = await this.submitFeeBumpViaSorobanRpc(feeBumpTx);
      const { creatorAtomic, feeAtomic } = this.computeLocalSplit(
        amountAtomic,
        tipAtomic,
        init.splitterFeeBps,
      );

      return {
        txHash: submitted.txHash,
        ledger: submitted.ledger,
        settlementMs: Date.now() - startedAt,
        payer: parsed.source,
        payTo: expectedPayTo,
        amountUsdc: params.expectedAmountUsdc,
        split: {
          splitterContractId,
          splitterExplorerUrl: getStellarExplorerContractUrl(
            STELLAR_NETWORKS.testnet,
            splitterContractId,
          ),
          treasuryAddress,
          feeBps: init.splitterFeeBps,
          creatorAmountUsdc: atomicUnitsToUsdc(creatorAtomic),
          feeAmountUsdc: atomicUnitsToUsdc(feeAtomic),
          tipUsdc: atomicUnitsToUsdc(tipAtomic),
        },
      };
    }

    // Path B: Classic clear-signed 1-op or 2-op atomic split payment (Ledger Nano S v5.5!)
    if (op?.type !== "payment") {
      throw new Error("Transaction operation must be a Soroban call or payment");
    }
    if (op.destination !== expectedPayTo) {
      throw new Error("Payment destination does not match creator payTo address");
    }
    if (
      op.asset.getCode() !== testUsdc.getCode() ||
      op.asset.getIssuer() !== testUsdc.getIssuer()
    ) {
      throw new Error("Payment asset does not match Testnet USDC");
    }

    const expectedBaseAtomic = BigInt(usdcToAtomicUnits(params.expectedAmountUsdc));
    const creatorPaidAtomic = BigInt(usdcToAtomicUnits(op.amount));
    let feePaidAtomic = 0n;

    if (parsed.operations.length === 2) {
      const feeOp = parsed.operations[1];
      if (
        feeOp?.type !== "payment" ||
        !treasuryAddress ||
        feeOp.destination !== treasuryAddress ||
        feeOp.asset.getCode() !== testUsdc.getCode() ||
        feeOp.asset.getIssuer() !== testUsdc.getIssuer()
      ) {
        throw new Error("Second operation must be the Testnet USDC treasury fee payment");
      }
      feePaidAtomic = BigInt(usdcToAtomicUnits(feeOp.amount));
    }

    const totalPaidAtomic = creatorPaidAtomic + feePaidAtomic;
    if (totalPaidAtomic < expectedBaseAtomic) {
      throw new Error("Payment amount is less than required 402 price");
    }
    const tipPaidAtomic = totalPaidAtomic - expectedBaseAtomic;

    await this.stopIfAlreadyBought(params.creatorSlug, parsed);
    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      relayerKeypair,
      "200000",
      parsed,
      Networks.TESTNET,
    );
    feeBumpTx.sign(relayerKeypair);

    const submitted = await this.horizon.submitTransaction(feeBumpTx);

    return {
      txHash: submitted.hash,
      ledger: submitted.ledger,
      settlementMs: Date.now() - startedAt,
      payer: parsed.source,
      payTo: expectedPayTo,
      amountUsdc: params.expectedAmountUsdc,
      split:
        splitterContractId && treasuryAddress && feePaidAtomic > 0n
          ? {
              splitterContractId,
              splitterExplorerUrl: getStellarExplorerContractUrl(
                STELLAR_NETWORKS.testnet,
                splitterContractId,
              ),
              treasuryAddress,
              feeBps: init.splitterFeeBps,
              creatorAmountUsdc: atomicUnitsToUsdc(creatorPaidAtomic),
              feeAmountUsdc: atomicUnitsToUsdc(feePaidAtomic),
              tipUsdc: atomicUnitsToUsdc(tipPaidAtomic),
            }
          : undefined,
    };
  }
}
