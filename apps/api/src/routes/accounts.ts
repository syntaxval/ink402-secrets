import { createHash, createPublicKey, randomBytes, verify as verifyCrypto } from "node:crypto";
import { getStellarExplorerTxUrl, STELLAR_NETWORKS } from "@ink402/shared";
import {
  Account,
  Keypair,
  Networks,
  Operation,
  StrKey,
  type Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { Hono } from "hono";
import { resolveRequestRpId } from "../lib/rp-id.js";
import { endSession, issueSession, readSession } from "../lib/session.js";
import type { StellarTestnetRelayer } from "../stellar-testnet.js";
import type { Ink402Store, UserProfileRecord } from "../store.js";

const CHALLENGE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const HANDLE_REGEX = /^[a-z0-9_]{3,24}$/;

// Standard 26-byte SPKI DER prefix for uncompressed NIST P-256 (secp256r1) public keys
const P256_SPKI_PREFIX = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");

/** Challenges live in memory, so there is a limit on how many can be open. */
const MAX_OPEN_CHALLENGES = 10_000;

interface PendingChallenge {
  /** The website this challenge is for. */
  site: string;
  walletAddress: string;
  action: "signin" | "claim_handle";
  handle?: string;
  statement: string;
  expiresAtMs: number;
}

function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

function isValidStellarWallet(address: string): boolean {
  return StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address);
}

function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@/, "").toLowerCase();
}

function verifyWebAuthnAssertion(params: {
  publicKeyHex: string;
  site: string;
  challengeBytes: Buffer;
  signatureBase64: string;
  authenticatorDataBase64: string;
  clientDataJsonBase64: string;
}): boolean {
  const pubBytes = Buffer.from(params.publicKeyHex, "hex");
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) return false;

  const sigBytes = Buffer.from(params.signatureBase64, "base64");
  const authData = Buffer.from(params.authenticatorDataBase64, "base64");
  const clientData = Buffer.from(params.clientDataJsonBase64, "base64");
  if (sigBytes.length !== 64 || authData.length < 37) return false;

  // The first 32 bytes say which website the passkey was used on.
  const siteHash = createHash("sha256").update(params.site).digest();
  if (!authData.subarray(0, 32).equals(siteHash)) return false;

  // The person was there (0x01) and unlocked the device with a fingerprint, face or PIN (0x04).
  if (((authData[32] ?? 0) & 0x05) !== 0x05) return false;

  try {
    const client = JSON.parse(clientData.toString("utf8")) as {
      type?: unknown;
      challenge?: unknown;
    };
    if (
      client.type !== "webauthn.get" ||
      client.challenge !== params.challengeBytes.toString("base64url")
    ) {
      return false;
    }
  } catch {
    return false;
  }

  const clientDataHash = createHash("sha256").update(clientData).digest();
  const signedData = Buffer.concat([authData, clientDataHash]);
  const spkiDer = Buffer.concat([P256_SPKI_PREFIX, pubBytes]);
  const keyObj = createPublicKey({ key: spkiDer, format: "der", type: "spki" });

  return verifyCrypto("sha256", signedData, { key: keyObj, dsaEncoding: "ieee-p1363" }, sigBytes);
}

/**
 * Sign-in for G... wallets, in the style of SEP-10. The sequence number is 0, so Stellar can
 * never accept this transaction. A Ledger shows it on screen without blind signing. It names the
 * website, so a buyer can see when another site is asking them to sign in here.
 */
function buildSignInTransaction(
  walletAddress: string,
  challengeHex: string,
  site: string,
): Transaction {
  return new TransactionBuilder(new Account(walletAddress, "-1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: 1 },
  })
    .addOperation(
      Operation.manageData({
        name: `${site} sign in`.slice(0, 64),
        value: Buffer.from(challengeHex, "hex"),
      }),
    )
    .build();
}

function verifySignInTransaction(
  walletAddress: string,
  challengeHex: string,
  signedTransactionXdr: string,
  site: string,
): boolean {
  try {
    // Rebuild the expected transaction, and take only the signatures from the caller.
    const expectedHash = buildSignInTransaction(walletAddress, challengeHex, site).hash();
    const signed = TransactionBuilder.fromXDR(signedTransactionXdr, Networks.TESTNET);
    const keypair = Keypair.fromPublicKey(walletAddress);
    return signed.signatures.some((s) => keypair.verify(expectedHash, s.signature));
  } catch {
    return false;
  }
}

interface WebAuthnBody {
  credentialId?: string;
  signatureBase64: string;
  authenticatorDataBase64: string;
  clientDataJsonBase64: string;
}

