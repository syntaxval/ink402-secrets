import type { WalletRecord } from "@ink402/whisper";
import { eq } from "drizzle-orm";
import { createDbClient, type Ink402Db } from "./db/client.js";
import { systemAccounts, wallets } from "./db/schema.js";
import { KeyVault } from "./lib/key-vault.js";

/** The server's own wallets, and the addresses of its contracts. */
export interface SystemAccountRecord {
  role: string;
  publicKey: string;
  secretKey: string;
  creationTxHash: string | null;
}

export class Store {
  private vault: KeyVault | null = null;

  constructor(private readonly db: Ink402Db = createDbClient().db) {}

  async getSystemAccount(role: string): Promise<SystemAccountRecord | null> {
    const [record] = await this.db
      .select({
        role: systemAccounts.role,
        publicKey: systemAccounts.publicKey,
        secretKey: systemAccounts.secretKey,
        creationTxHash: systemAccounts.creationTxHash,
      })
      .from(systemAccounts)
      .where(eq(systemAccounts.role, role));
    if (!record) return null;
    if (KeyVault.isLocked(record.secretKey)) {
      return { ...record, secretKey: this.openVault().unlock(record) };
    }
    return record;
  }

  async saveSystemAccount(record: SystemAccountRecord) {
    const secretKey = KeyVault.isUnlockedWalletKey(record.secretKey)
      ? this.openVault().lock(record)
      : record.secretKey;
    const { role, publicKey, creationTxHash } = record;
    await this.db
      .insert(systemAccounts)
      .values({ role, publicKey, secretKey, creationTxHash })
      .onConflictDoUpdate({
        target: systemAccounts.role,
        set: { publicKey, secretKey, creationTxHash },
      });
  }

  async saveWallet(address: string, { passkey, ...record }: WalletRecord) {
    await this.db.insert(wallets).values({ address, ...passkey, ...record });
  }

  async findWallet(words: string): Promise<(WalletRecord & { address: string }) | null> {
    const [row] = await this.db.select().from(wallets).where(eq(wallets.words, words));
    if (!row) return null;
    const { address, credentialId, publicKeyHex, noticeKey, signature } = row;
    const passkey = credentialId && publicKeyHex ? { credentialId, publicKeyHex } : null;
    return { address, words, passkey, noticeKey, signature };
  }

  async noticeKeyOf(address: string): Promise<string | null> {
    const [row] = await this.db
      .select({ noticeKey: wallets.noticeKey })
      .from(wallets)
      .where(eq(wallets.address, address));
    return row?.noticeKey ?? null;
  }

  /** Opened on first use, because most commands never touch a wallet key. */
  private openVault(): KeyVault {
    this.vault ??= new KeyVault();
    return this.vault;
  }
}
