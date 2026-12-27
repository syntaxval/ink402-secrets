import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const systemAccounts = pgTable("system_accounts", {
  role: text("role").primaryKey(),
  publicKey: text("public_key").notNull(),
  secretKey: text("secret_key").notNull(),
  creationTxHash: text("creation_tx_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const items = pgTable(
  "items",
  {
    slug: text("slug").primaryKey(),
    id: text("id").notNull(),
    title: text("title").notNull(),
    creatorName: text("creator_name").notNull(),
    creatorAddress: text("creator_address").notNull(),
    kind: text("kind").notNull(),
    accessMode: text("access_mode").notNull(),
    pricingJson: jsonb("pricing_json").notNull(),
    summary: text("summary").notNull(),
    mimeType: text("mime_type").notNull(),
    autographTier: text("autograph_tier").notNull(),
    previewPayloadJson: jsonb("preview_payload_json").notNull(),
    originalSha256: text("original_sha256").notNull(),
    contentText: text("content_text").notNull(),
    archived: boolean("archived").default(false).notNull(),
    /** False until the author's posting fee has arrived. Nobody can see or buy it before that. */
    published: boolean("published").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("items_creator_address_idx").on(table.creatorAddress)],
);

export const entitlements = pgTable(
  "entitlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    itemSlug: text("item_slug")
      .notNull()
      .references(() => items.slug, { onDelete: "cascade" }),
    buyerAddress: text("buyer_address").notNull(),
    txHash: text("tx_hash").notNull(),
    nonce: text("nonce").notNull(),
    amountUsdc: text("amount_usdc").notNull(),
    autographId: text("autograph_id").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("entitlements_nonce_uidx").on(table.nonce),
    index("entitlements_item_buyer_idx").on(table.itemSlug, table.buyerAddress),
  ],
);

/**
 * One row per payment, written before the payment is sent to Stellar. If the server stops halfway,
 * the row is how it finds the payment again and gives the buyer what they paid for.
 */
export const settlements = pgTable(
  "settlements",
  {
    /** Hash of what the buyer signed. The same signed payment always has the same id. */
    id: text("id").primaryKey(),
    txHash: text("tx_hash").notNull(),
    itemSlug: text("item_slug")
      .notNull()
      .references(() => items.slug, { onDelete: "cascade" }),
    buyerAddress: text("buyer_address").notNull(),
    payTo: text("pay_to").notNull(),
    amountUsdc: text("amount_usdc").notNull(),
    status: text("status").notNull(),
    /** "reveal" when a buyer pays for a secret, "post" when an author pays to publish one. */
    purpose: text("purpose").default("reveal").notNull(),
    /** After this time Stellar can no longer accept the transaction. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Nobody can pay twice for the same thing, even with two requests at the same moment.
    uniqueIndex("settlements_one_per_buyer_uidx")
      .on(table.itemSlug, table.buyerAddress, table.purpose)
      .where(sql`status <> 'failed'`),
    index("settlements_pending_idx").on(table.status, table.createdAt),
  ],
);

export const autographs = pgTable(
  "autographs",
  {
    autographId: text("autograph_id").primaryKey(),
    itemSlug: text("item_slug")
      .notNull()
      .references(() => items.slug, { onDelete: "cascade" }),
    creatorAddress: text("creator_address").notNull(),
    buyerAddress: text("buyer_address").notNull(),
    txHash: text("tx_hash").notNull(),
    originalSha256: text("original_sha256").notNull(),
    autographedSha256: text("autographed_sha256").notNull(),
    tier: text("tier").notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("autographs_buyer_idx").on(table.buyerAddress),
    index("autographs_tx_hash_idx").on(table.txHash),
  ],
);

export const userProfiles = pgTable(
  "user_profiles",
  {
    walletAddress: text("wallet_address").primaryKey(),
    handle: text("handle"),
    displayName: text("display_name"),
    bio: text("bio"),
    credentialId: text("credential_id"),
    publicKeyHex: text("public_key_hex"),
    attestationMessage: text("attestation_message"),
    attestationSignature: text("attestation_signature"),
    attestationStatus: text("attestation_status").default("unverified").notNull(),
    anchorTxHash: text("anchor_tx_hash"),
    /** The public key from the owner's 12 words. It finds the wallet again. */
    recoveryKey: text("recovery_key"),
    /** True once the owner has paid back what opening this wallet cost. */
    openingPaid: boolean("opening_paid").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("user_profiles_handle_uidx").on(table.handle),
    // One wallet per key, so nobody can put their own wallet in the place of someone else's.
    uniqueIndex("user_profiles_recovery_key_uidx").on(table.recoveryKey),
  ],
);

export const userSessions = pgTable(
  "user_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    walletAddress: text("wallet_address").notNull(),
    credentialId: text("credential_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("user_sessions_wallet_idx").on(table.walletAddress)],
);

/** Secrets under the whisper lock. The server has the scrambled text and no way to open it. */
export const whisperSecrets = pgTable("whisper_secrets", {
  id: text("id").primaryKey(),
  contractId: text("contract_id").notNull(),
  title: text("title").notNull(),
  author: text("author").notNull(),
  /** In units of 0.0000001 USDC. */
  price: text("price").notNull(),
  /** The scrambled text, in hex. */
  box: text("box").notNull(),
  /** How the note looks. Old secrets don't have it, so the page picks something for them. */
  design: text("design"),
  seed: integer("seed"),
  /** False until the server has seen the secret on Stellar. */
  sealed: boolean("sealed").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Browsers that want to be woken when someone pays for a secret their owner knows. */
export const whisperPushes = pgTable(
  "whisper_pushes",
  {
    endpoint: text("endpoint").primaryKey(),
    wallet: text("wallet").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("whisper_pushes_wallet_idx").on(table.wallet)],
);

/** Buyers who paid or are paying. Stellar has the truth, this is a list of what to look up. */
export const whisperAsks = pgTable(
  "whisper_asks",
  {
    secretId: text("secret_id")
      .notNull()
      .references(() => whisperSecrets.id, { onDelete: "cascade" }),
    buyer: text("buyer").notNull(),
    status: text("status").notNull(),
    /** The buyer's place among the people who know the secret, from Stellar. The author has 0. */
    number: integer("number"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.secretId, table.buyer] })],
);
