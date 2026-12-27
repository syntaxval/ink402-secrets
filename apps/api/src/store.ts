import type { WalletRecord } from "@ink402/whisper";
import { and, eq, notExists } from "drizzle-orm";
import type { Ink402Db } from "./db/client.js";
import { wallets, whisperAsks, whisperPushes, whisperSecrets } from "./db/schema.js";

/** Everyone's wallets. */
export class Store {
  constructor(private readonly db: Ink402Db) {}

  async saveWallet(address: string, { passkey, ...record }: WalletRecord) {
    await this.db
      .insert(wallets)
      .values({ address, ...passkey, ...record })
      .onConflictDoNothing();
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

  /**
   * Forget a wallet, its browsers and its secrets. Secrets that someone paid for are only taken off
   * the wall, because their buyers still read them and may still get their money back.
   */
  async deleteWallet(address: string) {
    this.db.transaction((tx) => {
      const mine = eq(whisperSecrets.author, address);
      const asks = tx.select().from(whisperAsks).where(eq(whisperAsks.secretId, whisperSecrets.id));
      tx.delete(whisperSecrets)
        .where(and(mine, notExists(asks)))
        .run();
      tx.update(whisperSecrets).set({ withdrawn: true }).where(mine).run();
      tx.delete(whisperPushes).where(eq(whisperPushes.wallet, address)).run();
      tx.delete(wallets).where(eq(wallets.address, address)).run();
    });
  }
}
