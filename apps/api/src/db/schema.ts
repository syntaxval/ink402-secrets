import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/** The server's own wallets, and the addresses of its contracts. */
export const systemAccounts = pgTable("system_accounts", {
  role: text("role").primaryKey(),
  publicKey: text("public_key").notNull(),
  secretKey: text("secret_key").notNull(),
  creationTxHash: text("creation_tx_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Everyone's wallet, and the public keys that can sign for it. */
export const userProfiles = pgTable(
  "user_profiles",
  {
    walletAddress: text("wallet_address").primaryKey(),
    credentialId: text("credential_id"),
    publicKeyHex: text("public_key_hex"),
    /** The public key from the owner's 12 words. It finds the wallet again. */
    recoveryKey: text("recovery_key"),
    /** True once the owner has paid back what opening this wallet cost. */
    openingPaid: boolean("opening_paid").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  // One wallet per key, so nobody can put their own wallet in the place of someone else's.
  (table) => [uniqueIndex("user_profiles_recovery_key_uidx").on(table.recoveryKey)],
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
