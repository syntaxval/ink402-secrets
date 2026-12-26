import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  calculateCurrentPriceUsdc,
  getStellarExplorerTxUrl,
  type PaymentReceipt,
  type PaymentRequiredChallenge,
  PaymentSignaturePayloadSchema,
  STELLAR_NETWORKS,
  USDC_CONTRACT_ADDRESSES,
  usdcToAtomicUnits,
} from "@ink402/shared";
import { verifyEd25519AuthEntrySignature } from "@ink402/signers";
import type { SeededCatalogItem } from "./catalog.js";

// Without a configured secret, tokens last until the server restarts. Buyers can still
// get back in by signing with their wallet. Never fall back to a value from the source code.
const ENTITLEMENT_SECRET = process.env.ENTITLEMENT_SECRET || randomBytes(32).toString("hex");

export interface AutographRecord {
  autographId: string;
  itemSlug: string;
  creatorAddress: string;
  buyerAddress: string;
  txHash: string;
  originalSha256: string;
  autographedSha256: string;
  tier: "metadata" | "perceptual";
  settledAtIso: string;
}

export interface EntitlementRecord {
  itemSlug: string;
  buyerAddress: string;
  txHash: string;
  nonce: string;
  amountUsdc: string;
  autographId: string;
  grantedAtIso: string;
}

export interface DemoWalletState {
  address: string;
  balanceAtomic: bigint;
  createdAtIso: string;
}

/**
 * Build the canonical message bytes signed by the buyer's AppSigner.
 * Keeps client & server verification deterministic across browsers, CLI, and MCP agents.
 */
export function buildAuthChallengeMessage(params: {
  network: string;
  asset: string;
  payTo: string;
  amount: string;
  itemSlug: string;
  payer: string;
  nonce: string;
  expirationLedger: number;
}): Uint8Array {
  const canonical = [
    "ink402:x402:v2",
    params.network,
    params.asset,
    params.payTo,
    params.amount,
    params.itemSlug,
    params.payer,
    params.nonce,
    String(params.expirationLedger),
  ].join("|");
  return new TextEncoder().encode(canonical);
}

export function buildPaymentRequiredChallenge(
  item: SeededCatalogItem,
  requestUrl: string,
): PaymentRequiredChallenge {
  const network = STELLAR_NETWORKS.testnet;
  const amountUsdc = calculateCurrentPriceUsdc(item.pricing);
  return {
    x402Version: 2,
    resource: {
      url: requestUrl,
      description: item.title,
      mimeType: item.mimeType,
    },
    accepts: [
      {
        scheme: "exact",
        network,
        asset: USDC_CONTRACT_ADDRESSES[network],
        amount: usdcToAtomicUnits(amountUsdc),
        amountUsdc,
        payTo: item.creatorAddress,
        maxTimeoutSeconds: 60,
        extra: {
          areFeesSponsored: true,
          itemId: item.id,
          accessMode: item.accessMode,
        },
      },
    ],
  };
}

export function encodeHeaderJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

export function decodeHeaderJson(headerValue: string): unknown {
  const decoded = Buffer.from(headerValue, "base64").toString("utf8");
  return JSON.parse(decoded);
}

export function createEntitlementToken(itemSlug: string, buyerAddress: string): string {
  const payload = Buffer.from(JSON.stringify({ itemSlug, buyerAddress }), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", ENTITLEMENT_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyEntitlementToken(
  token: string,
): { itemSlug: string; buyerAddress: string } | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expected = createHmac("sha256", ENTITLEMENT_SECRET).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      itemSlug?: unknown;
      buyerAddress?: unknown;
    };
    if (typeof parsed.itemSlug === "string" && typeof parsed.buyerAddress === "string") {
      return { itemSlug: parsed.itemSlug, buyerAddress: parsed.buyerAddress };
    }
    return null;
  } catch {
    return null;
  }
}

/** A buyer pays to reveal a secret. An author pays to post one. */
export type PaymentPurpose = "reveal" | "post";

/**
 * Ties a payment to one purpose, one secret and one payer. The buyer signs this value as part of the payment,
 * so a payment for one secret can never open another. Without the server's key, nobody can tell
 * from the public ledger which secret a payment was for.
 */
export function paymentReference(
  itemSlug: string,
  buyerAddress: string,
  purpose: PaymentPurpose = "reveal",
) {
  const digest = createHmac("sha256", ENTITLEMENT_SECRET)
    .update(`${purpose === "post" ? "post" : "payment"}|${itemSlug}|${buyerAddress}`)
    .digest("hex");
  // A splitter argument, and a classic memo, which can hold at most 28 bytes.
  return { contractRef: `c:${digest.slice(0, 32)}`, memo: `ink402:${digest.slice(0, 21)}` };
}

