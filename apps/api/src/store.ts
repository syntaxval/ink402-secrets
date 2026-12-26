import type { AccessMode, ContentKind, PricingRule } from "@ink402/shared";
import { and, desc, eq, lt, ne, notInArray, sql } from "drizzle-orm";
import { DEMO_CATALOG, type SeededCatalogItem } from "./catalog.js";
import { createDbClient, type Ink402Db } from "./db/client.js";
import {
  autographs,
  entitlements,
  items,
  settlements,
  systemAccounts,
  userProfiles,
  userSessions,
} from "./db/schema.js";
import { KeyVault } from "./lib/key-vault.js";
import type { AutographRecord, EntitlementRecord, PaymentPurpose } from "./x402.js";

export const DEMO_SEED_STATE_ROLE = "demo_catalog_seed_state";

export interface SystemAccountRecord {
  role: string;
  publicKey: string;
  secretKey: string;
  creationTxHash: string | null;
}

export interface ItemSalesStats {
  salesCount: number;
  totalRevenueUsdc: string;
  lastSaleAtIso: string | null;
}

export interface ItemUpdatePatch {
  title?: string;
  summary?: string;
  pricing?: PricingRule;
  archived?: boolean;
}

export type AttestationStatus = "unverified" | "attested" | "anchored";

export interface UserProfileRecord {
  walletAddress: string;
  handle: string | null;
  displayName: string | null;
  bio: string | null;
  credentialId: string | null;
  publicKeyHex: string | null;
  recoveryKey: string | null;
  attestationMessage: string | null;
  attestationSignature: string | null;
  attestationStatus: AttestationStatus;
  anchorTxHash: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface UpsertUserProfileInput {
  walletAddress: string;
  handle?: string | null;
  displayName?: string | null;
  bio?: string | null;
  credentialId?: string | null;
  publicKeyHex?: string | null;
  recoveryKey?: string | null;
  attestationMessage?: string | null;
  attestationSignature?: string | null;
  attestationStatus?: AttestationStatus;
  anchorTxHash?: string | null;
}

export interface UserSessionRecord {
  tokenHash: string;
  walletAddress: string;
  credentialId: string | null;
  expiresAtIso: string;
}

export interface SettlementRecord {
  id: string;
  txHash: string;
  itemSlug: string;
  buyerAddress: string;
  payTo: string;
  amountUsdc: string;
  purpose: PaymentPurpose;
  expiresAtIso: string;
}

/**
 * - `used`: this exact signed payment was sent before.
 * - `pending`: another payment by this wallet for the same thing is still being confirmed.
 * - `bought`: this wallet already paid for it.
 */
export type ClaimResult = "claimed" | "used" | "pending" | "bought";

export interface Ink402Store {
  seedDefaultsIfEmpty(): Promise<void>;
  getSystemAccount(role: string): Promise<SystemAccountRecord | null>;
  saveSystemAccount(record: SystemAccountRecord): Promise<void>;
  listItems(options?: { includeArchived?: boolean }): Promise<SeededCatalogItem[]>;
  getItemBySlug(slug: string): Promise<SeededCatalogItem | null>;
  createItem(item: SeededCatalogItem): Promise<SeededCatalogItem>;
  updateItem(slug: string, patch: ItemUpdatePatch): Promise<SeededCatalogItem | null>;
  getItemSalesStats(): Promise<Record<string, ItemSalesStats>>;
  /** Reserve a payment before sending it to Stellar. Only send it if this returns `claimed`. */
  claimSettlement(record: SettlementRecord): Promise<ClaimResult>;
  failSettlement(id: string): Promise<void>;
  /** Save the purchase and close the payment in one step. False if it was already closed. */
  completeSettlement(
    id: string,
    autograph: AutographRecord,
    entitlement: EntitlementRecord,
  ): Promise<boolean>;
  /** Put a paid post on the wall and close its payment in one step. False if already closed. */
  completePosting(settlementId: string, itemSlug: string): Promise<boolean>;
  /** Forget drafts whose posting fee never came. */
  deleteUnpaidPosts(createdBefore: Date): Promise<void>;
  listPendingSettlements(createdBefore: Date): Promise<SettlementRecord[]>;
  getEntitlement(itemSlug: string, buyerAddress: string): Promise<EntitlementRecord | null>;
  listUnlockedSlugs(buyerAddress: string): Promise<string[]>;
  saveEntitlement(record: EntitlementRecord): Promise<void>;
  saveAutograph(record: AutographRecord): Promise<void>;
  getAutograph(autographId: string): Promise<AutographRecord | null>;
  getUserProfileByWallet(walletAddress: string): Promise<UserProfileRecord | null>;
  getUserProfileByHandle(handle: string): Promise<UserProfileRecord | null>;
  listAttestedProfiles(): Promise<Record<string, UserProfileRecord>>;
  upsertUserProfile(input: UpsertUserProfileInput): Promise<UserProfileRecord>;
  findWalletByRecoveryKey(recoveryKey: string): Promise<string | null>;
  markProfileAnchored(walletAddress: string, anchorTxHash: string): Promise<void>;
  createSession(record: UserSessionRecord): Promise<void>;
  getSession(tokenHash: string): Promise<UserSessionRecord | null>;
  deleteSession(tokenHash: string): Promise<void>;
}

/** Fast in-memory store used for offline Vitest unit tests. */
export class MemoryStore implements Ink402Store {
  private readonly accounts = new Map<string, SystemAccountRecord>();
  private readonly itemMap = new Map<string, SeededCatalogItem>();
  private readonly entitlementMap = new Map<string, EntitlementRecord>();
  private readonly autographMap = new Map<string, AutographRecord>();
  private readonly profileMap = new Map<string, UserProfileRecord>();
  private readonly sessionMap = new Map<string, UserSessionRecord>();
  private readonly settlementMap = new Map<
    string,
    { record: SettlementRecord; status: "pending" | "settled" | "failed"; createdAt: Date }
  >();