function formatPublicProfile(profile: UserProfileRecord) {
  return {
    walletAddress: profile.walletAddress,
    handle: profile.handle,
    displayName: profile.displayName,
    bio: profile.bio,
    attestationStatus: profile.attestationStatus,
    anchorTxHash: profile.anchorTxHash,
    anchorExplorerUrl: profile.anchorTxHash
      ? getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, profile.anchorTxHash)
      : null,
    updatedAtIso: profile.updatedAtIso,
  };
}

export function createAccountsRouter(deps: {
  store: Ink402Store;
  relayer: StellarTestnetRelayer | null;
  mode: "live" | "simulated";
  seededSlugs: string[];
  ensureSeeded: () => Promise<void>;
}) {
  const { store, relayer, mode, seededSlugs, ensureSeeded } = deps;
  const router = new Hono();
  const challenges = new Map<string, PendingChallenge>();

  function pruneExpiredChallenges() {
    const now = Date.now();
    for (const [k, v] of challenges.entries()) {
      if (v.expiresAtMs <= now) challenges.delete(k);
    }
  }

  /**
   * The passkey's public key, from a source the caller can't influence. In live mode that is
   * the smart account itself, so a device removed on-chain can no longer sign in.
   */
  async function resolvePublicKeyHexForWallet(
    walletAddress: string,
    credentialId: string,
  ): Promise<string | null> {
    if (relayer) {
      const signers = await relayer.listPasskeySigners(walletAddress, seededSlugs);
      const match = signers.find((s) => s.kind === "webauthn" && s.signerId === credentialId);
      return match?.publicKeyHex ?? null;
    }
    const profile = await store.getUserProfileByWallet(walletAddress);
    return profile?.credentialId === credentialId ? profile.publicKeyHex : null;
  }

  /** Step 1: Request a one-time cryptographic challenge for Sign-In or Handle Attestation. */
  router.post("/challenge", async (c) => {
    await ensureSeeded();
    pruneExpiredChallenges();

    const body = (await c.req.json().catch(() => null)) as {
      walletAddress?: unknown;
      action?: unknown;
      handle?: unknown;
    } | null;

    const walletAddress = typeof body?.walletAddress === "string" ? body.walletAddress.trim() : "";
    const action = body?.action === "signin" ? "signin" : "claim_handle";
    if (!isValidStellarWallet(walletAddress)) {
      return c.json({ error: "Valid Stellar wallet address (C... or G...) is required" }, 400);
    }

    let normalizedHandle: string | undefined;
    if (action === "claim_handle") {
      normalizedHandle = typeof body?.handle === "string" ? normalizeHandle(body.handle) : "";
      if (!HANDLE_REGEX.test(normalizedHandle)) {
        return c.json(
          { error: "Handle must be 3–24 lowercase letters, numbers, or underscores" },
          400,
        );
      }
      const taken = await store.getUserProfileByHandle(normalizedHandle);
      if (taken && taken.walletAddress !== walletAddress) {
        return c.json({ error: `@${normalizedHandle} is already claimed by another wallet` }, 409);
      }
    }

    if (challenges.size >= MAX_OPEN_CHALLENGES) {
      return c.json({ error: "The server is busy. Please try again in a minute." }, 503);
    }
    const rpId = resolveRequestRpId(c);
    const nonce = randomBytes(16).toString("hex");
    const statement =
      action === "claim_handle"
        ? `ink402:claim:${rpId}:@${normalizedHandle}:${walletAddress}:${nonce}`
        : `ink402:signin:${rpId}:${walletAddress}:${nonce}`;
    const challengeHex = sha256Hex(statement);

    challenges.set(challengeHex, {
      site: rpId,
      walletAddress,
      action,
      handle: normalizedHandle,
      statement,
      expiresAtMs: Date.now() + CHALLENGE_TTL_MS,
    });

    if (action === "signin" && StrKey.isValidEd25519PublicKey(walletAddress)) {
      const transactionXdr = buildSignInTransaction(walletAddress, challengeHex, rpId).toXDR();
      return c.json({
        challengeHex,
        statement,
        rpId,
        transactionXdr,
        networkPassphrase: Networks.TESTNET,
      });
    }
    return c.json({ challengeHex, statement, rpId });
  });

  /** Step 2 of sign-in: check the signature and start a session. Free, and nothing goes on-chain. */
  router.post("/signin", async (c) => {
    await ensureSeeded();
    pruneExpiredChallenges();

    const body = (await c.req.json().catch(() => null)) as {
      walletAddress?: unknown;
      challengeHex?: unknown;
      signedTransactionXdr?: unknown;
      webauthn?: WebAuthnBody;
    } | null;
    const walletAddress = typeof body?.walletAddress === "string" ? body.walletAddress.trim() : "";
    const challengeHex = typeof body?.challengeHex === "string" ? body.challengeHex.trim() : "";

    const pending = challenges.get(challengeHex);
    if (!pending || pending.walletAddress !== walletAddress || pending.action !== "signin") {
      return c.json({ error: "Challenge expired or invalid. Please try again." }, 400);
    }
    challenges.delete(challengeHex);

    let verified = false;
    let credentialId: string | null = null;
    if (StrKey.isValidContract(walletAddress)) {
      if (!body?.webauthn?.signatureBase64 || !body.webauthn.credentialId) {
        return c.json({ error: "Passkey WebAuthn assertion is required for C... wallets" }, 400);
      }
      credentialId = body.webauthn.credentialId;
      const publicKeyHex = await resolvePublicKeyHexForWallet(walletAddress, credentialId);
      verified =
        publicKeyHex !== null &&
        verifyWebAuthnAssertion({
          publicKeyHex,
          site: pending.site,
          challengeBytes: Buffer.from(challengeHex, "hex"),
          signatureBase64: body.webauthn.signatureBase64,
          authenticatorDataBase64: body.webauthn.authenticatorDataBase64,
          clientDataJsonBase64: body.webauthn.clientDataJsonBase64,
        });
    } else if (typeof body?.signedTransactionXdr === "string") {
      verified = verifySignInTransaction(
        walletAddress,
        challengeHex,
        body.signedTransactionXdr,
        pending.site,
      );
    }

    if (!verified) {
      return c.json({ error: "Cryptographic signature verification failed" }, 401);
    }
    await issueSession(c, store, walletAddress, credentialId);
    return c.json({ authenticated: true, walletAddress });
  });

  /**
   * Step 2: Verify cryptographic signature (WebAuthn secp256r1 OR Stellar Ed25519),
   * claim @handle instantly in Postgres, set HttpOnly session cookie, and anchor on Stellar in the background!
   */
  router.post("/claim-handle", async (c) => {
    await ensureSeeded();
    pruneExpiredChallenges();

    const body = (await c.req.json().catch(() => null)) as {
      walletAddress?: unknown;
      handle?: unknown;
      displayName?: unknown;
      bio?: unknown;
      challengeHex?: unknown;
      webauthn?: WebAuthnBody;
      ed25519SignatureBase64?: unknown;
    } | null;

    const walletAddress = typeof body?.walletAddress === "string" ? body.walletAddress.trim() : "";
    const handle = typeof body?.handle === "string" ? normalizeHandle(body.handle) : "";
    const challengeHex = typeof body?.challengeHex === "string" ? body.challengeHex.trim() : "";

    if (!isValidStellarWallet(walletAddress) || !HANDLE_REGEX.test(handle) || !challengeHex) {
      return c.json({ error: "walletAddress, valid handle, and challengeHex are required" }, 400);
    }

    const pending = challenges.get(challengeHex);
    if (
      !pending ||
      pending.expiresAtMs <= Date.now() ||
      pending.walletAddress !== walletAddress ||
      pending.action !== "claim_handle" ||
      pending.handle !== handle
    ) {
      return c.json({ error: "Challenge expired or invalid. Please try again." }, 400);
    }
    challenges.delete(challengeHex);

    const taken = await store.getUserProfileByHandle(handle);
    if (taken && taken.walletAddress !== walletAddress) {
      return c.json({ error: `@${handle} is already claimed by another wallet` }, 409);
    }

    const challengeBytes = Buffer.from(challengeHex, "hex");
    let verified = false;
    let attestationSignature = "";
    let credentialId: string | null = null;
    let resolvedPubKeyHex: string | null = null;

    if (StrKey.isValidContract(walletAddress)) {
      if (!body?.webauthn?.signatureBase64 || !body.webauthn.credentialId) {
        return c.json({ error: "Passkey WebAuthn assertion is required for C... wallets" }, 400);
      }
      credentialId = body.webauthn.credentialId;
      resolvedPubKeyHex = await resolvePublicKeyHexForWallet(walletAddress, credentialId);
      if (!resolvedPubKeyHex) {
        return c.json(
          { error: "Could not resolve registered P-256 public key for this Passkey Smart Account" },
          400,
        );
      }
      verified = verifyWebAuthnAssertion({
        publicKeyHex: resolvedPubKeyHex,
        site: pending.site,
        challengeBytes,
        signatureBase64: body.webauthn.signatureBase64,
        authenticatorDataBase64: body.webauthn.authenticatorDataBase64,
        clientDataJsonBase64: body.webauthn.clientDataJsonBase64,
      });
      attestationSignature = body.webauthn.signatureBase64;
    } else if (StrKey.isValidEd25519PublicKey(walletAddress)) {
      const sigB64 =
        typeof body?.ed25519SignatureBase64 === "string" ? body.ed25519SignatureBase64.trim() : "";
      if (!sigB64) {
        return c.json({ error: "ed25519SignatureBase64 is required for G... wallets" }, 400);
      }
      try {
        const kp = Keypair.fromPublicKey(walletAddress);
        verified = kp.verify(challengeBytes, Buffer.from(sigB64, "base64"));
        attestationSignature = sigB64;
      } catch {
        verified = false;
      }
    }

    if (!verified) {
      return c.json({ error: "Cryptographic signature verification failed" }, 401);
    }

    const displayName =
      typeof body?.displayName === "string" && body.displayName.trim().length > 0
        ? body.displayName.trim().slice(0, 64)
        : `@${handle}`;
    const bio =
      typeof body?.bio === "string" && body.bio.trim().length > 0
        ? body.bio.trim().slice(0, 240)
        : null;

    // 1. Instant (~0.5s): persist cryptographically attested handle in Postgres
    const profile = await store.upsertUserProfile({
      walletAddress,
      handle,
      displayName,
      bio,
      credentialId,
      publicKeyHex: resolvedPubKeyHex,
      attestationMessage: pending.statement,
      attestationSignature,
      attestationStatus: "attested",
      anchorTxHash: null,
    });

    await issueSession(c, store, walletAddress, credentialId);

    // 2. Background (~5s): anchor handle commitment on Stellar Testnet with $0 gas
    if (mode === "live" && relayer) {
      void relayer
        .anchorHandleAttestation(handle, walletAddress, seededSlugs)
        .then(({ txHash }) => store.markProfileAnchored(walletAddress, txHash))
        .catch((err) => {
          console.warn(`[accounts] Background handle anchor failed for @${handle}:`, err);
        });
    }

    return c.json(
      {
        verified: true,
        anchoringInBackground: mode === "live" && Boolean(relayer),
        profile: formatPublicProfile(profile),
      },
      201,
    );
  });

  /** Read current authenticated profile from the session cookie. With ?wallet=, only that wallet's session counts. */
  router.get("/me", async (c) => {
    await ensureSeeded();
    const walletParam = c.req.query("wallet")?.trim();
    const session = await readSession(c, store);
    if (session && (!walletParam || walletParam === session.walletAddress)) {
      const profile = await store.getUserProfileByWallet(session.walletAddress);
      return c.json({
        authenticated: true,
        walletAddress: session.walletAddress,
        profile: profile ? formatPublicProfile(profile) : null,
      });
    }

    if (walletParam && isValidStellarWallet(walletParam)) {
      const profile = await store.getUserProfileByWallet(walletParam);
      return c.json({
        authenticated: false,
        walletAddress: walletParam,
        profile: profile ? formatPublicProfile(profile) : null,
      });
    }

    return c.json({ authenticated: false, walletAddress: null, profile: null });
  });

  /** Cygnus-style Bidirectional Resolver: @handle ↔ C.../G... wallet address! */
  router.get("/resolve/:query", async (c) => {
    await ensureSeeded();
    const raw = c.req.param("query").trim();
    if (!raw) return c.json({ found: false }, 400);

    const profile = isValidStellarWallet(raw)
      ? await store.getUserProfileByWallet(raw)
      : await store.getUserProfileByHandle(normalizeHandle(raw));

    if (!profile?.handle) {
      return c.json({ found: false }, 404);
    }

    return c.json({
      found: true,
      profile: formatPublicProfile(profile),
    });
  });

  /** Update optional profile metadata (displayName, bio) for the signed-in session. */
  router.patch("/profile", async (c) => {
    await ensureSeeded();
    const session = await readSession(c, store);
    if (!session) return c.json({ error: "Authentication required" }, 401);

    const body = (await c.req.json().catch(() => null)) as {
      displayName?: unknown;
      bio?: unknown;
    } | null;

    const updated = await store.upsertUserProfile({
      walletAddress: session.walletAddress,
      ...(typeof body?.displayName === "string"
        ? { displayName: body.displayName.trim().slice(0, 64) || null }
        : {}),
      ...(typeof body?.bio === "string" ? { bio: body.bio.trim().slice(0, 240) || null } : {}),
    });

    return c.json({ profile: formatPublicProfile(updated) });
  });

  router.post("/logout", async (c) => {
    await endSession(c, store);
    return c.json({ ok: true });
  });

  return router;
}