export function stampContentWithAutograph(
  item: SeededCatalogItem,
  buyerAddress: string,
  txHash: string,
  fixedAutographId?: string,
): { stampedContent: string; autographId: string; autographedSha256: string } {
  // 64-bit (16 hex char) ID, sized to fit the image watermark
  const autographId = fixedAutographId ?? randomBytes(8).toString("hex");

  const stampedContent = `${item.fullContent}\n\n---\n<!-- ink402-autograph: ${autographId} | buyer: ${buyerAddress} | tx: ${txHash} -->\n`;
  const autographedSha256 = createHash("sha256").update(stampedContent).digest("hex");
  return { stampedContent, autographId, autographedSha256 };
}

export async function verifyPaymentHeaderAndSettle(params: {
  rawPaymentHeader: string;
  item: SeededCatalogItem;
  usedNonces: Set<string>;
  demoWallets: Map<string, DemoWalletState>;
  isAlreadyBought: (payer: string) => Promise<boolean>;
}): Promise<
  | { ok: true; receipt: PaymentReceipt; stampedContent: string; autograph: AutographRecord }
  | { ok: true; alreadyBoughtBy: string }
  | { ok: false; status: 400 | 402 | 409; error: string }
> {
  const startedAt = Date.now();
  let parsedJson: unknown;
  try {
    parsedJson = decodeHeaderJson(params.rawPaymentHeader);
  } catch {
    return { ok: false, status: 400, error: "Malformed base64 PAYMENT-SIGNATURE header" };
  }

  const parsed = PaymentSignaturePayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: `Invalid PAYMENT-SIGNATURE payload: ${parsed.error.issues[0]?.message ?? "schema error"}`,
    };
  }

  const sigPayload = parsed.data;
  if (params.usedNonces.has(sigPayload.nonce)) {
    return {
      ok: false,
      status: 409,
      error: "Payment nonce has already been settled (replay blocked)",
    };
  }
  if (!sigPayload.signature || !sigPayload.authEntryHash) {
    return {
      ok: false,
      status: 400,
      error: "Missing signature or authEntryHash for simulated mode",
    };
  }

  const network = STELLAR_NETWORKS.testnet;
  const amountUsdc = calculateCurrentPriceUsdc(params.item.pricing);
  const amountAtomic = usdcToAtomicUnits(amountUsdc);
  const asset = USDC_CONTRACT_ADDRESSES[network];

  const messageBytes = buildAuthChallengeMessage({
    network,
    asset,
    payTo: params.item.creatorAddress,
    amount: amountAtomic,
    itemSlug: params.item.slug,
    payer: sigPayload.payer,
    nonce: sigPayload.nonce,
    expirationLedger: sigPayload.expirationLedger,
  });

  const isSimulatedPasskey =
    sigPayload.payer.startsWith("C") && sigPayload.mode === "testnet_simulated";
  if (!isSimulatedPasskey) {
    const validSig = await verifyEd25519AuthEntrySignature(
      sigPayload.payer,
      messageBytes,
      sigPayload.signature,
    );
    if (!validSig) {
      return { ok: false, status: 402, error: "Invalid Ed25519 signature for payment challenge" };
    }
  }

  params.usedNonces.add(sigPayload.nonce);
  if (await params.isAlreadyBought(sigPayload.payer)) {
    return { ok: true, alreadyBoughtBy: sigPayload.payer };
  }

  // If paying from a provisioned Demo Sandbox wallet, enforce & deduct balance
  const demoWallet = params.demoWallets.get(sigPayload.payer);
  const costAtomic = BigInt(amountAtomic);
  if (demoWallet) {
    if (demoWallet.balanceAtomic < costAtomic) {
      return { ok: false, status: 402, error: "Insufficient Testnet demo USDC balance" };
    }
    demoWallet.balanceAtomic -= costAtomic;
  }

  const txHash = createHash("sha256")
    .update(`${sigPayload.authEntryHash}:${sigPayload.nonce}:${Date.now()}`)
    .digest("hex");

  const { stampedContent, autographId, autographedSha256 } = stampContentWithAutograph(
    params.item,
    sigPayload.payer,
    txHash,
  );

  const settledAtIso = new Date().toISOString();
  const autograph: AutographRecord = {
    autographId,
    itemSlug: params.item.slug,
    creatorAddress: params.item.creatorAddress,
    buyerAddress: sigPayload.payer,
    txHash,
    originalSha256: params.item.originalSha256,
    autographedSha256,
    tier: params.item.autographTier,
    settledAtIso,
  };

  const receipt: PaymentReceipt = {
    success: true,
    network,
    txHash,
    explorerUrl: getStellarExplorerTxUrl(network, txHash),
    payer: sigPayload.payer,
    payTo: params.item.creatorAddress,
    amountUsdc,
    settledAtIso,
    settlementMs: Math.max(1, Date.now() - startedAt),
    mode: sigPayload.mode,
    autograph: {
      autographId,
      originalSha256: params.item.originalSha256,
      autographedSha256,
      tier: params.item.autographTier,
    },
  };

  return { ok: true, receipt, stampedContent, autograph };
}
