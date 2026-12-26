import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { type PaymentRequiredChallenge, X402_HEADERS } from "@ink402/shared";
import { SessionKeySigner } from "@ink402/signers";
import { StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { MemoryStore } from "./store.js";
import { buildAuthChallengeMessage, decodeHeaderJson, encodeHeaderJson } from "./x402.js";

type App = ReturnType<typeof createApp>;

const JSON_HEADERS = { "Content-Type": "application/json" };

async function requestSignIn(app: App, walletAddress: string) {
  const res = await app.request("/api/accounts/challenge", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ walletAddress, action: "signin" }),
  });
  return (await res.json()) as {
    challengeHex: string;
    transactionXdr: string;
    networkPassphrase: string;
  };
}

/** Sign `challenge` with `signer` and try to sign in as `walletAddress`. */
async function submitSignIn(
  app: App,
  walletAddress: string,
  signer: SessionKeySigner,
  challenge: Awaited<ReturnType<typeof requestSignIn>>,
) {
  return app.request("/api/accounts/signin", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      walletAddress,
      challengeHex: challenge.challengeHex,
      signedTransactionXdr: await signer.signTransactionXdr(
        challenge.transactionXdr,
        challenge.networkPassphrase,
      ),
    }),
  });
}

async function signIn(app: App, signer: SessionKeySigner): Promise<string> {
  const address = await signer.getAddress();
  const res = await submitSignIn(app, address, signer, await requestSignIn(app, address));
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")?.split(";")[0] ?? "";
}

/** Post a secret and pay its posting fee. Returns the answer to the first step. */
async function publish(app: App, cookie: string, fields: Record<string, string> = {}) {
  const res = await draft(app, cookie, fields);
  if (res.status === 201) {
    const { item } = (await res.clone().json()) as { item: { slug: string } };
    expect((await payPostingFee(app, cookie, item.slug)).status).toBe(200);
  }
  return res;
}

async function payPostingFee(app: App, cookie: string, slug: string) {
  return pay(app, `/api/items/${slug}/publish`, slug, new SessionKeySigner(), {
    method: "POST",
    headers: { Cookie: cookie },
  });
}

async function draft(app: App, cookie: string, fields: Record<string, string> = {}) {
  const form = new FormData();
  const values = {
    title: "Breakfast",
    summary: "Something about my mornings.",
    priceUsdc: "0.02",
    contentText: "I love banana bread",
    ...fields,
  };
  for (const [key, value] of Object.entries(values)) form.append(key, value);
  return app.request("/api/items", { method: "POST", headers: { Cookie: cookie }, body: form });
}

const buy = (app: App, slug: string, signer: SessionKeySigner) =>
  pay(app, `/api/items/${slug}`, slug, signer);

async function pay(
  app: App,
  url: string,
  slug: string,
  signer: SessionKeySigner,
  request: { method?: string; headers?: Record<string, string> } = {},
) {
  const payer = await signer.getAddress();
  const unpaid = await app.request(url, request);
  const challenge = decodeHeaderJson(
    unpaid.headers.get(X402_HEADERS.paymentRequired) ?? "",
  ) as PaymentRequiredChallenge;
  const req = challenge.accepts[0];
  if (!req) throw new Error("Expected a payment requirement");
  const nonce = `nonce-${randomUUID()}`;
  const signed = await signer.signAuthEntryPayload(
    buildAuthChallengeMessage({ ...req, itemSlug: slug, payer, nonce, expirationLedger: 1 }),
  );
  return app.request(url, {
    ...request,
    headers: {
      ...request.headers,
      [X402_HEADERS.paymentSignature]: encodeHeaderJson({
        x402Version: 2,
        scheme: "exact",
        network: req.network,
        payer,
        nonce,
        expirationLedger: 1,
        signature: signed.signatureBase64,
        authEntryHash: signed.authEntryHashHex,
        mode: "testnet_simulated",
      }),
    },
  });
}

