import { Hono } from "hono";
import { resolveRequestRpId } from "../lib/rp-id.js";
import type { Relayer } from "../relayer.js";
import type { Store } from "../store.js";

const RECOVERY_KEY = /^[0-9a-f]{64}$/;
const PASSKEY = /^04[0-9a-f]{128}$/i;

export function createPasskeyRouter(store: Store, relayer: Relayer) {
  const router = new Hono();

  router.get("/config", (c) => c.json({ rpId: resolveRequestRpId(c), rpName: "ink402" }));

  /** Open a wallet for a passkey, for the key from 12 words, or for both. */
  router.post("/account", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const { credentialId, publicKeyHex, recoveryKeyHex: recoveryKey = null } = body ?? {};
    if (
      recoveryKey !== null &&
      !(typeof recoveryKey === "string" && RECOVERY_KEY.test(recoveryKey))
    ) {
      return c.json({ error: "The key from the 12 words can't be read" }, 400);
    }
    let passkey = null;
    if (credentialId !== undefined || publicKeyHex !== undefined || recoveryKey === null) {
      if (
        typeof credentialId !== "string" ||
        credentialId.length === 0 ||
        credentialId.length > 1024 ||
        typeof publicKeyHex !== "string" ||
        !PASSKEY.test(publicKeyHex)
      ) {
        return c.json({ error: "The passkey can't be read" }, 400);
      }
      passkey = { credentialId, publicKeyHex };
    }
    if (recoveryKey && (await store.findWalletByRecoveryKey(recoveryKey))) {
      return c.json({ error: "These 12 words already have a wallet" }, 409);
    }
    const keys = { passkey, recoveryKey };
    const contractId = await relayer.openWallet(keys);
    await store.saveWallet(contractId, keys);
    return c.json({ contractId }, 201);
  });

  /** Find a wallet with the public key from its owner's 12 words. */
  router.get("/recovery/:key", async (c) => {
    const key = c.req.param("key");
    const contractId = RECOVERY_KEY.test(key) ? await store.findWalletByRecoveryKey(key) : null;
    return contractId
      ? c.json({ contractId })
      : c.json({ error: "There is no wallet for these 12 words" }, 404);
  });

  return router;
}
