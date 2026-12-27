import { Horizon, Keypair, NotFoundError } from "@stellar/stellar-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { Relayer } from "./relayer.js";
import type { Store } from "./store.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function start(failure: Error) {
  const keypair = Keypair.random();
  const saveSystemAccount = vi.fn(async () => {});
  const store = {
    getSystemAccount: async () => ({
      publicKey: keypair.publicKey(),
      secretKey: keypair.secret(),
    }),
    saveSystemAccount,
  } as unknown as Store;
  vi.spyOn(Horizon.Server.prototype, "loadAccount").mockRejectedValue(failure);
  vi.stubGlobal("fetch", async () => new Response("{}"));
  return { relayer: new Relayer(store), saveSystemAccount };
}

it("keeps its wallet when the network can't be reached", async () => {
  const { relayer, saveSystemAccount } = start(new Error("fetch failed"));
  await expect(relayer.ready()).rejects.toThrow("fetch failed");
  expect(saveSystemAccount).not.toHaveBeenCalled();
});

it("makes a new wallet after testnet was wiped", async () => {
  const { relayer, saveSystemAccount } = start(new NotFoundError("not found", {}));
  await relayer.ready();
  expect(saveSystemAccount).toHaveBeenCalledOnce();
});
