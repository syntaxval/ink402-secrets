import { createHash, randomUUID } from "node:crypto";
import {
  atomicUnitsToUsdc,
  calculateCurrentPriceUsdc,
  getStellarExplorerTxUrl,
  type PaymentReceipt,
  PaymentSignaturePayloadSchema,
  PricingRuleSchema,
  STELLAR_NETWORKS,
  usdcToAtomicUnits,
  X402_HEADERS,
} from "@ink402/shared";
import { SessionKeySigner } from "@ink402/signers";
import { type Context, Hono } from "hono";
import { cors } from "hono/cors";
import { DEMO_CATALOG, type SeededCatalogItem } from "./catalog.js";
import { resolveRequestRpId } from "./lib/rp-id.js";
import { issueSession, readSession } from "./lib/session.js";
import { createAccountsRouter } from "./routes/accounts.js";
import { createForensicsRouter } from "./routes/forensics.js";
import { createLedgerRouter } from "./routes/ledger.js";
import { createPairingRouter } from "./routes/pairing.js";
import { createPasskeyRouter } from "./routes/passkey.js";
import { createStudioRouter } from "./routes/studio.js";
import { AlreadyBoughtError, StellarTestnetRelayer } from "./stellar-testnet.js";
import { type Ink402Store, MemoryStore, PostgresStore } from "./store.js";
import {
  type AutographRecord,
  buildPaymentRequiredChallenge,
  createEntitlementToken,
  type DemoWalletState,
  decodeHeaderJson,
  type EntitlementRecord,
  encodeHeaderJson,
  stampContentWithAutograph,
  verifyEntitlementToken,
  verifyPaymentHeaderAndSettle,
} from "./x402.js";

export interface CreateAppOptions {
  mode?: "live" | "simulated";
  store?: Ink402Store;
}

