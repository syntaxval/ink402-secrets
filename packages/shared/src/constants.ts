export const STELLAR_NETWORKS = {
  testnet: "stellar:testnet",
  pubnet: "stellar:pubnet",
} as const;

export type StellarNetworkId = (typeof STELLAR_NETWORKS)[keyof typeof STELLAR_NETWORKS];

export const USDC_CONTRACT_ADDRESSES: Record<StellarNetworkId, string> = {
  "stellar:testnet": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  "stellar:pubnet": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
};

export const STELLAR_TOKEN_DECIMALS = 7;

/** Checked by the server, and used by the website as input limits. */
export const SECRET_LIMITS = {
  titleChars: 80,
  teaserChars: 200,
  secretChars: 2_000,
  minPriceUsdc: 0.01,
  maxPriceUsdc: 10_000,
} as const;

/** The app hands out one of these for each secret. `apps/web/src/notes/designs.ts` draws them. */
export const NOTE_DESIGNS = [
  "school",
  "graph",
  "song",
  "cotton",
  "airmail",
  "washi",
  "map",
  "bank",
  "night",
  "fern",
  "marble",
  "gold",
] as const;
export type NoteDesignId = (typeof NOTE_DESIGNS)[number];

/** What fits on a note and next to it. */
export const NOTE_LIMITS = { titleChars: 60, secretChars: 650, lines: 14 } as const;

/** What an author pays to put one secret on the wall. It keeps spam out. */
export const POSTING_FEE_USDC = "0.02";

export const X402_HEADERS = {
  paymentRequired: "PAYMENT-REQUIRED",
  paymentSignature: "PAYMENT-SIGNATURE",
  paymentResponse: "PAYMENT-RESPONSE",
  entitlementToken: "X-Entitlement-Token",
  payerAddress: "X-Payer-Address",
  tipUsdc: "X-Tip-Usdc",
  signerKind: "X-Signer-Kind",
} as const;

export function getStellarExplorerTxUrl(network: StellarNetworkId, txHash: string): string {
  const segment = network === "stellar:pubnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${segment}/tx/${txHash}`;
}

export function getStellarExplorerContractUrl(
  network: StellarNetworkId,
  contractId: string,
): string {
  const segment = network === "stellar:pubnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${segment}/contract/${contractId}`;
}
