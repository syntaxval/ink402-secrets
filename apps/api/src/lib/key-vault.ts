import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { StrKey } from "@stellar/stellar-sdk";

const PREFIX = "locked:v1:";
const LOCK_KEY_FORMAT = /^[0-9a-f]{64}$/;

/** Outside the project folder, so it can't end up in a commit. */
const DEFAULT_LOCK_KEY_FILE = join(homedir(), ".ink402-secrets", "lock-key");

interface AccountKey {
  role: string;
  publicKey: string;
  secretKey: string;
}

/**
 * Locks wallet keys before they go into the database. The key that opens them is kept outside the
 * database, so a leaked database or backup is not enough to spend from the server's wallets.
 */
export class KeyVault {
  private readonly lockKey: Buffer;

  constructor(lockKeyHex: string = loadLockKey()) {
    if (!LOCK_KEY_FORMAT.test(lockKeyHex)) {
      throw new Error("INK402_LOCK_KEY must be 64 lowercase hex characters");
    }
    this.lockKey = Buffer.from(lockKeyHex, "hex");
  }

  /** The column also holds plain settings such as the splitter fee. Those stay readable. */
  static isUnlockedWalletKey(value: string): boolean {
    return StrKey.isValidEd25519SecretSeed(value);
  }

  static isLocked(value: string): boolean {
    return value.startsWith(PREFIX);
  }

  lock(account: AccountKey): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.lockKey, iv);
    cipher.setAAD(boundTo(account));
    const body = Buffer.concat([cipher.update(account.secretKey, "utf8"), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
  }

  unlock(account: AccountKey): string {
    const data = Buffer.from(account.secretKey.slice(PREFIX.length), "base64");
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.lockKey, data.subarray(0, 12), {
        authTagLength: 16,
      });
      decipher.setAAD(boundTo(account));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
    } catch {
      throw new Error(
        `Can't open the "${account.role}" wallet key. The lock key (INK402_LOCK_KEY or ${lockKeyFile()}) isn't the one it was locked with.`,
      );
    }
  }
}

/** A locked key only opens for the account it was saved for, so rows can't be swapped. */
function boundTo({ role, publicKey }: AccountKey): Buffer {
  return Buffer.from(`${role}|${publicKey}`);
}

function lockKeyFile(): string {
  return process.env.INK402_LOCK_KEY_FILE ?? DEFAULT_LOCK_KEY_FILE;
}

function loadLockKey(): string {
  if (process.env.INK402_LOCK_KEY) return process.env.INK402_LOCK_KEY;
  const file = lockKeyFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    // "wx" fails if the file exists, so an existing key is never replaced.
    writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { flag: "wx", mode: 0o600 });
    console.log(`[ink402] Created the lock key for the server's wallets in ${file}. Back it up.`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  return readFileSync(file, "utf8").trim();
}
