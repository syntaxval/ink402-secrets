import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hydrateWalletState,
  persistLedgerMeta,
  persistWalletMode,
  STORAGE_KEYS,
} from "./wallet-storage.js";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("wallet-storage", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const localStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "window", {
      value: { localStorage },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  it("preserves persisted ledger mode with cached ledger metadata", () => {
    window.localStorage.setItem(
      STORAGE_KEYS.passkeyWallet,
      JSON.stringify({ contractId: "C_PASSKEY", credentialId: "cred-1", balanceUsdc: "500.00" }),
    );
    persistLedgerMeta({ address: "G_LEDGER", productName: "Ledger Nano S" });
    persistWalletMode("ledger");

    const state = hydrateWalletState();
    expect(state.activeWalletMode).toBe("ledger");
    expect(state.ledgerMeta).toEqual({ address: "G_LEDGER", productName: "Ledger Nano S" });
  });

  it("falls back to passkey when persisted mode has no saved account", () => {
    window.localStorage.setItem(
      STORAGE_KEYS.passkeyWallet,
      JSON.stringify({ contractId: "C_PASSKEY", credentialId: "cred-1", balanceUsdc: "500.00" }),
    );
    persistWalletMode("ledger");

    const state = hydrateWalletState();
    expect(state.activeWalletMode).toBe("passkey");
  });

  it("clears corrupt JSON entries safely without throwing", () => {
    window.localStorage.setItem(STORAGE_KEYS.passkeyWallet, "{broken-json");
    window.localStorage.setItem(STORAGE_KEYS.entitlements, "not-an-object");

    const state = hydrateWalletState();
    expect(state.passkeyWallet).toBeNull();
    expect(state.entitlements).toEqual({});
    expect(window.localStorage.getItem(STORAGE_KEYS.passkeyWallet)).toBeNull();
  });
});
