import { describe, expect, it } from "vitest";
import { createBuyerKeys, openText, sealText, unwrap, wrapFor } from "./lock.js";

describe("the whisper lock", () => {
  it("passes a key along a chain of buyers", async () => {
    const secret = await sealText("Ich esse nachts Bananenbrot 🍌");
    let key = secret.key;
    for (let person = 0; person < 3; person++) {
      const buyer = createBuyerKeys();
      key = unwrap(secret.id, secret.lock, wrapFor(key, buyer), buyer.privateNumber);
      expect(await openText(secret.id, key, secret.box)).toBe("Ich esse nachts Bananenbrot 🍌");
    }
  });

  it("can't be opened by another buyer, with another key or after a change", async () => {
    const [secret, other] = [await sealText("one"), await sealText("two")];
    const [anna, ben] = [createBuyerKeys(), createBuyerKeys()];
    const forAnna = wrapFor(secret.key, anna);
    expect(() => unwrap(secret.id, secret.lock, forAnna, ben.privateNumber)).toThrow("fit");
    const wrong = wrapFor(other.key, anna);
    expect(() => unwrap(secret.id, secret.lock, wrong, anna.privateNumber)).toThrow("fit");
    await expect(openText(secret.id, other.key, secret.box)).rejects.toThrow();
    const changed = `${secret.box.startsWith("00") ? "11" : "00"}${secret.box.slice(2)}`;
    await expect(openText(secret.id, secret.key, changed)).rejects.toThrow();
  });

  it("refuses buyer keys that are empty or don't belong together", async () => {
    const { key } = await sealText("one");
    const [anna, ben] = [createBuyerKeys(), createBuyerKeys()];
    expect(() => wrapFor(key, { ...anna, checkKey: ben.checkKey })).toThrow("belong together");
    const empty = { wrapKey: `40${"00".repeat(95)}`, checkKey: `40${"00".repeat(191)}` };
    expect(() => wrapFor(key, empty)).toThrow();
  });

  it("wraps differently each time and hides how long a short secret is", async () => {
    const [short, long] = [await sealText("a"), await sealText("a".repeat(200))];
    expect(short.box.length).toBe(long.box.length);
    const anna = createBuyerKeys();
    expect(wrapFor(short.key, anna)).not.toEqual(wrapFor(short.key, anna));
  });
});