  constructor() {
    for (const item of DEMO_CATALOG) {
      this.itemMap.set(item.slug, item);
    }
  }

  async seedDefaultsIfEmpty() {}

  async getSystemAccount(role: string) {
    return this.accounts.get(role) ?? null;
  }

  async saveSystemAccount(record: SystemAccountRecord) {
    this.accounts.set(record.role, record);
  }

  async listItems(options?: { includeArchived?: boolean }) {
    const all = Array.from(this.itemMap.values()).filter((item) => item.published !== false);
    if (options?.includeArchived) return all;
    return all.filter((item) => !item.archived);
  }

  async getItemBySlug(slug: string) {
    return this.itemMap.get(slug) ?? null;
  }

  async createItem(item: SeededCatalogItem) {
    this.itemMap.set(item.slug, item);
    return item;
  }

  async updateItem(slug: string, patch: ItemUpdatePatch) {
    const existing = this.itemMap.get(slug);
    if (!existing) return null;
    const updated: SeededCatalogItem = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.pricing !== undefined ? { pricing: patch.pricing } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
    };
    this.itemMap.set(slug, updated);
    return updated;
  }

  async getItemSalesStats() {
    const stats: Record<string, { count: number; total: number; last: string | null }> = {};
    for (const ent of this.entitlementMap.values()) {
      const entry = stats[ent.itemSlug] ?? { count: 0, total: 0, last: null };
      entry.count += 1;
      entry.total += Number(ent.amountUsdc) || 0;
      if (!entry.last || ent.grantedAtIso > entry.last) {
        entry.last = ent.grantedAtIso;
      }
      stats[ent.itemSlug] = entry;
    }
    const out: Record<string, ItemSalesStats> = {};
    for (const [slug, s] of Object.entries(stats)) {
      out[slug] = {
        salesCount: s.count,
        totalRevenueUsdc: s.total.toFixed(2),
        lastSaleAtIso: s.last,
      };
    }
    return out;
  }

