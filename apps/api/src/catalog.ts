import { createHash } from "node:crypto";
import type { AccessMode, ContentKind, PricingRule } from "@ink402/shared";

export interface SeededCatalogItem {
  id: string;
  slug: string;
  title: string;
  creatorName: string;
  creatorAddress: string;
  kind: ContentKind;
  accessMode: AccessMode;
  pricing: PricingRule;
  summary: string;
  mimeType: string;
  autographTier: "metadata" | "perceptual";
  previewPayload: Record<string, unknown>;
  fullContent: string;
  originalSha256: string;
  archived?: boolean;
  /** False while the posting fee is unpaid. Missing means published. */
  published?: boolean;
}

function demoSecret(input: {
  slug: string;
  title: string;
  teaser: string;
  secret: string;
  priceUsdc: string;
  creatorAddress: string;
}): SeededCatalogItem {
  return {
    id: `item-${input.slug}`,
    slug: input.slug,
    title: input.title,
    creatorName: "Anonymous",
    creatorAddress: input.creatorAddress,
    kind: "secret",
    accessMode: "unlock_once",
    pricing: { type: "fixed", priceUsdc: input.priceUsdc },
    summary: input.teaser,
    mimeType: "text/plain",
    autographTier: "metadata",
    previewPayload: {},
    fullContent: input.secret,
    originalSha256: createHash("sha256").update(input.secret).digest("hex"),
  };
}

// Invented secrets. The addresses are valid Stellar Testnet accounts used as payout destinations.
export const DEMO_CATALOG: SeededCatalogItem[] = [
  demoSecret({
    slug: "banana-bread",
    title: "Every single morning",
    teaser: "Something I do before anyone else in the house wakes up.",
    secret:
      "I eat banana bread in the dark kitchen at 5 am and tell my family we ran out yesterday.",
    priceUsdc: "0.10",
    creatorAddress: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
  }),
  demoSecret({
    slug: "the-applause",
    title: "What I do in empty rooms",
    teaser: "I have been practicing this for eleven years and nobody knows.",
    secret: "I give acceptance speeches in the shower. I always thank my third-grade teacher.",
    priceUsdc: "0.05",
    creatorAddress: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
  }),
  demoSecret({
    slug: "the-voicemail",
    title: "One voicemail I never deleted",
    teaser: "It is fourteen seconds long.",
    secret:
      "It is my dad asking if I need anything from the shop. I still play it when I buy groceries.",
    priceUsdc: "0.25",
    creatorAddress: "GDQOE23CFSUMSVQK4Y5JHPPYK73VYCNHZHA7ENKCV37P6SUEO6XQBKPP",
  }),
];
