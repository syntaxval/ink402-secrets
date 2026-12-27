import { eq } from "drizzle-orm";
import { createDbClient, type Ink402Db } from "./db/client.js";
import { systemAccounts, userProfiles } from "./db/schema.js";
import { KeyVault } from "./lib/key-vault.js";

/** The server's own wallets, and the addresses of its contracts. */
export interface SystemAccountRecord {
  role: string;
  publicKey: string;
  secretKey: string;
  creationTxHash: string | null;
}

export interface WalletKeys {
  passkey: { credentialId: string; publicKeyHex: string } | null;
  /** The public key from the owner's 12 words, in hex. */
  recoveryKey: string | null;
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
    // Saved before keys were locked. Saving it again locks it.
    if (KeyVault.isUnlockedWalletKey(record.secretKey)) await this.saveSystemAccount(record);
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

  async saveWallet(walletAddress: string, { passkey, recoveryKey }: WalletKeys) {
    await this.db.insert(userProfiles).values({ walletAddress, ...passkey, recoveryKey });
  }

  async findWalletByRecoveryKey(recoveryKey: string): Promise<string | null> {
    const [row] = await this.db
      .select({ wallet: userProfiles.walletAddress })
      .from(userProfiles)
      .where(eq(userProfiles.recoveryKey, recoveryKey));
    return row?.wallet ?? null;
  }

  /** Opened on first use, because most commands never touch a wallet key. */
  private openVault(): KeyVault {
    this.vault ??= new KeyVault();
    return this.vault;
  }
}