describe("the posting fee", () => {
  it("keeps a secret hidden until its author has paid", async () => {
    const app = createApp({ mode: "simulated" });
    const cookie = await signIn(app, new SessionKeySigner());
    const res = await draft(app, cookie, { title: "Unpaid draft" });
    const { item, postingFeeUsdc } = (await res.json()) as {
      item: { slug: string };
      postingFeeUsdc: string;
    };
    expect(postingFeeUsdc).toBe("0.02");

    const catalog = async () => (await app.request("/api/catalog")).text();
    expect(await catalog()).not.toContain("Unpaid draft");
    for (const path of ["", "/preview"]) {
      expect((await app.request(`/api/items/${item.slug}${path}`)).status).toBe(404);
    }
    const publishUrl = `/api/items/${item.slug}/publish`;
    const stranger = await signIn(app, new SessionKeySigner());
    for (const Cookie of ["", stranger]) {
      const res = await app.request(publishUrl, { method: "POST", headers: { Cookie } });
      expect(res.status).toBe(404);
    }

    const asked = await app.request(publishUrl, { method: "POST", headers: { Cookie: cookie } });
    expect(asked.status).toBe(402);
    expect(await asked.text()).toContain('"amountUsdc":"0.02"');
    expect(await catalog()).not.toContain("Unpaid draft");

    expect((await payPostingFee(app, cookie, item.slug)).status).toBe(200);
    expect(await catalog()).toContain("Unpaid draft");
    // Asking again doesn't charge again.
    const again = await app.request(publishUrl, { method: "POST", headers: { Cookie: cookie } });
    expect(again.status).toBe(200);
  });
});

