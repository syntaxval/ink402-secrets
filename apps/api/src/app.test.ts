import { StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import { createApp, type Services } from "./app.js";

const wallet = StrKey.encodeContract(Buffer.alloc(32, 7));
const words = "ab".repeat(32);
const passkey = { credentialId: "my-key", publicKeyHex: `04${"cd".repeat(64)}` };

function start(taken: string | null = null) {
  const saveWallet = vi.fn(async () => {});
  const openWallet = vi.fn(async () => wallet);
  const app = createApp({
    store: { findWalletByRecoveryKey: async () => taken, saveWallet },
    relayer: { openWallet, balance: async () => "499.96" },
    whisper: {},
    push: {},
  } as unknown as Services);
  const open = (keys: object) =>
    app.request("/api/passkey/account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(keys),
    });
  return { app, open, openWallet, saveWallet };
}

describe("opening a wallet", () => {
  it.each([
    ["12 words", { recoveryKeyHex: words }, { passkey: null, recoveryKey: words }],
    ["a passkey", passkey, { passkey, recoveryKey: null }],
    ["both", { ...passkey, recoveryKeyHex: words }, { passkey, recoveryKey: words }],
  ])("works with %s", async (_name, sent, keys) => {
    const { open, openWallet, saveWallet } = start();
    const response = await open(sent);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ contractId: wallet });
    expect(openWallet).toHaveBeenCalledWith(keys);
    expect(saveWallet).toHaveBeenCalledWith(wallet, keys);
  });

  it("refuses missing and broken keys, and never pays for them", async () => {
    const { open, openWallet } = start();
    const wrong = [
      {},
      { recoveryKeyHex: "ab" },
      { recoveryKeyHex: 7 },
      { credentialId: "my-key" },
      { ...passkey, publicKeyHex: "04ab" },
      // Half a passkey must not quietly become a wallet without one.
      { recoveryKeyHex: words, credentialId: "my-key" },
    ];
    for (const [index, keys] of wrong.entries()) {
      // One network address may only try five times an hour.
      expect((await open(keys)).status).toBe(index < 5 ? 400 : 429);
    }
    expect((await start().open(wrong.at(-1) as object)).status).toBe(400);
    expect(openWallet).not.toHaveBeenCalled();
  });

  it("gives 12 words only one wallet", async () => {
    const { open, openWallet } = start(wallet);
    expect((await open({ recoveryKeyHex: words })).status).toBe(409);
    expect(openWallet).not.toHaveBeenCalled();
  });

  it("finds a wallet by its 12 words", async () => {
    const found = await start(wallet).app.request(`/api/passkey/recovery/${words}`);
    expect(await found.json()).toEqual({ contractId: wallet });
    expect((await start().app.request(`/api/passkey/recovery/${words}`)).status).toBe(404);
  });
});

describe("the balance", () => {
  it("needs a real address", async () => {
    const { app } = start();
    const response = await app.request(`/api/demo/account/${wallet}`);
    expect(await response.json()).toEqual({ address: wallet, balanceUsdc: "499.96" });
    expect((await app.request("/api/demo/account/nobody")).status).toBe(400);
  });
});
