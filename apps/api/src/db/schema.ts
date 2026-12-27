import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .$defaultFn(() => new Date())
    .notNull();

/** Everyone's wallet, and the public keys that can sign for it. */
export const wallets = sqliteTable("wallets", {
  address: text("address").primaryKey(),
  /** The public key from the owner's 12 words. Unique, so nobody can take someone else's place. */
  words: text("words").notNull().unique(),
  credentialId: text("credential_id"),
  publicKeyHex: text("public_key_hex"),
  /** Signs which browsers may be woken, and the end of the account. */
  noticeKey: text("notice_key").notNull(),
  /** The owner's signature of the keys above. Their browser checks it when they come back. */
  signature: text("signature").notNull(),
  /** True once the owner has paid back what opening this wallet cost. */
  openingPaid: integer("opening_paid", { mode: "boolean" }).default(false).notNull(),
  createdAt: createdAt(),
});

/** Secrets under the whisper lock. The server has the scrambled text and no way to open it. */
export const whisperSecrets = sqliteTable(
  "whisper_secrets",
  {
    id: text("id").primaryKey(),
    contractId: text("contract_id").notNull(),
    title: text("title").notNull(),
    author: text("author").notNull(),
    /** In units of 0.0000001 USDC. */
    price: text("price").notNull(),
    /** The scrambled text, in hex. */
    box: text("box").notNull(),
    /** How the note looks. Scripts don't send it, so the page picks something for them. */
    design: text("design"),
    seed: integer("seed"),
    /** False until the server has seen the secret on Stellar. */
    sealed: integer("sealed", { mode: "boolean" }).default(false).notNull(),
    /**
     * True once the author deleted their account, or the operator took the secret down. Only people
     * who already paid still see it.
     */
    withdrawn: integer("withdrawn", { mode: "boolean" }).default(false).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("whisper_secrets_wall_idx").on(table.createdAt),
    index("whisper_secrets_author_idx").on(table.author),
    index("whisper_secrets_sealed_idx").on(table.sealed),
  ],
);

/** Browsers that want to be woken when someone pays for a secret their owner knows. */
export const whisperPushes = sqliteTable(
  "whisper_pushes",
  {
    endpoint: text("endpoint").primaryKey(),
    wallet: text("wallet").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("whisper_pushes_wallet_idx").on(table.wallet)],
);

/** Buyers who paid or are paying. Stellar has the truth, this is a list of what to look up. */
export const whisperAsks = sqliteTable(
  "whisper_asks",
  {
    secretId: text("secret_id")
      .notNull()
      .references(() => whisperSecrets.id, { onDelete: "cascade" }),
    buyer: text("buyer").notNull(),
    status: text("status").notNull(),
    /** The buyer's place among the people who know the secret, from Stellar. The author has 0. */
    number: integer("number"),
    /** When to compare this row with Stellar again. */
    checkAt: integer("check_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.secretId, table.buyer] }),
    index("whisper_asks_buyer_idx").on(table.buyer),
    index("whisper_asks_check_idx").on(table.status, table.checkAt),
  ],
);

/** How often someone did something that costs money. It has to survive a restart. */
export const requestCounts = sqliteTable("request_counts", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetsAt: integer("resets_at").notNull(),
});

/** What visitors write to the operator. A report also names a secret. */
export const messages = sqliteTable(
  "messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    text: text("text").notNull(),
    /** Whatever the writer left for an answer. */
    replyTo: text("reply_to"),
    secretId: text("secret_id"),
    reason: text("reason"),
    /** Opens the secret. Only there if a reader chose to show it to the operator. */
    key: text("key"),
    createdAt: createdAt(),
  },
  (table) => [index("messages_created_idx").on(table.createdAt)],
);
