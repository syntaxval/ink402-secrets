import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyVault } from "./key-vault.js";

const wallet = Keypair.random();
const account = { role: "relayer", publicKey: wallet.publicKey(), secretKey: wallet.secret() };

describe("the lock on the server's wallet keys", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("hides the key and gives it back", () => {
    const vault = new KeyVault("ab".repeat(32));
    const locked = vault.lock(account);
    expect(locked).not.toContain(account.secretKey);
    expect(KeyVault.isLocked(locked)).toBe(true);
    expect(vault.unlock({ ...account, secretKey: locked })).toBe(account.secretKey);
  });

  it("doesn't open with another lock key, for another account, or after a change", () => {
    const vault = new KeyVault("ab".repeat(32));
    const secretKey = vault.lock(account);
    expect(() => new KeyVault("cd".repeat(32)).unlock({ ...account, secretKey })).toThrow();
    expect(() => vault.unlock({ ...account, role: "treasury", secretKey })).toThrow();
    const flipped = `${secretKey.slice(0, -4)}${secretKey.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
    expect(() => vault.unlock({ ...account, secretKey: flipped })).toThrow();
  });

  it("creates the lock key once, readable only by this user, and keeps it", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const file = join(mkdtempSync(join(tmpdir(), "ink402-")), "keys", "lock-key");
    vi.stubEnv("INK402_LOCK_KEY", "");
    vi.stubEnv("INK402_LOCK_KEY_FILE", file);
    const secretKey = new KeyVault().lock(account);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const before = readFileSync(file, "utf8");
    expect(new KeyVault().unlock({ ...account, secretKey })).toBe(account.secretKey);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});