  async claimSettlement(record: SettlementRecord): Promise<ClaimResult> {
    if (this.settlementMap.has(record.id)) return "used";
    for (const { record: other, status } of this.settlementMap.values()) {
      const samePurchase =
        other.itemSlug === record.itemSlug &&
        other.buyerAddress === record.buyerAddress &&
        other.purpose === record.purpose;
      if (samePurchase && status !== "failed") return status === "settled" ? "bought" : "pending";
    }
    this.settlementMap.set(record.id, { record, status: "pending", createdAt: new Date() });
    return "claimed";
  }

  async failSettlement(id: string) {
    const found = this.settlementMap.get(id);
    if (found?.status === "pending") found.status = "failed";
  }

  async completeSettlement(id: string, autograph: AutographRecord, entitlement: EntitlementRecord) {
    const found = this.settlementMap.get(id);
    if (found?.status !== "pending") return false;
    found.status = "settled";
    await this.saveAutograph(autograph);
    await this.saveEntitlement(entitlement);
    return true;
  }

  async completePosting(settlementId: string, itemSlug: string) {
    const found = this.settlementMap.get(settlementId);
    const item = this.itemMap.get(itemSlug);
    if (found?.status !== "pending" || !item) return false;
    found.status = "settled";
    this.itemMap.set(itemSlug, { ...item, published: true });
    return true;
  }

  // Memory is gone after a restart anyway.
  async deleteUnpaidPosts() {}

  async listPendingSettlements(createdBefore: Date) {
    return Array.from(this.settlementMap.values())
      .filter((s) => s.status === "pending" && s.createdAt < createdBefore)
      .map((s) => s.record);
  }

  async getEntitlement(itemSlug: string, buyerAddress: string) {
    return this.entitlementMap.get(`${itemSlug}:${buyerAddress}`) ?? null;
  }

  async listUnlockedSlugs(buyerAddress: string) {
    return Array.from(this.entitlementMap.values())
      .filter((e) => e.buyerAddress === buyerAddress)
      .map((e) => e.itemSlug);
  }

  async saveEntitlement(record: EntitlementRecord) {
    this.entitlementMap.set(`${record.itemSlug}:${record.buyerAddress}`, record);
  }

  async saveAutograph(record: AutographRecord) {
    this.autographMap.set(record.autographId, record);
  }

  async getAutograph(autographId: string) {
    return this.autographMap.get(autographId) ?? null;
  }

  async getUserProfileByWallet(walletAddress: string) {
    return this.profileMap.get(walletAddress) ?? null;
  }

  async getUserProfileByHandle(handle: string) {
    const normalized = handle.toLowerCase();
    for (const profile of this.profileMap.values()) {
      if (profile.handle?.toLowerCase() === normalized) return profile;
    }
    return null;
  }

  async listAttestedProfiles() {
    const out: Record<string, UserProfileRecord> = {};
    for (const profile of this.profileMap.values()) {
      if (profile.handle && profile.attestationStatus !== "unverified") {
        out[profile.walletAddress] = profile;
      }
    }
    return out;
  }

  async findWalletByRecoveryKey(recoveryKey: string) {
    const profiles = [...this.profileMap.values()];
    return profiles.find((profile) => profile.recoveryKey === recoveryKey)?.walletAddress ?? null;
  }

