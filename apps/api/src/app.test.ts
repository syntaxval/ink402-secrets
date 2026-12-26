import { createHash } from "node:crypto";
import { type PaymentRequiredChallenge, X402_HEADERS } from "@ink402/shared";
import { SessionKeySigner } from "@ink402/signers";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { buildAuthChallengeMessage, decodeHeaderJson, encodeHeaderJson } from "./x402.js";

describe("ink402 x402 API flow", () => {
  it("completes 402 challenge -> signed unlock -> entitlement reuse -> replay block -> autograph verify", async () => {
    const app = createApp({ mode: "simulated" });

    // 1. Provision an ephemeral Testnet demo wallet (5.00 USDC)
    const demoRes = await app.request("/api/demo/account", { method: "POST" });
    expect(demoRes.status).toBe(201);
    const demo = (await demoRes.json()) as {
      address: string;
      secretKey: string;
      balanceUsdc: string;
    };
    expect(demo.balanceUsdc).toBe("5.00");

    // 2. Request paywalled secret without payment -> 402
    const unpaidRes = await app.request("/api/items/banana-bread");
    expect(unpaidRes.status).toBe(402);
    const challengeHeader = unpaidRes.headers.get(X402_HEADERS.paymentRequired);
    expect(challengeHeader).toBeTruthy();

    const challenge = decodeHeaderJson(challengeHeader ?? "") as PaymentRequiredChallenge;
    const req = challenge.accepts[0];
    if (!req) throw new Error("Expected at least one payment requirement");
    expect(req.amountUsdc).toBe("0.10");

    // 3. Sign the x402 challenge with SessionKeySigner
    const signer = new SessionKeySigner(demo.secretKey);
    const nonce = "nonce-banana-bread-001";
    const expirationLedger = 1234567;
    const msg = buildAuthChallengeMessage({
      network: req.network,
      asset: req.asset,
      payTo: req.payTo,
      amount: req.amount,
      itemSlug: "banana-bread",
      payer: demo.address,
      nonce,
      expirationLedger,
    });
    const signed = await signer.signAuthEntryPayload(msg);
    const paymentHeader = encodeHeaderJson({
      x402Version: 2,
      scheme: "exact",
      network: req.network,
      payer: demo.address,
      nonce,
      expirationLedger,
      signature: signed.signatureBase64,
      authEntryHash: signed.authEntryHashHex,
      mode: "testnet_simulated",
    });

    // 4. Retry with PAYMENT-SIGNATURE -> 200 OK + Autograph + Entitlement
    const paidRes = await app.request("/api/items/banana-bread", {
      headers: { [X402_HEADERS.paymentSignature]: paymentHeader },
    });
    expect(paidRes.status).toBe(200);
    const entitlementToken = paidRes.headers.get(X402_HEADERS.entitlementToken);
    expect(entitlementToken).toBeTruthy();

    const unlocked = (await paidRes.json()) as {
      content: string;
      autograph: { autographId: string; txHash: string };
    };
    expect(unlocked.content).toContain("dark kitchen at 5 am");
    expect(unlocked.autograph.autographId).toHaveLength(16);

    // 5. Verify balance was deducted (5.00 - 0.10 = 4.90)
    const walletRes = await app.request(`/api/demo/account/${demo.address}`);
    const walletJson = (await walletRes.json()) as { balanceUsdc: string };
    expect(walletJson.balanceUsdc).toBe("4.90");

    // 6. Re-access with X-Entitlement-Token -> 200 OK without paying twice
    const reuseRes = await app.request("/api/items/banana-bread", {
      headers: { [X402_HEADERS.entitlementToken]: entitlementToken ?? "" },
    });
    expect(reuseRes.status).toBe(200);
    const reused = (await reuseRes.json()) as { reusedEntitlement: boolean };
    expect(reused.reusedEntitlement).toBe(true);

    // 7. Replaying the same payment nonce must be blocked with 409 Conflict
    const replayRes = await app.request("/api/items/banana-bread", {
      headers: { [X402_HEADERS.paymentSignature]: paymentHeader },
    });
    expect(replayRes.status).toBe(409);

    // 8. Public Autograph verification endpoint resolves to buyer & txHash
    const verifyRes = await app.request(`/api/autographs/${unlocked.autograph.autographId}`);
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as {
      verified: boolean;
      autograph: { buyerAddress: string; txHash: string };
    };
    expect(verified.verified).toBe(true);
    expect(verified.autograph.buyerAddress).toBe(demo.address);
  });

  it("publishes a secret without leaking it, or anything derived from it, before payment", async () => {
    const app = createApp({ mode: "simulated" });
    const secret = "I love banana bread";
    const form = new FormData();
    form.append("title", "Breakfast");
    form.append("summary", "Something about my mornings.");
    form.append("priceUsdc", "0.02");
    form.append("contentText", secret);

    const createRes = await app.request("/api/items", { method: "POST", body: form });
    expect(createRes.status).toBe(201);
    const createdText = await createRes.text();
    const { item } = JSON.parse(createdText) as {
      item: { slug: string; currentPriceUsdc: string };
    };
    expect(item.currentPriceUsdc).toBe("0.02");

    const paywallRes = await app.request(`/api/items/${item.slug}`);
    expect(paywallRes.status).toBe(402);

    const publicBodies = [
      createdText,
      await paywallRes.text(),
      ...(await Promise.all(
        ["/api/catalog", `/api/items/${item.slug}/preview`, "/api/studio/items", "/llms.txt"].map(
          async (path) => (await app.request(path)).text(),
        ),
      )),
    ];
    const secretHash = createHash("sha256").update(secret).digest("hex");
    for (const body of publicBodies) {
      expect(body).toContain(item.slug);
      expect(body).not.toContain(secret);
      expect(body).not.toContain(secretHash);
    }
  });

  it("rejects a secret with no public teaser", async () => {
    const app = createApp({ mode: "simulated" });
    const form = new FormData();
    form.append("title", "Breakfast");
    form.append("contentText", "I love banana bread");
    const res = await app.request("/api/items", { method: "POST", body: form });
    expect(res.status).toBe(400);
  });

  it("attests @handle cryptographically and resolves bidirectionally (@handle <-> wallet)", async () => {
    const app = createApp({ mode: "simulated" });
    const signer = new SessionKeySigner();
    const walletAddress = await signer.getAddress();

    // 1. Request one-time attestation challenge
    const chalRes = await app.request("/api/accounts/challenge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        walletAddress,
        action: "claim_handle",
        handle: "cygnus_dev",
      }),
    });
    expect(chalRes.status).toBe(200);
    const { challengeHex, statement } = (await chalRes.json()) as {
      challengeHex: string;
      statement: string;
    };

    // 2. Sign statement with Ed25519 key and claim @cygnus_dev
    const signed = await signer.signAuthEntryPayload(new TextEncoder().encode(statement));
    const claimRes = await app.request("/api/accounts/claim-handle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        walletAddress,
        handle: "cygnus_dev",
        displayName: "Cygnus Creator",
        email: "creator@example.com",
        challengeHex,
        ed25519SignatureBase64: signed.signatureBase64,
      }),
    });
    expect(claimRes.status).toBe(201);
    const claimed = (await claimRes.json()) as {
      verified: boolean;
      profile: { handle: string; walletAddress: string; attestationStatus: string };
    };
    expect(claimed.verified).toBe(true);
    expect(claimed.profile.handle).toBe("cygnus_dev");
    expect(claimed.profile.attestationStatus).toBe("attested");

    // 3. Bidirectional resolution: @handle -> wallet AND wallet -> @handle
    const byHandle = await app.request("/api/accounts/resolve/@cygnus_dev");
    expect(byHandle.status).toBe(200);
    const handleData = (await byHandle.json()) as {
      found: boolean;
      profile: { walletAddress: string };
    };
    expect(handleData.found).toBe(true);
    expect(handleData.profile.walletAddress).toBe(walletAddress);

    const byWallet = await app.request(`/api/accounts/resolve/${walletAddress}`);
    expect(byWallet.status).toBe(200);
    const walletData = (await byWallet.json()) as {
      found: boolean;
      profile: { handle: string };
    };
    expect(walletData.found).toBe(true);
    expect(walletData.profile.handle).toBe("cygnus_dev");

    // 4. Another wallet cannot steal @cygnus_dev
    const attacker = new SessionKeySigner();
    const attackerAddress = await attacker.getAddress();
    const stealRes = await app.request("/api/accounts/challenge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        walletAddress: attackerAddress,
        action: "claim_handle",
        handle: "cygnus_dev",
      }),
    });
    expect(stealRes.status).toBe(409);
  });
});
