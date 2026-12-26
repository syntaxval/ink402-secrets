import { Hono } from "hono";
import { resolveRequestRpId } from "../lib/rp-id.js";
import type { StellarTestnetRelayer } from "../stellar-testnet.js";
import type { Ink402Store } from "../store.js";

const RECOVERY_KEY = /^[0-9a-f]{64}$/;

export function createPasskeyRouter(deps: {
  store: Ink402Store;
  relayer: StellarTestnetRelayer | null;
  mode: "live" | "simulated";
  seededSlugs: string[];
  ensureSeeded: () => Promise<void>;
}) {
  const { store, relayer, mode, seededSlugs, ensureSeeded } = deps;
  const router = new Hono();

  router.get("/config", (c) => {
    const rpId = resolveRequestRpId(c);
    return c.json({ rpId, rpName: "ink402", mode });
  });

  router.post("/account", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ error: "Passkey Smart Accounts require live Stellar Testnet mode" }, 400);
    }

    const body = (await c.req.json().catch(() => null)) as {
      credentialId?: unknown;
      publicKeyHex?: unknown;
      recoveryKeyHex?: unknown;
    } | null;

    const credentialId = typeof body?.credentialId === "string" ? body.credentialId.trim() : "";
    const publicKeyHex = typeof body?.publicKeyHex === "string" ? body.publicKeyHex.trim() : "";
    const recoveryKeyHex = typeof body?.recoveryKeyHex === "string" ? body.recoveryKeyHex : null;
    if (recoveryKeyHex !== null && !RECOVERY_KEY.test(recoveryKeyHex)) {
      return c.json({ error: "recoveryKeyHex must be a 32-byte Ed25519 public key" }, 400);
    }
    // A wallet can do without a passkey if its owner has 12 words.
    const wordsOnly = recoveryKeyHex !== null && !credentialId && !publicKeyHex;
    if (
      !wordsOnly &&
      (!credentialId || credentialId.length > 1024 || !/^04[0-9a-f]{128}$/i.test(publicKeyHex))
    ) {
      return c.json(
        {
          error: "Valid credentialId and 65-byte uncompressed P-256 publicKeyHex (04...) required",
        },
        400,
      );
    }

    if (recoveryKeyHex && (await store.findWalletByRecoveryKey(recoveryKeyHex))) {
      return c.json({ error: "These 12 words already have a wallet" }, 409);
    }

    try {
      const account = await relayer.deployPasskeyAccount({
        passkey: wordsOnly ? null : { credentialId, publicKeyHex },
        recoveryKeyHex,
        creatorSlugs: seededSlugs,
        initialUsdc: "500.00",
      });
      await store.upsertUserProfile({
        walletAddress: account.contractId,
        ...(wordsOnly ? {} : { credentialId, publicKeyHex }),
        recoveryKey: recoveryKeyHex,
      });
      return c.json({ ...account, rpId: resolveRequestRpId(c) }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to deploy Passkey Smart Account" },
        500,
      );
    }
  });

  /** Find a wallet with the public key from its owner's 12 words. */
  router.get("/recovery/:key", async (c) => {
    const key = c.req.param("key");
    const contractId = RECOVERY_KEY.test(key) ? await store.findWalletByRecoveryKey(key) : null;
    return contractId
      ? c.json({ contractId })
      : c.json({ error: "There is no wallet for these 12 words" }, 404);
  });

  router.get("/account/:contractId/signers", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ error: "Passkey Smart Accounts require live Stellar Testnet mode" }, 400);
    }
    try {
      const signers = await relayer.listPasskeySigners(c.req.param("contractId"), seededSlugs);
      return c.json({ contractId: c.req.param("contractId"), signers });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to list passkey signers" },
        500,
      );
    }
  });

  router.post("/account/:contractId/signers/prepare-add", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ error: "Passkey Smart Accounts require live Stellar Testnet mode" }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as {
      signerId?: unknown;
      signerKind?: unknown;
      publicKeyHex?: unknown;
      label?: unknown;
    } | null;

    const signerId = typeof body?.signerId === "string" ? body.signerId.trim() : "";
    const signerKind = body?.signerKind === "ed25519" ? "ed25519" : "webauthn";
    const publicKeyHex = typeof body?.publicKeyHex === "string" ? body.publicKeyHex.trim() : "";
    const validKey =
      signerKind === "ed25519"
        ? /^[0-9a-f]{64}$/i.test(publicKeyHex)
        : /^04[0-9a-f]{128}$/i.test(publicKeyHex);
    if (!signerId || !validKey) {
      return c.json(
        {
          error:
            signerKind === "ed25519"
              ? "Valid signerId and 32-byte Ed25519 publicKeyHex required"
              : "Valid signerId and 65-byte uncompressed P-256 publicKeyHex (04...) required",
        },
        400,
      );
    }

    // Privacy-first: keep custom device names off-chain; store only generic opaque tag on-chain
    const onChainTag = signerKind === "ed25519" ? "recovery" : "passkey";
    try {
      const challenge = await relayer.preparePasskeyAddSigner({
        contractId: c.req.param("contractId"),
        signerId,
        signerKind,
        publicKeyHex,
        label: onChainTag,
        creatorSlugs: seededSlugs,
      });
      return c.json({ ...challenge, rpId: resolveRequestRpId(c) });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to prepare add_signer" },
        500,
      );
    }
  });

  router.post("/account/:contractId/signers/prepare-remove", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ error: "Passkey Smart Accounts require live Stellar Testnet mode" }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as { signerId?: unknown } | null;
    const signerId = typeof body?.signerId === "string" ? body.signerId.trim() : "";
    if (!signerId) {
      return c.json({ error: "signerId is required" }, 400);
    }
    try {
      const challenge = await relayer.preparePasskeyRemoveSigner({
        contractId: c.req.param("contractId"),
        signerId,
        creatorSlugs: seededSlugs,
      });
      return c.json({ ...challenge, rpId: resolveRequestRpId(c) });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to prepare remove_signer" },
        500,
      );
    }
  });

  router.post("/account/:contractId/signers/submit", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ error: "Passkey Smart Accounts require live Stellar Testnet mode" }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as {
      authEntryXdr?: unknown;
      signatureExpirationLedger?: unknown;
      webauthn?: {
        credentialId?: string;
        signatureBase64: string;
        authenticatorDataBase64: string;
        clientDataJsonBase64: string;
      };
      ed25519?: {
        signerId: string;
        signatureBase64: string;
      };
    } | null;

    const hasWebAuthn = Boolean(body?.webauthn?.signatureBase64);
    const hasEd25519 = Boolean(body?.ed25519?.signerId && body?.ed25519?.signatureBase64);
    if (
      typeof body?.authEntryXdr !== "string" ||
      typeof body?.signatureExpirationLedger !== "number" ||
      (!hasWebAuthn && !hasEd25519)
    ) {
      return c.json(
        {
          error:
            "authEntryXdr, signatureExpirationLedger, and webauthn or ed25519 recovery signature are required",
        },
        400,
      );
    }

    try {
      const result = await relayer.submitPasskeyManagementTx({
        contractId: c.req.param("contractId"),
        authEntryXdr: body.authEntryXdr,
        signatureExpirationLedger: body.signatureExpirationLedger,
        webauthn: hasWebAuthn ? body.webauthn : undefined,
        ed25519: hasEd25519 ? body.ed25519 : undefined,
        creatorSlugs: seededSlugs,
      });
      return c.json(result, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to submit passkey signer update" },
        500,
      );
    }
  });

  return router;
}
