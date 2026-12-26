import {
  boolean,
  index,
  jsonb,
  pgTable,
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
    email: text("email"),
    bio: text("bio"),
    credentialId: text("credential_id"),
    publicKeyHex: text("public_key_hex"),
    attestationMessage: text("attestation_message"),
    attestationSignature: text("attestation_signature"),
    attestationStatus: text("attestation_status").default("unverified").notNull(),
    anchorTxHash: text("anchor_tx_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("user_profiles_handle_uidx").on(table.handle)],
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