  async upsertUserProfile(input: UpsertUserProfileInput) {
    const now = new Date().toISOString();
    const existing = this.profileMap.get(input.walletAddress);
    const next: UserProfileRecord = {
      walletAddress: input.walletAddress,
      handle: input.handle !== undefined ? input.handle : (existing?.handle ?? null),
      displayName:
        input.displayName !== undefined ? input.displayName : (existing?.displayName ?? null),
      bio: input.bio !== undefined ? input.bio : (existing?.bio ?? null),
      credentialId:
        input.credentialId !== undefined ? input.credentialId : (existing?.credentialId ?? null),
      publicKeyHex:
        input.publicKeyHex !== undefined ? input.publicKeyHex : (existing?.publicKeyHex ?? null),
      recoveryKey: input.recoveryKey ?? existing?.recoveryKey ?? null,
      attestationMessage:
        input.attestationMessage !== undefined
          ? input.attestationMessage
          : (existing?.attestationMessage ?? null),
      attestationSignature:
        input.attestationSignature !== undefined
          ? input.attestationSignature
          : (existing?.attestationSignature ?? null),
      attestationStatus: input.attestationStatus ?? existing?.attestationStatus ?? "unverified",
      anchorTxHash:
        input.anchorTxHash !== undefined ? input.anchorTxHash : (existing?.anchorTxHash ?? null),
      createdAtIso: existing?.createdAtIso ?? now,
      updatedAtIso: now,
    };
    this.profileMap.set(input.walletAddress, next);
    return next;
  }

  async markProfileAnchored(walletAddress: string, anchorTxHash: string) {
    const existing = this.profileMap.get(walletAddress);
    if (!existing) return;
    this.profileMap.set(walletAddress, {
      ...existing,
      attestationStatus: "anchored",
      anchorTxHash,
      updatedAtIso: new Date().toISOString(),
    });
  }

  async createSession(record: UserSessionRecord) {
    this.sessionMap.set(record.tokenHash, record);
  }

  async getSession(tokenHash: string) {
    const found = this.sessionMap.get(tokenHash);
    if (!found) return null;
    if (new Date(found.expiresAtIso).getTime() <= Date.now()) {
      this.sessionMap.delete(tokenHash);
      return null;
    }
    return found;
  }

  async deleteSession(tokenHash: string) {
    this.sessionMap.delete(tokenHash);
  }
}

/** Real PostgreSQL store backed by Drizzle ORM + local disk storage for binary masters. */
export class PostgresStore implements Ink402Store {
  private readonly db: Ink402Db;
  private readonly sqlClient: ReturnType<typeof createDbClient>["sql"];
  private vault: KeyVault | null = null;

  constructor(connectionString?: string) {
    const client = createDbClient(connectionString);
    this.db = client.db;
    this.sqlClient = client.sql;
  }

  async close(): Promise<void> {
    await this.sqlClient.end();
  }