describe("wallet proof", () => {
  it("shows a bought secret again only to the wallet that bought it", async () => {
    const app = createApp({ mode: "simulated" });
    const buyer = new SessionKeySigner();
    const buyerAddress = await buyer.getAddress();
    expect((await buy(app, "banana-bread", buyer)).status).toBe(200);

    const read = (headers: Record<string, string>) =>
      app.request("/api/items/banana-bread", { headers });

    // The buyer's public address is not proof, with or without someone else's session.
    // The answer must match the one for a wallet that never bought anything.
    const strangerCookie = await signIn(app, new SessionKeySigner());
    const neverBought = await new SessionKeySigner().getAddress();
    for (const cookie of ["", strangerCookie]) {
      const [res, control] = await Promise.all(
        [buyerAddress, neverBought].map((payer) =>
          read({ Cookie: cookie, [X402_HEADERS.payerAddress]: payer }),
        ),
      );
      expect(res?.status).toBe(402);
      expect(await res?.text()).toBe(await control?.text());
    }

    const buyerCookie = await signIn(app, buyer);
    const res = await read({ Cookie: buyerCookie, [X402_HEADERS.payerAddress]: buyerAddress });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("dark kitchen");

    await app.request("/api/accounts/logout", {
      method: "POST",
      headers: { Cookie: buyerCookie },
    });
    const afterLogout = await read({
      Cookie: buyerCookie,
      [X402_HEADERS.payerAddress]: buyerAddress,
    });
    expect(afterLogout.status).toBe(402);
  });

  it("shows what a wallet bought only to that wallet", async () => {
    const app = createApp({ mode: "simulated" });
    const demo = (await (await app.request("/api/demo/account", { method: "POST" })).json()) as {
      address: string;
      secretKey: string;
    };
    const buyer = new SessionKeySigner(demo.secretKey);
    const sale = await buy(app, "banana-bread", buyer);

    const owned = async (cookie: string) => {
      const res = await app.request(`/api/catalog?buyer=${demo.address}`, {
        headers: { Cookie: cookie },
      });
      const { items } = (await res.json()) as { items: { slug: string; unlocked: boolean }[] };
      return items.filter((i) => i.unlocked).map((i) => i.slug);
    };
    expect(await owned("")).toEqual([]);
    expect(await owned(await signIn(app, new SessionKeySigner()))).toEqual([]);
    expect(await owned(await signIn(app, buyer))).toEqual(["banana-bread"]);
    // Old payments are public on Stellar, so paying never signs anyone in.
    expect(sale.headers.get("set-cookie")).toBeNull();

    const wallet = await (await app.request(`/api/demo/account/${demo.address}`)).text();
    expect(wallet).not.toContain("banana-bread");
  });

  it("gives a returning buyer their copy instead of charging twice", async () => {
    const app = createApp({ mode: "simulated" });
    const demo = (await (await app.request("/api/demo/account", { method: "POST" })).json()) as {
      address: string;
      secretKey: string;
    };
    const buyer = new SessionKeySigner(demo.secretKey);
    await buy(app, "banana-bread", buyer);
    const second = await buy(app, "banana-bread", buyer);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      reusedEntitlement: true,
      content: expect.stringContaining("dark kitchen"),
    });
    const wallet = await (await app.request(`/api/demo/account/${demo.address}`)).json();
    expect(wallet).toMatchObject({ balanceUsdc: "4.90" });
  });

  it("rejects a sign-in signed by another wallet, and a reused challenge", async () => {
    const app = createApp({ mode: "simulated" });
    const victim = new SessionKeySigner();
    const victimAddress = await victim.getAddress();

    const challenge = await requestSignIn(app, victimAddress);
    // The wallet's screen names the website, so a copycat site can't hide where this goes.
    const shown = TransactionBuilder.fromXDR(challenge.transactionXdr, challenge.networkPassphrase)
      .operations[0];
    expect(shown).toMatchObject({ type: "manageData", name: "localhost sign in" });
    const forged = await submitSignIn(app, victimAddress, new SessionKeySigner(), challenge);
    expect(forged.status).toBe(401);
    expect(forged.headers.get("set-cookie")).toBeNull();
    expect((await submitSignIn(app, victimAddress, victim, challenge)).status).toBe(400);
  });

  it("signs in a passkey only with the key on record, never one sent by the caller", async () => {
    const store = new MemoryStore();
    const app = createApp({ mode: "simulated", store });
    const walletAddress = StrKey.encodeContract(Buffer.alloc(32, 7));
    const makeKey = () => {
      const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const spki = publicKey.export({ format: "der", type: "spki" });
      return { privateKey, publicKeyHex: spki.subarray(-65).toString("hex") };
    };
    const owner = makeKey();
    const attacker = makeKey();
    await store.upsertUserProfile({
      walletAddress,
      credentialId: "owner-device",
      publicKeyHex: owner.publicKeyHex,
    });

    const attempt = async (
      key: ReturnType<typeof makeKey>,
      credentialId: string,
      { site = "localhost", flags = 0x05 } = {},
    ) => {
      const { challengeHex } = await requestSignIn(app, walletAddress);
      const authData = Buffer.alloc(37);
      createHash("sha256").update(site).digest().copy(authData);
      authData[32] = flags;
      const clientData = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge: Buffer.from(challengeHex, "hex").toString("base64url"),
        }),
      );
      const signature = sign(
        "sha256",
        Buffer.concat([authData, createHash("sha256").update(clientData).digest()]),
        { key: key.privateKey, dsaEncoding: "ieee-p1363" },
      );
      const res = await app.request("/api/accounts/signin", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({
          walletAddress,
          challengeHex,
          publicKeyHex: key.publicKeyHex,
          webauthn: {
            credentialId,
            signatureBase64: signature.toString("base64"),
            authenticatorDataBase64: authData.toString("base64"),
            clientDataJsonBase64: clientData.toString("base64"),
          },
        }),
      });
      return res.status;
    };

    expect(await attempt(attacker, "owner-device")).toBe(401);
    expect(await attempt(attacker, "attacker-device")).toBe(401);
    // Used on another website, or without a fingerprint, face or PIN.
    expect(await attempt(owner, "owner-device", { site: "evil.example" })).toBe(401);
    expect(await attempt(owner, "owner-device", { flags: 0x01 })).toBe(401);
    expect(await attempt(owner, "owner-device")).toBe(200);
  });

  it("lets only the author see, edit and unpublish a secret, and pays the author", async () => {
    const app = createApp({ mode: "simulated" });
    const author = new SessionKeySigner();
    const authorAddress = await author.getAddress();
    const strangerCookie = await signIn(app, new SessionKeySigner());
    const authorCookie = await signIn(app, author);

    expect((await publish(app, "")).status).toBe(401);

    // A creatorAddress in the form is ignored: the session decides who gets paid.
    const created = await publish(app, authorCookie, {
      creatorAddress: "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
    });
    expect(created.status).toBe(201);
    const { item } = (await created.json()) as { item: { slug: string } };

    const patch = (cookie: string) =>
      app.request(`/api/items/${item.slug}`, {
        method: "PATCH",
        headers: { ...JSON_HEADERS, Cookie: cookie },
        body: JSON.stringify({ archived: true }),
      });
    const studioSlugs = async (cookie: string) => {
      const res = await app.request("/api/studio/items", { headers: { Cookie: cookie } });
      const { items } = (await res.json()) as { items: { slug: string }[] };
      return items.map((i) => i.slug);
    };

    expect((await app.request("/api/studio/items")).status).toBe(401);
    expect(await studioSlugs(strangerCookie)).toEqual([]);
    expect(await studioSlugs(authorCookie)).toEqual([item.slug]);

    const sale = await buy(app, item.slug, new SessionKeySigner());
    const { receipt } = (await sale.json()) as { receipt: { payTo: string } };
    expect(receipt.payTo).toBe(authorAddress);

    expect((await patch("")).status).toBe(401);
    expect((await patch(strangerCookie)).status).toBe(403);
    expect((await app.request(`/api/items/${item.slug}`)).status).toBe(402);
    expect((await patch(authorCookie)).status).toBe(200);
    expect((await app.request(`/api/items/${item.slug}`)).status).toBe(410);
  });
});

