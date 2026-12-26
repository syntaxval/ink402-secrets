import { z } from "zod";
import { SECRET_LIMITS, STELLAR_TOKEN_DECIMALS } from "./constants.js";

export const ContentKindSchema = z.literal("secret");
export type ContentKind = z.infer<typeof ContentKindSchema>;

export const AccessModeSchema = z.enum(["unlock_once", "pay_per_call"]);
export type AccessMode = z.infer<typeof AccessModeSchema>;

export const PricingRuleSchema = z.object({
  type: z.literal("fixed"),
  priceUsdc: z
    .string()
    .regex(/^\d{1,9}(\.\d{1,7})?$/, "Invalid USDC amount")
    .refine(
      (price) =>
        Number(price) >= SECRET_LIMITS.minPriceUsdc && Number(price) <= SECRET_LIMITS.maxPriceUsdc,
      `The price must be between $${SECRET_LIMITS.minPriceUsdc} and $${SECRET_LIMITS.maxPriceUsdc}`,
    ),
});
export type PricingRule = z.infer<typeof PricingRuleSchema>;

export const CatalogItemPreviewSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  title: z.string().min(1),
  creatorName: z.string().min(1),
  creatorAddress: z.string().min(1),
  creatorHandle: z.string().optional(),
  creatorAttestationStatus: z.enum(["unverified", "attested", "anchored"]).optional(),
  creatorAnchorExplorerUrl: z.string().url().optional(),
  kind: ContentKindSchema,
  accessMode: AccessModeSchema,
  pricing: PricingRuleSchema,
  currentPriceUsdc: z.string(),
  summary: z.string(),
  previewPayload: z.record(z.string(), z.unknown()),
  autographTier: z.enum(["metadata", "perceptual"]),
  unlocked: z.boolean().default(false),
});
export type CatalogItemPreview = z.infer<typeof CatalogItemPreviewSchema>;

export const PaymentRequirementSchema = z.object({
  scheme: z.literal("exact"),
  network: z.enum(["stellar:testnet", "stellar:pubnet"]),
  asset: z.string().min(1),
  amount: z.string().regex(/^\d+$/, "Atomic token units must be an integer string"),
  amountUsdc: z.string(),
  payTo: z.string().min(1),
  maxTimeoutSeconds: z.number().int().positive(),
  extra: z.object({
    areFeesSponsored: z.boolean(),
    itemId: z.string(),
    accessMode: AccessModeSchema,
    mode: z.enum(["testnet_live", "testnet_simulated"]).optional(),
    unsignedTransactionXdr: z.string().optional(),
    networkPassphrase: z.string().optional(),
    splitterContractId: z.string().optional(),
    treasuryAddress: z.string().optional(),
    feeBps: z.number().int().nonnegative().optional(),
    creatorAmountUsdc: z.string().optional(),
    feeAmountUsdc: z.string().optional(),
    tipUsdc: z.string().optional(),
    authScheme: z.enum(["feebump_tx", "soroban_passkey_auth"]).optional(),
    authEntryXdr: z.string().optional(),
    authEntryHashHex: z.string().optional(),
    signatureExpirationLedger: z.number().int().positive().optional(),
    rpId: z.string().optional(),
  }),
});
export type PaymentRequirement = z.infer<typeof PaymentRequirementSchema>;

export const PaymentRequiredChallengeSchema = z.object({
  x402Version: z.literal(2),
  resource: z.object({
    url: z.string(),
    description: z.string(),
    mimeType: z.string(),
  }),
  accepts: z.array(PaymentRequirementSchema).min(1),
});
export type PaymentRequiredChallenge = z.infer<typeof PaymentRequiredChallengeSchema>;

