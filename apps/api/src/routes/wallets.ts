import {
  isDeletionSignedBy,
  isSignedByOwner,
  type Passkey,
  type WalletRecord,
} from "@ink402/whisper";
import { StrKey } from "@stellar/stellar-sdk";
import { Hono } from "hono";
import type { Relayer } from "../relayer.js";
import type { Store } from "../store.js";

const KEY = /^[0-9a-f]{64}$/;
const PASSKEY = /^04[0-9a-f]{128}$/;
const MAX_CREDENTIAL_CHARS = 1024;

function readPasskey(value: unknown): Passkey | null {
  const { credentialId, publicKeyHex } = (value ?? {}) as Record<string, unknown>;
  const isValid =
    typeof credentialId === "string" &&
    credentialId.length > 0 &&
    credentialId.length <= MAX_CREDENTIAL_CHARS &&
    typeof publicKeyHex === "string" &&
    PASSKEY.test(publicKeyHex);
  return isValid ? { credentialId, publicKeyHex } : null;
}

/** Null if something is missing, broken or not signed by the owner. */
function readRecord(body: Record<string, unknown> | null): WalletRecord | null {
  const { words, noticeKey, signature } = body ?? {};
  const passkey = readPasskey(body?.passkey);
  if (
    typeof words !== "string" ||
    !KEY.test(words) ||
    typeof noticeKey !== "string" ||
    !KEY.test(noticeKey) ||
    typeof signature !== "string" ||
    // A broken passkey must not quietly become a wallet without one.
    (body?.passkey !== null && !passkey)
  ) {
    return null;
  }
  const record = { words, passkey, noticeKey, signature };
  try {
    return isSignedByOwner(record) ? record : null;
  } catch {
    return null;
  }
}

export function createWalletsRouter(store: Store, relayer: Relayer) {
  const router = new Hono();

  /** Open a wallet for the key from 12 words, and for a passkey if there is one. */
  router.post("/", async (c) => {
    const record = readRecord(await c.req.json().catch(() => null));
    if (!record) return c.json({ error: "These keys can't be read" }, 400);
    const existing = await store.findWallet(record.words);
    if (existing) {
      // The same request again, because the first answer got lost.
      return existing.signature === record.signature
        ? c.json({ address: existing.address }, 201)
        : c.json({ error: "These 12 words already have an account" }, 409);
    }
    const address = await relayer.openWallet(record);
    await store.saveWallet(address, record);
    return c.json({ address }, 201);
  });

  router.get("/by-words/:key", async (c) => {
    const wallet = await store.findWallet(c.req.param("key"));
    return wallet
      ? c.json(wallet)
      : c.json({ error: "There is no account for these 12 words" }, 404);
  });

  router.get("/:address/balance", async (c) => {
    const address = c.req.param("address");
    if (!StrKey.isValidContract(address) && !StrKey.isValidEd25519PublicKey(address)) {
      return c.json({ error: "This isn't an account" }, 400);
    }
    return c.json({ balanceUsdc: await relayer.balance(address) });
  });

  /** The owner's signature is needed, because this can't be undone. */
  router.delete("/:address", async (c) => {
    const address = c.req.param("address");
    const { signature } = ((await c.req.json().catch(() => null)) ?? {}) as { signature?: unknown };
    const noticeKey = await store.noticeKeyOf(address);
    // Someone who tries again after a lost answer should hear that it worked.
    if (!noticeKey) return c.json({ deleted: true });
    if (typeof signature !== "string" || !isDeletionSignedBy(noticeKey, address, signature)) {
      return c.json({ error: "Only the owner of an account can delete it" }, 403);
    }
    await store.deleteWallet(address);
    return c.json({ deleted: true });
  });

  return router;
}