function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "item"}-${randomUUID().slice(0, 6)}`;
}

export function createApp(options: CreateAppOptions = {}) {
  const mode: "live" | "simulated" =
    options.mode ?? (process.env.INK402_MODE === "simulated" ? "simulated" : "live");

  const usePostgres = mode === "live" || process.env.INK402_SIM_PERSIST === "1";
  const store: Ink402Store =
    options.store ?? (usePostgres ? new PostgresStore() : new MemoryStore());

  const app = new Hono();
  const relayer = mode === "live" ? new StellarTestnetRelayer(store) : null;
  const seededSlugs = DEMO_CATALOG.map((i) => i.slug);

  // Used only in offline simulated unit tests
  const simUsedNonces = new Set<string>();
  const simDemoWallets = new Map<string, DemoWalletState>();

  let seededPromise: Promise<void> | null = null;
  function ensureSeeded() {
    if (!seededPromise) {
      seededPromise = store.seedDefaultsIfEmpty().catch((err) => {
        seededPromise = null;
        throw err;
      });
    }
    return seededPromise;
  }

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PATCH", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        X402_HEADERS.paymentSignature,
        X402_HEADERS.entitlementToken,
        X402_HEADERS.payerAddress,
        X402_HEADERS.tipUsdc,
        X402_HEADERS.signerKind,
      ],
      exposeHeaders: [
        X402_HEADERS.paymentRequired,
        X402_HEADERS.paymentResponse,
        X402_HEADERS.entitlementToken,
      ],
    }),
  );

  app.get("/health", (c) =>
    c.json({
      status: "ok",
      service: "ink402-api",
      mode,
      persistence: mode === "live" ? "postgresql" : "memory",
      network: STELLAR_NETWORKS.testnet,
    }),
  );

  const routeDeps = { store, relayer, mode, seededSlugs, ensureSeeded };

  app.route("/api/accounts", createAccountsRouter(routeDeps));
  app.route("/api/passkey/pairing", createPairingRouter());
  app.route("/api/passkey", createPasskeyRouter(routeDeps));
  app.route("/api", createLedgerRouter(routeDeps));
  app.route("/api", createStudioRouter({ store, ensureSeeded }));
  app.route("/api", createForensicsRouter({ store, ensureSeeded }));

  app.get("/api/splitter", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ active: false, mode });
    }
    try {
      const splitter = await relayer.getSplitterInfo(seededSlugs);
      if (!splitter) {
        return c.json({ active: false, mode });
      }
      return c.json({ active: true, mode, splitter });
    } catch (err) {
      return c.json(
        {
          active: false,
          mode,
          error: err instanceof Error ? err.message : "Failed to read splitter state",
        },
        503,
      );
    }
  });

  app.post("/api/demo/account", async (c) => {
    await ensureSeeded();
    const fresh = c.req.query("fresh") === "true";

    if (mode === "live" && relayer) {
      const liveAccount = await relayer.getOrCreateDemoBuyer(seededSlugs, {
        fresh,
        initialUsdc: "500.00",
      });
      return c.json(
        {
          address: liveAccount.address,
          secretKey: liveAccount.secretKey,
          balanceUsdc: liveAccount.balanceUsdc,
          network: STELLAR_NETWORKS.testnet,
          fundedBy: "friendbot_plus_treasury" as const,
          reused: liveAccount.reused,
          creationTxHash: liveAccount.creationTxHash || undefined,
          creationExplorerUrl: liveAccount.creationTxHash
            ? getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, liveAccount.creationTxHash)
            : undefined,
        },
        liveAccount.reused ? 200 : 201,
      );
    }

    const signer = new SessionKeySigner();
    const address = await signer.getAddress();
    const initialBalance = BigInt(usdcToAtomicUnits("5.00"));
    simDemoWallets.set(address, {
      address,
      balanceAtomic: initialBalance,
      createdAtIso: new Date().toISOString(),
    });

    return c.json(
      {
        address,
        secretKey: signer.getSecretKey(),
        balanceUsdc: atomicUnitsToUsdc(initialBalance),
        network: STELLAR_NETWORKS.testnet,
        fundedBy: "demo_sandbox" as const,
      },
      201,
    );
  });

  app.get("/api/demo/account/:address", async (c) => {
    await ensureSeeded();
    const address = c.req.param("address");

    if (mode === "live" && relayer) {
      try {
        const balanceUsdc = await relayer.getUsdcBalance(address, seededSlugs);
        return c.json({
          address,
          balanceUsdc,
          network: STELLAR_NETWORKS.testnet,
        });
      } catch {
        return c.json({ error: "Demo wallet not found on Stellar Testnet" }, 404);
      }
    }

    let wallet = simDemoWallets.get(address);
    if (!wallet && process.env.INK402_SIM_PERSIST === "1") {
      // Auto-provision a $500 simulated balance for any existing Passkey or Demo address in `pnpm dev:sim`
      const provisioned: DemoWalletState = {
        address,
        balanceAtomic: BigInt(usdcToAtomicUnits("500.00")),
        createdAtIso: new Date().toISOString(),
      };
      simDemoWallets.set(address, provisioned);
      wallet = provisioned;
    }
    if (!wallet) {
      return c.json({ error: "Demo wallet not found" }, 404);
    }

    return c.json({
      address: wallet.address,
      balanceUsdc: atomicUnitsToUsdc(wallet.balanceAtomic),
      network: STELLAR_NETWORKS.testnet,
    });
  });

  app.get("/llms.txt", async (c) => {
    await ensureSeeded();
    const allItems = await store.listItems();
    const lines = [
      "# ink402: secrets for sale, paid with HTTP 402 on Stellar",
      "",
      "> Machine-readable discovery index for AI agents and MCP clients.",
      "> Paywall protocol: HTTP 402 Payment Required (x402 v2) settled on Stellar / Soroban in USDC.",
      "",
      "## Endpoints",
      "- `GET /api/catalog?q=<query>` — Search sealed secrets by their public teaser",
      "- `GET /api/items/:slug/preview` — Public teaser and USDC price",
      "- `GET /api/items/:slug` — The secret itself (pass `X-Payer-Address` + `X-Signer-Kind: agent-vault` for Ledger-governed BudgetVault spending)",
      "- `POST /api/entitlements/recover` — Read a secret you already bought again, by signing with the wallet that paid",
      "- `GET /api/budget/:agentAddress` — Check live on-chain Soroban BudgetVault caps & remaining USDC",
      "- `GET /api/splitter` — Inspect live on-chain Ink402Splitter fee & hard 5% cap",
      "",
      "## Sealed secrets",
      ...allItems.map(
        (item) =>
          `- **${item.slug}** (${calculateCurrentPriceUsdc(item.pricing)} USDC): ${item.title} — ${item.summary}`,
      ),
      "",
    ];
    return c.text(lines.join("\n"));
  });

  app.get("/api/catalog", async (c) => {
    await ensureSeeded();
    // What a wallet bought is private, so `buyer` only works with that wallet's own session.
    const buyer = c.req.query("buyer");
    const sessionWallet = (await readSession(c, store))?.walletAddress;
    const provenBuyer = !buyer || buyer === sessionWallet ? sessionWallet : undefined;
    c.header("Cache-Control", "private, no-store");
    const q = c.req.query("q")?.trim().toLowerCase();
    const unlockedSet = new Set(provenBuyer ? await store.listUnlockedSlugs(provenBuyer) : []);
    // Include archived items ONLY for buyers who already own a lifetime license to them
    const [rawItems, attestedProfiles] = await Promise.all([
      store.listItems({ includeArchived: unlockedSet.size > 0 }),
      store.listAttestedProfiles(),
    ]);
    const visibleItems = rawItems.filter((item) => !item.archived || unlockedSet.has(item.slug));
    const filtered = q
      ? visibleItems.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.summary.toLowerCase().includes(q) ||
            item.slug.toLowerCase().includes(q) ||
            item.kind.toLowerCase().includes(q) ||
            item.creatorName.toLowerCase().includes(q) ||
            (attestedProfiles[item.creatorAddress]?.handle?.toLowerCase().includes(q) ?? false),
        )
      : visibleItems;

    const items = filtered.map((item) => {
      const creatorProfile = attestedProfiles[item.creatorAddress];
      return {
        id: item.id,
        slug: item.slug,
        title: item.title,
        creatorName: item.creatorName,
        creatorAddress: item.creatorAddress,
        ...(creatorProfile?.handle
          ? {
              creatorHandle: creatorProfile.handle,
              creatorAttestationStatus: creatorProfile.attestationStatus,
              ...(creatorProfile.anchorTxHash
                ? {
                    creatorAnchorExplorerUrl: getStellarExplorerTxUrl(
                      STELLAR_NETWORKS.testnet,
                      creatorProfile.anchorTxHash,
                    ),
                  }
                : {}),
            }
          : {}),
        kind: item.kind,
        accessMode: item.accessMode,
        pricing: item.pricing,
        currentPriceUsdc: calculateCurrentPriceUsdc(item.pricing),
        summary: item.summary,
        previewPayload: item.previewPayload,
        autographTier: item.autographTier,
        unlocked: item.accessMode === "unlock_once" && unlockedSet.has(item.slug),
      };
    });

    return c.json({ items, mode });
  });

  /**
   * Publish a secret at a fixed price. Text only: there are no uploads.
   * The payout address is the signed-in wallet, never a form field.
   * `summary` is the author's public teaser. Nothing public is ever derived from the secret.
   */
  app.post("/api/items", async (c) => {
    await ensureSeeded();
    const session = await readSession(c, store);
    if (!session) {
      return c.json({ error: "Sign in with your wallet to sell a secret" }, 401);
    }
    const creatorAddress = session.walletAddress;
    const body = await c.req.parseBody();

    const title = typeof body.title === "string" ? body.title.trim() : "";
    const creatorName =
      typeof body.creatorName === "string" && body.creatorName.trim()
        ? body.creatorName.trim()
        : "Anonymous";
    const summary = typeof body.summary === "string" ? body.summary.trim() : "";
    const priceUsdc = typeof body.priceUsdc === "string" ? body.priceUsdc.trim() : "0.25";

    if (!title || !summary) {
      return c.json({ error: "Title and public teaser are required" }, 400);
    }

    const parsedPricing = PricingRuleSchema.safeParse({ type: "fixed", priceUsdc });
    if (!parsedPricing.success) {
      return c.json({ error: `Invalid price: ${parsedPricing.error.issues[0]?.message}` }, 400);
    }
    const pricing = parsedPricing.data;

    const slug = slugify(title);
    const currentPrice = calculateCurrentPriceUsdc(pricing);
    const secret = typeof body.contentText === "string" ? body.contentText.trim() : "";
    if (!secret) {
      return c.json({ error: "The secret can't be empty" }, 400);
    }

    const newItem: SeededCatalogItem = {
      id: `item-${slug}`,
      slug,
      title,
      creatorName,
      creatorAddress,
      kind: "secret",
      accessMode: "unlock_once",
      pricing,
      summary,
      mimeType: "text/plain",
      autographTier: "metadata",
      previewPayload: {},
      fullContent: secret,
      originalSha256: createHash("sha256").update(secret).digest("hex"),
    };

    if (relayer && !(await relayer.canReceiveUsdc(creatorAddress, seededSlugs))) {
      return c.json(
        { error: "This wallet can't receive USDC yet. Use a Touch ID account, or enable USDC." },
        400,
      );
    }

    await store.createItem(newItem);

    return c.json(
      {
        item: {
          id: newItem.id,
          slug: newItem.slug,
          title: newItem.title,
          creatorName: newItem.creatorName,
          creatorAddress: newItem.creatorAddress,
          kind: newItem.kind,
          accessMode: newItem.accessMode,
          pricing: newItem.pricing,
          currentPriceUsdc: currentPrice,
          summary: newItem.summary,
          previewPayload: newItem.previewPayload,
          autographTier: newItem.autographTier,
          unlocked: false,
        },
      },
      201,
    );
  });

  app.get("/api/items/:slug/preview", async (c) => {
    await ensureSeeded();
    const item = await store.getItemBySlug(c.req.param("slug"));
    if (!item) {
      return c.json({ error: "Item not found" }, 404);
    }
    return c.json({
      id: item.id,
      slug: item.slug,
      title: item.title,
      creatorName: item.creatorName,
      creatorAddress: item.creatorAddress,
      kind: item.kind,
      accessMode: item.accessMode,
      pricing: item.pricing,
      currentPriceUsdc: calculateCurrentPriceUsdc(item.pricing),
      summary: item.summary,
      previewPayload: item.previewPayload,
      autographTier: item.autographTier,
    });
  });

  /** Only call this for a buyer who has proven control of the wallet. */
  async function sendOwnedCopy(
    c: Context,
    item: SeededCatalogItem,
    record: EntitlementRecord,
    entitlementToken?: string,
  ) {
    const { stampedContent } = stampContentWithAutograph(
      item,
      record.buyerAddress,
      record.txHash,
      record.autographId,
    );
    return c.json({
      item: {
        slug: item.slug,
        title: item.title,
        kind: item.kind,
        mimeType: item.mimeType,
        accessMode: item.accessMode,
      },
      content: stampedContent,
      reusedEntitlement: true,
      autograph: await store.getAutograph(record.autographId),
      entitlementToken,
    });
  }

  /** The buyer signed a payment for something they own. Give them the copy and take no money. */
  async function sendCopyInsteadOfCharging(c: Context, item: SeededCatalogItem, payer: string) {
    const record = await store.getEntitlement(item.slug, payer);
    if (!record) throw new Error("Purchase record disappeared");
    await startBuyerSession(c, payer);
    const entitlementToken = createEntitlementToken(item.slug, payer);
    c.header(X402_HEADERS.entitlementToken, entitlementToken);
    c.header("Cache-Control", "private, no-store");
    return sendOwnedCopy(c, item, record, entitlementToken);
  }

  /** A verified payment proves the wallet, so buyers see their library without signing again. */
  async function startBuyerSession(c: Context, payer: string) {
    // Simulated passkey payments carry no real signature, so they prove nothing.
    if (mode === "simulated" && payer.startsWith("C")) return;
    await issueSession(c, store, payer, null);
  }

  app.get("/api/items/:slug", async (c) => {
    await ensureSeeded();
    const item = await store.getItemBySlug(c.req.param("slug"));
    if (!item) {
      return c.json({ error: "Item not found" }, 404);
    }

    // 1. Buyers read their copy again with an entitlement token or a signed-in wallet.
    // X-Payer-Address alone proves nothing: buyer addresses are public on Stellar.
    const payerHeader = c.req.header(X402_HEADERS.payerAddress);
    const paymentHeader = c.req.header(X402_HEADERS.paymentSignature);
    if (item.accessMode === "unlock_once" && !paymentHeader) {
      const token = verifyEntitlementToken(c.req.header(X402_HEADERS.entitlementToken) ?? "");
      const tokenBuyer = token?.itemSlug === item.slug ? token.buyerAddress : undefined;
      const sessionBuyer = (await readSession(c, store))?.walletAddress;
      const provenBuyer = [tokenBuyer, sessionBuyer].find(
        (buyer) => buyer && (!payerHeader || buyer === payerHeader),
      );

      const record = provenBuyer ? await store.getEntitlement(item.slug, provenBuyer) : null;
      if (record) {
        const etag = `"ink402-${record.autographId}"`;
        c.header("ETag", etag);
        // The browser must ask again each time, so a signed-out browser can't reuse its cache.
        c.header("Cache-Control", "private, no-cache");
        c.header("Vary", `Cookie, ${X402_HEADERS.payerAddress}, ${X402_HEADERS.entitlementToken}`);
        if (c.req.header("if-none-match") === etag) {
          return c.body(null, 304);
        }
        return sendOwnedCopy(c, item, record);
      }
      // Unproven buyers get the same 402 as everyone else, so the answer reveals nothing.
      // If they sign a payment, they get their copy and aren't charged again.
    }

    // Block brand-new unpaid purchases on unpublished/archived drops while keeping existing buyers' access above
    if (item.archived) {
      return c.json(
        { error: "This drop has been unpublished by the creator and is no longer for sale." },
        410,
      );
    }

    // 2. No payment signature yet -> return HTTP 402 Payment Required + PAYMENT-REQUIRED header
    if (!paymentHeader) {
      const challenge = buildPaymentRequiredChallenge(item, c.req.url);
      const accept = challenge.accepts[0];

      const rawTip = c.req.header(X402_HEADERS.tipUsdc)?.trim();
      const tipUsdc = rawTip && /^\d+(\.\d{1,7})?$/.test(rawTip) ? rawTip : "0.00";

      if (mode === "live" && relayer && accept) {
        const payerAddress = c.req.header(X402_HEADERS.payerAddress);
        const signerKind = c.req.header(X402_HEADERS.signerKind);
        accept.extra.mode = "testnet_live";
        accept.extra.tipUsdc = tipUsdc;
        if (payerAddress?.startsWith("C")) {
          const built = await relayer.buildPasskeyAuthChallenge({
            smartAccountAddress: payerAddress,
            creatorSlug: item.slug,
            amountUsdc: accept.amountUsdc,
            tipUsdc,
            creatorSlugs: seededSlugs,
          });
          accept.payTo = built.payTo;
          accept.asset = built.assetContractId;
          accept.extra.authScheme = "soroban_passkey_auth";
          accept.extra.authEntryXdr = built.authEntryXdr;
          accept.extra.authEntryHashHex = built.authEntryHashHex;
          accept.extra.signatureExpirationLedger = built.signatureExpirationLedger;
          accept.extra.rpId = resolveRequestRpId(c);
          accept.extra.splitterContractId = built.splitterContractId;
          accept.extra.treasuryAddress = built.treasuryAddress;
          accept.extra.feeBps = built.feeBps;
          accept.extra.creatorAmountUsdc = built.creatorAmountUsdc;
          accept.extra.feeAmountUsdc = built.feeAmountUsdc;
        } else if (payerAddress && signerKind === "agent-vault") {
          const built = await relayer.buildAgentVaultSpendTx({
            agentAddress: payerAddress,
            creatorSlug: item.slug,
            amountUsdc: accept.amountUsdc,
            tipUsdc,
            creatorSlugs: seededSlugs,
          });
          accept.payTo = built.payTo;
          accept.asset = built.assetContractId;
          accept.extra.authScheme = "feebump_tx";
          accept.extra.networkPassphrase = built.networkPassphrase;
          accept.extra.budgetVaultContractId = built.budgetVaultContractId;
          accept.extra.splitterContractId = built.budgetVaultContractId;
          accept.extra.treasuryAddress = built.treasuryAddress;
          accept.extra.feeBps = built.feeBps;
          accept.extra.creatorAmountUsdc = built.creatorAmountUsdc;
          accept.extra.feeAmountUsdc = built.feeAmountUsdc;
          if (built.escalationReason) {
            accept.extra.escalationReason = built.escalationReason;
          } else if (built.innerTxXdr) {
            accept.extra.unsignedTransactionXdr = built.innerTxXdr;
          }
        } else if (payerAddress) {
          const built = await relayer.buildGaslessPaymentTxXdr({
            buyerAddress: payerAddress,
            creatorSlug: item.slug,
            amountUsdc: accept.amountUsdc,
            tipUsdc,
            clearSignOnly: signerKind === "ledger-clear",
            creatorSlugs: seededSlugs,
          });
          accept.payTo = built.payTo;
          accept.asset = built.splitterContractId
            ? built.assetContractId
            : `${built.assetCode}:${built.assetIssuer}`;
          accept.extra.authScheme = "feebump_tx";
          accept.extra.unsignedTransactionXdr = built.innerTxXdr;
          accept.extra.networkPassphrase = built.networkPassphrase;
          if (built.splitterContractId) {
            accept.extra.splitterContractId = built.splitterContractId;
            accept.extra.treasuryAddress = built.treasuryAddress;
            accept.extra.feeBps = built.feeBps;
            accept.extra.creatorAmountUsdc = built.creatorAmountUsdc;
            accept.extra.feeAmountUsdc = built.feeAmountUsdc;
          }
        }
      } else if (accept) {
        accept.extra.mode = "testnet_simulated";
      }

      c.header(X402_HEADERS.paymentRequired, encodeHeaderJson(challenge));
      return c.json({ error: "Payment Required", challenge }, 402);
    }

    // 3. Live Stellar Testnet Gasless Fee-Bump Settlement (~5s real on-chain finality!)
    if (mode === "live" && relayer) {
      let parsedJson: unknown;
      try {
        parsedJson = decodeHeaderJson(paymentHeader);
      } catch {
        return c.json({ error: "Malformed base64 PAYMENT-SIGNATURE header" }, 400);
      }

      const parsed = PaymentSignaturePayloadSchema.safeParse(parsedJson);
      if (!parsed.success) {
        return c.json(
          { error: `Invalid PAYMENT-SIGNATURE: ${parsed.error.issues[0]?.message ?? "invalid"}` },
          400,
        );
      }

      const payload = parsed.data;
      if (await store.hasNonce(payload.nonce)) {
        return c.json({ error: "Payment nonce already settled (replay blocked)" }, 409);
      }
      const expectedAmountUsdc = calculateCurrentPriceUsdc(item.pricing);

      let settled: Awaited<ReturnType<StellarTestnetRelayer["settleGaslessPaymentXdr"]>>;
      try {
        if (payload.authEntryXdr && payload.webauthn && payload.payer.startsWith("C")) {
          settled = await relayer.settlePasskeyPayment({
            authEntryXdr: payload.authEntryXdr,
            webauthn: payload.webauthn,
            smartAccountAddress: payload.payer,
            creatorSlug: item.slug,
            expectedAmountUsdc,
            signatureExpirationLedger: payload.expirationLedger,
            creatorSlugs: seededSlugs,
          });
        } else if (payload.signedTransactionXdr) {
          settled = await relayer.settleGaslessPaymentXdr({
            signedInnerTxXdr: payload.signedTransactionXdr,
            creatorSlug: item.slug,
            expectedAmountUsdc,
            creatorSlugs: seededSlugs,
          });
        } else {
          return c.json(
            {
              error:
                "Missing signedTransactionXdr or WebAuthn passkey authEntryXdr for live Testnet settlement",
            },
            400,
          );
        }
      } catch (err) {
        if (err instanceof AlreadyBoughtError) return sendCopyInsteadOfCharging(c, item, err.payer);
        const msg = err instanceof Error ? err.message : "Stellar Testnet settlement failed";
        return c.json({ error: msg }, 402);
      }

      const { stampedContent, autographId, autographedSha256 } = stampContentWithAutograph(
        item,
        settled.payer,
        settled.txHash,
      );

      const settledAtIso = new Date().toISOString();
      const autograph: AutographRecord = {
        autographId,
        itemSlug: item.slug,
        creatorAddress: settled.payTo,
        buyerAddress: settled.payer,
        txHash: settled.txHash,
        originalSha256: item.originalSha256,
        autographedSha256,
        tier: item.autographTier,
        settledAtIso,
      };
      await store.saveAutograph(autograph);

      await store.saveEntitlement({
        itemSlug: item.slug,
        buyerAddress: settled.payer,
        txHash: settled.txHash,
        nonce: payload.nonce,
        amountUsdc: settled.amountUsdc,
        autographId,
        grantedAtIso: settledAtIso,
      });

      const receipt: PaymentReceipt = {
        success: true,
        network: STELLAR_NETWORKS.testnet,
        txHash: settled.txHash,
        explorerUrl: getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, settled.txHash),
        payer: settled.payer,
        payTo: settled.payTo,
        amountUsdc: settled.amountUsdc,
        settledAtIso,
        settlementMs: settled.settlementMs,
        mode: "testnet_live",
        split: settled.split,
        autograph: {
          autographId,
          originalSha256: item.originalSha256,
          autographedSha256,
          tier: item.autographTier,
        },
      };

      let entitlementToken: string | undefined;
      if (item.accessMode === "unlock_once") {
        entitlementToken = createEntitlementToken(item.slug, settled.payer);
        await startBuyerSession(c, settled.payer);
        c.header(X402_HEADERS.entitlementToken, entitlementToken);
      }

      c.header(X402_HEADERS.paymentResponse, encodeHeaderJson(receipt));

      return c.json({
        item: {
          slug: item.slug,
          title: item.title,
          kind: item.kind,
          mimeType: item.mimeType,
          accessMode: item.accessMode,
        },
        content: stampedContent,
        reusedEntitlement: false,
        receipt,
        autograph,
        entitlementToken,
      });
    }

    // 4. Simulated offline sandbox mode (used in fast Vitest unit tests & `pnpm dev:sim` UI harness)
    const result = await verifyPaymentHeaderAndSettle({
      rawPaymentHeader: paymentHeader,
      item,
      usedNonces: simUsedNonces,
      demoWallets: simDemoWallets,
      isAlreadyBought: async (payer) => (await store.getEntitlement(item.slug, payer)) !== null,
    });

    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    if ("alreadyBoughtBy" in result) {
      return sendCopyInsteadOfCharging(c, item, result.alreadyBoughtBy);
    }

    const simSettleMs = Math.max(
      0,
      Number.parseInt(process.env.INK402_SIM_SETTLE_MS ?? "0", 10) || 0,
    );

    if (simSettleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, simSettleMs));
    }

    await store.saveAutograph(result.autograph);

    let entitlementToken: string | undefined;
    if (item.accessMode === "unlock_once") {
      await store.saveEntitlement({
        itemSlug: item.slug,
        buyerAddress: result.receipt.payer,
        txHash: result.receipt.txHash,
        nonce: result.autograph.autographId,
        amountUsdc: result.receipt.amountUsdc,
        autographId: result.autograph.autographId,
        grantedAtIso: result.receipt.settledAtIso,
      });
      entitlementToken = createEntitlementToken(item.slug, result.receipt.payer);
      await startBuyerSession(c, result.receipt.payer);
      c.header(X402_HEADERS.entitlementToken, entitlementToken);
    }

    const finalSimReceipt =
      simSettleMs > 0 ? { ...result.receipt, settlementMs: simSettleMs } : result.receipt;
    c.header(X402_HEADERS.paymentResponse, encodeHeaderJson(finalSimReceipt));

    return c.json({
      item: {
        slug: item.slug,
        title: item.title,
        kind: item.kind,
        mimeType: item.mimeType,
        accessMode: item.accessMode,
      },
      content: result.stampedContent,
      reusedEntitlement: false,
      receipt: finalSimReceipt,
      autograph: result.autograph,
      entitlementToken,
    });
  });

  app.onError((err, c) => {
    console.error("[ink402-api] Unhandled error:", err);
    return c.json({ error: err.message || "Internal Server Error" }, 500);
  });

  return app;
}