export const PaymentSignaturePayloadSchema = z.object({
  x402Version: z.literal(2),
  scheme: z.literal("exact"),
  network: z.enum(["stellar:testnet", "stellar:pubnet"]),
  payer: z.string().min(1),
  nonce: z.string().min(1),
  expirationLedger: z.number().int().positive(),
  signature: z.string().optional(),
  authEntryHash: z.string().optional(),
  signedTransactionXdr: z.string().optional(),
  authEntryXdr: z.string().optional(),
  webauthn: z
    .object({
      credentialId: z.string().min(1).optional(),
      signatureBase64: z.string().min(1),
      authenticatorDataBase64: z.string().min(1),
      clientDataJsonBase64: z.string().min(1),
    })
    .optional(),
  mode: z.enum(["testnet_live", "testnet_simulated"]),
});
export type PaymentSignaturePayload = z.infer<typeof PaymentSignaturePayloadSchema>;

export const PaymentReceiptSchema = z.object({
  success: z.boolean(),
  network: z.enum(["stellar:testnet", "stellar:pubnet"]),
  txHash: z.string().min(1),
  explorerUrl: z.string().url(),
  payer: z.string().min(1),
  payTo: z.string().min(1),
  amountUsdc: z.string(),
  settledAtIso: z.string().datetime(),
  settlementMs: z.number().int().nonnegative(),
  mode: z.enum(["testnet_live", "testnet_simulated"]),
  split: z
    .object({
      splitterContractId: z.string().min(1),
      splitterExplorerUrl: z.string().url(),
      treasuryAddress: z.string().min(1),
      feeBps: z.number().int().nonnegative(),
      creatorAmountUsdc: z.string(),
      feeAmountUsdc: z.string(),
      tipUsdc: z.string(),
    })
    .optional(),
  autograph: z.object({
    autographId: z.string().min(1),
    originalSha256: z.string().min(1),
    autographedSha256: z.string().min(1),
    tier: z.enum(["metadata", "perceptual"]),
  }),
});
export type PaymentReceipt = z.infer<typeof PaymentReceiptSchema>;

export const DemoAccountResponseSchema = z.object({
  address: z.string().min(1),
  secretKey: z.string().min(1),
  balanceUsdc: z.string(),
  network: z.literal("stellar:testnet"),
  fundedBy: z.enum(["friendbot_plus_treasury", "demo_sandbox"]),
  creationTxHash: z.string().optional(),
  creationExplorerUrl: z.string().url().optional(),
});
export type DemoAccountResponse = z.infer<typeof DemoAccountResponseSchema>;

/**
 * Convert a decimal USDC string (e.g. "0.50") to 7-decimal Stellar atomic units ("5000000").
 */
export function usdcToAtomicUnits(amountUsdc: string): string {
  const [whole = "0", frac = ""] = amountUsdc.trim().split(".");
  const paddedFrac = frac.padEnd(STELLAR_TOKEN_DECIMALS, "0").slice(0, STELLAR_TOKEN_DECIMALS);
  const raw = BigInt(whole) * 10n ** BigInt(STELLAR_TOKEN_DECIMALS) + BigInt(paddedFrac);
  return raw.toString();
}

/**
 * Convert 7-decimal Stellar atomic units back to a trimmed USDC string (minimum 2 decimal places).
 */
export function atomicUnitsToUsdc(units: bigint | string): string {
  const value = typeof units === "string" ? BigInt(units) : units;
  const scale = 10n ** BigInt(STELLAR_TOKEN_DECIMALS);
  const whole = value / scale;
  const frac = (value % scale).toString().padStart(STELLAR_TOKEN_DECIMALS, "0");
  const trimmed = frac.replace(/0+$/, "");
  const displayFrac = trimmed.length < 2 ? frac.slice(0, 2) : trimmed;
  return `${whole.toString()}.${displayFrac}`;
}

/**
 * Normalize an item's fixed USDC price for display and settlement.
 */
export function calculateCurrentPriceUsdc(rule: PricingRule): string {
  return atomicUnitsToUsdc(usdcToAtomicUnits(rule.priceUsdc));
}
