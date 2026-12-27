import { describe, expect, it } from "vitest";
import {
  deriveKeypairFromRecoveryPhrase,
  deriveSecretsKey,
  generateRecoveryPhrase,
  normalizeRecoveryPhrase,
} from "./recovery-phrase.js";

describe("BIP-39 / SEP-0005 Recovery Phrase", () => {
  it("matches the official SEP-0005 test vector 1 (m/44'/148'/0')", async () => {
    const mnemonic = "illness spike retreat truth genius clock brain pass fit cave bargain toe";
    const derived = await deriveKeypairFromRecoveryPhrase(mnemonic, 0);
    expect(derived.publicKey).toBe("GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6");
    expect(derived.secretKey).toBe("SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN");
  });

  it("makes 12 words that work", async () => {
    const phrase = generateRecoveryPhrase();
    expect(phrase.split(" ")).toHaveLength(12);
    const derived = await deriveKeypairFromRecoveryPhrase(phrase);
    expect(await deriveKeypairFromRecoveryPhrase(`  ${phrase.toUpperCase()}  `)).toEqual(derived);
  });

  it("reads the words back however they were saved", () => {
    const words = `${"abandon ".repeat(11)}about`.split(" ");
    const numbered = words.map((word, index) => `${index + 1}. ${word}`);
    for (const saved of [
      words.join(","),
      words.join(", "),
      words.join("\n"),
      numbered.join("\n"),
    ]) {
      expect(normalizeRecoveryPhrase(saved)).toBe(words.join(" "));
    }
  });

  it("rejects invalid phrases", async () => {
    await expect(deriveKeypairFromRecoveryPhrase("not a real phrase")).rejects.toThrow("Invalid");
  });

  it("always works out the same key for secrets", async () => {
    // If this value ever changes, nobody can open their old secrets any more.
    const phrase = `${"abandon ".repeat(11)}about`;
    expect(await deriveSecretsKey(phrase)).toBe(
      "d431f9bfadc0e4afbeaae941788b0de136f91d7871cdc381e9ec32d87db4fff7",
    );
    expect(await deriveSecretsKey(`  ${phrase.toUpperCase()} `)).toBe(
      "d431f9bfadc0e4afbeaae941788b0de136f91d7871cdc381e9ec32d87db4fff7",
    );
    await expect(deriveSecretsKey("abandon about")).rejects.toThrow("Invalid");
  });
});