  private rowToCatalogItem(row: typeof items.$inferSelect): SeededCatalogItem {
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      creatorName: row.creatorName,
      creatorAddress: row.creatorAddress,
      kind: row.kind as ContentKind,
      accessMode: row.accessMode as AccessMode,
      pricing: row.pricingJson as PricingRule,
      summary: row.summary,
      mimeType: row.mimeType,
      autographTier: row.autographTier as "metadata" | "perceptual",
      previewPayload: (row.previewPayloadJson ?? {}) as Record<string, unknown>,
      fullContent: row.contentText ?? "",
      originalSha256: row.originalSha256,
      archived: row.archived,
      published: row.published,
    };
  }

  async seedDefaultsIfEmpty() {
    await this.db.execute(
      sql`ALTER TABLE items ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false`,
    );
    const seedState = await this.getSystemAccount(DEMO_SEED_STATE_ROLE);
    if (seedState?.publicKey === "cleared") {
      return;
    }
    await this.seedDemoCatalog();
  }

  async seedDemoCatalog(): Promise<{ inserted: string[]; existing: string[] }> {
    const inserted: string[] = [];
    const existingSlugs: string[] = [];

    for (const item of DEMO_CATALOG) {
      const existing = await this.db
        .select({ slug: items.slug })
        .from(items)
        .where(eq(items.slug, item.slug))
        .limit(1);

      if (existing.length > 0) {
        existingSlugs.push(item.slug);
        continue;
      }

      await this.db.insert(items).values({
        slug: item.slug,
        id: item.id,
        title: item.title,
        creatorName: item.creatorName,
        creatorAddress: item.creatorAddress,
        kind: item.kind,
        accessMode: item.accessMode,
        pricingJson: item.pricing,
        summary: item.summary,
        mimeType: item.mimeType,
        autographTier: item.autographTier,
        previewPayloadJson: item.previewPayload,
        originalSha256: item.originalSha256,
        contentText: item.fullContent,
      });
      inserted.push(item.slug);
    }

    await this.saveSystemAccount({
      role: DEMO_SEED_STATE_ROLE,
      publicKey: "seeded",
      secretKey: "n/a",
      creationTxHash: null,
    });

    return { inserted, existing: existingSlugs };
  }

  async getSystemAccount(role: string) {
    const rows = await this.db
      .select()
      .from(systemAccounts)
      .where(eq(systemAccounts.role, role))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const record: SystemAccountRecord = {
      role: row.role,
      publicKey: row.publicKey,
      secretKey: row.secretKey,
      creationTxHash: row.creationTxHash,
    };
    if (KeyVault.isLocked(row.secretKey)) {
      return { ...record, secretKey: this.openVault().unlock(record) };
    }
    // Saved before keys were locked. Saving it again locks it.
    if (KeyVault.isUnlockedWalletKey(row.secretKey)) await this.saveSystemAccount(record);
    return record;
  }

  /** Opened on first use, because most commands never touch a wallet key. */
  private openVault(): KeyVault {
    this.vault ??= new KeyVault();
    return this.vault;
  }

  async saveSystemAccount(record: SystemAccountRecord) {
    const secretKey = KeyVault.isUnlockedWalletKey(record.secretKey)
      ? this.openVault().lock(record)
      : record.secretKey;
    await this.db
      .insert(systemAccounts)
      .values({
        role: record.role,
        publicKey: record.publicKey,
        secretKey,
        creationTxHash: record.creationTxHash,
      })
      .onConflictDoUpdate({
        target: systemAccounts.role,
        set: {
          publicKey: record.publicKey,
          secretKey,
          creationTxHash: record.creationTxHash,
        },
      });
  }

  async listItems(options?: { includeArchived?: boolean }) {
    const rows = await this.db
      .select()
      .from(items)
      .where(
        and(
          eq(items.published, true),
          options?.includeArchived ? undefined : eq(items.archived, false),
        ),
      )
      .orderBy(desc(items.createdAt));
    return rows.map((r) => this.rowToCatalogItem(r));
  }

  async getItemBySlug(slug: string) {
    const rows = await this.db.select().from(items).where(eq(items.slug, slug)).limit(1);
    const row = rows[0];
    return row ? this.rowToCatalogItem(row) : null;
  }

  async updateItem(slug: string, patch: ItemUpdatePatch) {
    const setValues: Partial<typeof items.$inferInsert> = {};
    if (patch.title !== undefined) setValues.title = patch.title;
    if (patch.summary !== undefined) setValues.summary = patch.summary;
    if (patch.pricing !== undefined) setValues.pricingJson = patch.pricing;
    if (patch.archived !== undefined) setValues.archived = patch.archived;
    if (Object.keys(setValues).length === 0) {
      return this.getItemBySlug(slug);
    }
    const updatedRows = await this.db
      .update(items)
      .set(setValues)
      .where(eq(items.slug, slug))
      .returning();
    const row = updatedRows[0];
    return row ? this.rowToCatalogItem(row) : null;
  }

  async getItemSalesStats() {
    const rows = await this.db
      .select({
        itemSlug: entitlements.itemSlug,
        amountUsdc: entitlements.amountUsdc,
        grantedAt: entitlements.grantedAt,
      })
      .from(entitlements);
    const agg: Record<string, { count: number; total: number; last: string | null }> = {};
    for (const r of rows) {
      const entry = agg[r.itemSlug] ?? { count: 0, total: 0, last: null };
      entry.count += 1;
      entry.total += Number(r.amountUsdc) || 0;
      const iso = r.grantedAt.toISOString();
      if (!entry.last || iso > entry.last) {
        entry.last = iso;
      }
      agg[r.itemSlug] = entry;
    }
    const out: Record<string, ItemSalesStats> = {};
    for (const [slug, s] of Object.entries(agg)) {
      out[slug] = {
        salesCount: s.count,
        totalRevenueUsdc: s.total.toFixed(2),
        lastSaleAtIso: s.last,
      };
    }
    return out;
  }

  async createItem(item: SeededCatalogItem) {
    await this.db.insert(items).values({
      slug: item.slug,
      id: item.id,
      title: item.title,
      creatorName: item.creatorName,
      creatorAddress: item.creatorAddress,
      kind: item.kind,
      accessMode: item.accessMode,
      pricingJson: item.pricing,
      summary: item.summary,
      mimeType: item.mimeType,
      autographTier: item.autographTier,
      previewPayloadJson: item.previewPayload,
      originalSha256: item.originalSha256,
      contentText: item.fullContent,
      published: item.published ?? true,
    });

    return item;
  }

  async claimSettlement(record: SettlementRecord): Promise<ClaimResult> {
    const claimed = await this.db
      .insert(settlements)
      .values({
        id: record.id,
        txHash: record.txHash,
        itemSlug: record.itemSlug,
        buyerAddress: record.buyerAddress,
        payTo: record.payTo,
        amountUsdc: record.amountUsdc,
        purpose: record.purpose,
        status: "pending",
        expiresAt: new Date(record.expiresAtIso),
      })
      .onConflictDoNothing()
      .returning({ id: settlements.id });
    if (claimed.length > 0) return "claimed";

    const sameId = await this.db
      .select({ id: settlements.id })
      .from(settlements)
      .where(eq(settlements.id, record.id))
      .limit(1);
    if (sameId.length > 0) return "used";
    const [other] = await this.db
      .select({ status: settlements.status })
      .from(settlements)
      .where(
        and(
          eq(settlements.itemSlug, record.itemSlug),
          eq(settlements.buyerAddress, record.buyerAddress),
          eq(settlements.purpose, record.purpose),
          ne(settlements.status, "failed"),
        ),
      )
      .limit(1);
    return other?.status === "settled" ? "bought" : "pending";
  }

  async failSettlement(id: string) {
    await this.db
      .update(settlements)
      .set({ status: "failed" })
      .where(and(eq(settlements.id, id), eq(settlements.status, "pending")));
  }

  async completeSettlement(id: string, autograph: AutographRecord, entitlement: EntitlementRecord) {
    return this.db.transaction(async (tx) => {
      const closed = await tx
        .update(settlements)
        .set({ status: "settled" })
        .where(and(eq(settlements.id, id), eq(settlements.status, "pending")))
        .returning({ id: settlements.id });
      if (closed.length === 0) return false;
      await tx.insert(autographs).values(this.autographRow(autograph));
      await tx.insert(entitlements).values(this.entitlementRow(entitlement));
      return true;
    });
  }

  async completePosting(settlementId: string, itemSlug: string) {
    return this.db.transaction(async (tx) => {
      const closed = await tx
        .update(settlements)
        .set({ status: "settled" })
        .where(and(eq(settlements.id, settlementId), eq(settlements.status, "pending")))
        .returning({ id: settlements.id });
      if (closed.length === 0) return false;
      await tx.update(items).set({ published: true }).where(eq(items.slug, itemSlug));
      return true;
    });
  }

  async deleteUnpaidPosts(createdBefore: Date) {
    // A pending payment may still arrive, so its draft has to stay.
    const beingPaid = this.db
      .select({ slug: settlements.itemSlug })
      .from(settlements)
      .where(eq(settlements.status, "pending"));
    await this.db
      .delete(items)
      .where(
        and(
          eq(items.published, false),
          lt(items.createdAt, createdBefore),
          notInArray(items.slug, beingPaid),
        ),
      );
  }

  async listPendingSettlements(createdBefore: Date) {
    const rows = await this.db
      .select()
      .from(settlements)
      .where(and(eq(settlements.status, "pending"), lt(settlements.createdAt, createdBefore)))
      .limit(100);
    return rows.map((row) => ({
      id: row.id,
      txHash: row.txHash,
      itemSlug: row.itemSlug,
      buyerAddress: row.buyerAddress,
      payTo: row.payTo,
      amountUsdc: row.amountUsdc,
      purpose: row.purpose as PaymentPurpose,
      expiresAtIso: row.expiresAt.toISOString(),
    }));
  }

  private autographRow(record: AutographRecord): typeof autographs.$inferInsert {
    return {
      autographId: record.autographId,
      itemSlug: record.itemSlug,
      creatorAddress: record.creatorAddress,
      buyerAddress: record.buyerAddress,
      txHash: record.txHash,
      originalSha256: record.originalSha256,
      autographedSha256: record.autographedSha256,
      tier: record.tier,
    };
  }

  private entitlementRow(record: EntitlementRecord): typeof entitlements.$inferInsert {
    return {
      itemSlug: record.itemSlug,
      buyerAddress: record.buyerAddress,
      txHash: record.txHash,
      nonce: record.nonce,
      amountUsdc: record.amountUsdc,
      autographId: record.autographId,
    };
  }

  async getEntitlement(itemSlug: string, buyerAddress: string) {
    const rows = await this.db
      .select()
      .from(entitlements)
      .where(and(eq(entitlements.itemSlug, itemSlug), eq(entitlements.buyerAddress, buyerAddress)))
      .orderBy(desc(entitlements.grantedAt))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      itemSlug: row.itemSlug,
      buyerAddress: row.buyerAddress,
      txHash: row.txHash,
      nonce: row.nonce,
      amountUsdc: row.amountUsdc,
      autographId: row.autographId,
      grantedAtIso: row.grantedAt.toISOString(),
    };
  }

  async listUnlockedSlugs(buyerAddress: string) {
    const rows = await this.db
      .select({ itemSlug: entitlements.itemSlug })
      .from(entitlements)
      .where(eq(entitlements.buyerAddress, buyerAddress));
    return Array.from(new Set(rows.map((r) => r.itemSlug)));
  }

  async saveEntitlement(record: EntitlementRecord) {
    await this.db.insert(entitlements).values(this.entitlementRow(record));
  }

  async saveAutograph(record: AutographRecord) {
    await this.db.insert(autographs).values(this.autographRow(record)).onConflictDoNothing();
  }

  async getAutograph(autographId: string) {
    const rows = await this.db
      .select()
      .from(autographs)
      .where(eq(autographs.autographId, autographId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      autographId: row.autographId,
      itemSlug: row.itemSlug,
      creatorAddress: row.creatorAddress,
      buyerAddress: row.buyerAddress,
      txHash: row.txHash,
      originalSha256: row.originalSha256,
      autographedSha256: row.autographedSha256,
      tier: row.tier as "metadata" | "perceptual",
      settledAtIso: row.settledAt.toISOString(),
    };
  }

  private mapProfileRow(row: typeof userProfiles.$inferSelect): UserProfileRecord {
    return {
      walletAddress: row.walletAddress,
      handle: row.handle,
      displayName: row.displayName,
      bio: row.bio,
      credentialId: row.credentialId,
      publicKeyHex: row.publicKeyHex,
      recoveryKey: row.recoveryKey,
      attestationMessage: row.attestationMessage,
      attestationSignature: row.attestationSignature,
      attestationStatus: (row.attestationStatus as AttestationStatus) ?? "unverified",
      anchorTxHash: row.anchorTxHash,
      createdAtIso: row.createdAt.toISOString(),
      updatedAtIso: row.updatedAt.toISOString(),
    };
  }

  async getUserProfileByWallet(walletAddress: string) {
    const rows = await this.db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.walletAddress, walletAddress))
      .limit(1);
    return rows[0] ? this.mapProfileRow(rows[0]) : null;
  }

  async getUserProfileByHandle(handle: string) {
    const rows = await this.db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.handle, handle.toLowerCase()))
      .limit(1);
    return rows[0] ? this.mapProfileRow(rows[0]) : null;
  }

  async listAttestedProfiles() {
    const rows = await this.db.select().from(userProfiles);
    const out: Record<string, UserProfileRecord> = {};
    for (const row of rows) {
      if (row.handle && row.attestationStatus !== "unverified") {
        out[row.walletAddress] = this.mapProfileRow(row);
      }
    }
    return out;
  }

  async findWalletByRecoveryKey(recoveryKey: string) {
    const [row] = await this.db
      .select({ wallet: userProfiles.walletAddress })
      .from(userProfiles)
      .where(eq(userProfiles.recoveryKey, recoveryKey));
    return row?.wallet ?? null;
  }

  async upsertUserProfile(input: UpsertUserProfileInput) {
    const existing = await this.getUserProfileByWallet(input.walletAddress);
    const now = new Date();
    const nextValues = {
      walletAddress: input.walletAddress,
      handle: input.handle !== undefined ? input.handle : (existing?.handle ?? null),
      displayName:
        input.displayName !== undefined ? input.displayName : (existing?.displayName ?? null),
      bio: input.bio !== undefined ? input.bio : (existing?.bio ?? null),
      credentialId:
        input.credentialId !== undefined ? input.credentialId : (existing?.credentialId ?? null),
      publicKeyHex:
        input.publicKeyHex !== undefined ? input.publicKeyHex : (existing?.publicKeyHex ?? null),
      recoveryKey: input.recoveryKey ?? existing?.recoveryKey ?? null,
      attestationMessage:
        input.attestationMessage !== undefined
          ? input.attestationMessage
          : (existing?.attestationMessage ?? null),
      attestationSignature:
        input.attestationSignature !== undefined
          ? input.attestationSignature
          : (existing?.attestationSignature ?? null),
      attestationStatus: input.attestationStatus ?? existing?.attestationStatus ?? "unverified",
      anchorTxHash:
        input.anchorTxHash !== undefined ? input.anchorTxHash : (existing?.anchorTxHash ?? null),
      updatedAt: now,
    };

    const [saved] = await this.db
      .insert(userProfiles)
      .values(nextValues)
      .onConflictDoUpdate({
        target: userProfiles.walletAddress,
        set: {
          handle: nextValues.handle,
          displayName: nextValues.displayName,
          bio: nextValues.bio,
          credentialId: nextValues.credentialId,
          publicKeyHex: nextValues.publicKeyHex,
          recoveryKey: nextValues.recoveryKey,
          attestationMessage: nextValues.attestationMessage,
          attestationSignature: nextValues.attestationSignature,
          attestationStatus: nextValues.attestationStatus,
          anchorTxHash: nextValues.anchorTxHash,
          updatedAt: now,
        },
      })
      .returning();

    if (!saved) {
      throw new Error("Failed to persist user profile");
    }
    return this.mapProfileRow(saved);
  }

  async markProfileAnchored(walletAddress: string, anchorTxHash: string) {
    await this.db
      .update(userProfiles)
      .set({
        attestationStatus: "anchored",
        anchorTxHash,
        updatedAt: new Date(),
      })
      .where(eq(userProfiles.walletAddress, walletAddress));
  }

  async createSession(record: UserSessionRecord) {
    await this.db
      .insert(userSessions)
      .values({
        tokenHash: record.tokenHash,
        walletAddress: record.walletAddress,
        credentialId: record.credentialId,
        expiresAt: new Date(record.expiresAtIso),
      })
      .onConflictDoNothing();
  }

  async getSession(tokenHash: string) {
    const rows = await this.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.tokenHash, tokenHash))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    if (row.expiresAt.getTime() <= Date.now()) {
      await this.deleteSession(tokenHash);
      return null;
    }
    return {
      tokenHash: row.tokenHash,
      walletAddress: row.walletAddress,
      credentialId: row.credentialId,
      expiresAtIso: row.expiresAt.toISOString(),
    };
  }

  async deleteSession(tokenHash: string) {
    await this.db.delete(userSessions).where(eq(userSessions.tokenHash, tokenHash));
  }
}