describe("limits", () => {
  it("refuses secrets that are too long, too cheap or too dear", async () => {
    const app = createApp({ mode: "simulated" });
    const cookie = await signIn(app, new SessionKeySigner());
    const bad: Record<string, string>[] = [
      { title: "x".repeat(81) },
      { summary: "x".repeat(201) },
      { contentText: "x".repeat(2_001) },
      { priceUsdc: "0" },
      { priceUsdc: "0.0000001" },
      { priceUsdc: "10001" },
    ];
    for (const fields of bad) expect((await publish(app, cookie, fields)).status).toBe(400);
    expect((await publish(app, cookie, { contentText: "x".repeat(100_000) })).status).toBe(413);
    expect((await publish(app, cookie)).status).toBe(201);
  });

  it("stops one wallet, and one network address, from flooding the site", async () => {
    const app = createApp({ mode: "simulated" });
    const first = await signIn(app, new SessionKeySigner());
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await publish(app, first)).status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(10);
    expect(statuses.at(-1)).toBe(429);

    const second = await signIn(app, new SessionKeySigner());
    const more: number[] = [];
    for (let i = 0; i < 10; i++) more.push((await publish(app, second)).status);
    expect(more.filter((s) => s === 201)).toHaveLength(9);
    expect(more.at(-1)).toBe(429);
  });

  it("shows only a proven name next to a secret", async () => {
    const app = createApp({ mode: "simulated" });
    const cookie = await signIn(app, new SessionKeySigner());
    const res = await publish(app, cookie, { creatorName: "@someone_famous" });
    expect(await res.json()).toMatchObject({ item: { creatorName: "Anonymous" } });
  });
});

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
    const cookie = await signIn(app, new SessionKeySigner());
    const createRes = await publish(app, cookie, { contentText: secret });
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
          async (path) => (await app.request(path, { headers: { Cookie: cookie } })).text(),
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
    const res = await publish(app, await signIn(app, new SessionKeySigner()), { summary: "" });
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
