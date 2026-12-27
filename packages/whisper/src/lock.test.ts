import { bls12_381 } from "@noble/curves/bls12-381";
import { describe, expect, it } from "vitest";
import { authorKey, buyerKeys, openText, sealText as seal, unwrap, wrapFor } from "./lock.js";

const master = (fill: string) => fill.repeat(32);
const sealText = (text: string) => seal(text, master("aa"), "C1");
let people = 0;
const createBuyerKeys = () =>
  buyerKeys(master("bb"), "C1", (++people).toString(16).padStart(64, "0"));

describe("the whisper lock", () => {
  it("passes a key along a chain of buyers", async () => {
    const secret = await sealText("Ich esse nachts Bananenbrot 🍌");
    let key = secret.key;
    for (let person = 0; person < 3; person++) {
      const buyer = await createBuyerKeys();
      key = unwrap(secret.id, secret.lock, wrapFor(key, buyer), buyer.privateNumber);
      expect(await openText(secret.id, key, secret.box)).toBe("Ich esse nachts Bananenbrot 🍌");
    }
  });

  it("can't be opened by another buyer, with another key or after a change", async () => {
    const [secret, other] = [await sealText("one"), await sealText("two")];
    const [anna, ben] = [await createBuyerKeys(), await createBuyerKeys()];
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
    const [anna, ben] = [await createBuyerKeys(), await createBuyerKeys()];
    expect(() => wrapFor(key, { ...anna, checkKey: ben.checkKey })).toThrow("belong together");
    const empty = { wrapKey: `40${"00".repeat(95)}`, checkKey: `40${"00".repeat(191)}` };
    expect(() => wrapFor(key, empty)).toThrow();
  });

  it("refuses buyer keys that Stellar can't read", async () => {
    const prime = bls12_381.fields.Fp.ORDER;
    // The same point with a number that is one round too high. It has to fit in 381 bits.
    const tooBig = (key: string) =>
      (BigInt(`0x${key.slice(0, 96)}`) + prime).toString(16).padStart(96, "0") + key.slice(96);
    const fits = (key: string) => BigInt(`0x${key.slice(0, 96)}`) + prime < 1n << 381n;
    let keys = await createBuyerKeys();
    while (!fits(keys.checkKey) || !fits(keys.wrapKey)) keys = await createBuyerKeys();
    const { checkKey, wrapKey } = keys;
    const { key } = await sealText("x");
    expect(() => wrapFor(key, { checkKey: tooBig(checkKey), wrapKey })).toThrow("written wrong");
    expect(() => wrapFor(key, { checkKey, wrapKey: tooBig(wrapKey) })).toThrow("written wrong");
  });

  it("wraps differently each time and hides how long a short secret is", async () => {
    const [short, long] = [await sealText("a"), await sealText("a".repeat(200))];
    expect(short.box.length).toBe(long.box.length);
    const anna = await createBuyerKeys();
    expect(wrapFor(short.key, anna)).not.toEqual(wrapFor(short.key, anna));
  });

  it("works out the same keys again from the same master key, and no others", async () => {
    const { id, key, lock } = await sealText("one");
    expect(await authorKey(master("aa"), "C1", id, lock)).toBe(key);
    await expect(authorKey(master("ab"), "C1", id, lock)).rejects.toThrow("fit");
    await expect(authorKey(master("aa"), "C2", id, lock)).rejects.toThrow("fit");

    const keys = await buyerKeys(master("aa"), "C1", id);
    expect(await buyerKeys(master("aa"), "C1", id)).toEqual(keys);
    for (const other of [
      await buyerKeys(master("ab"), "C1", id),
      await buyerKeys(master("aa"), "C2", id),
      await buyerKeys(master("aa"), "C1", master("01")),
    ]) {
      expect(other.checkKey).not.toBe(keys.checkKey);
    }
  });
});
