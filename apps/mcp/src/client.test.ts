import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X402_HEADERS } from "@ink402/shared";
import { SessionKeySigner, verifyEd25519AuthEntrySignature } from "@ink402/signers";
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import { Ink402AgentClient } from "./client.js";

describe("Ink402AgentClient (MCP)", () => {
  /** A server that asks `signer` to sign a payment of `amount`, whatever price it claims. */
  function sellerAsking(payer: string, amount: string) {
    const token = new Asset("USDC", Keypair.random().publicKey());
    const unsigned = new TransactionBuilder(new Account(payer, "0"), {
      fee: "0",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({ destination: Keypair.random().publicKey(), asset: token, amount }),
      )
      .setTimeout(60)
      .build();
    const challenge = {
      accepts: [
        {
          network: "stellar:testnet",
          amountUsdc: "0.10",
          extra: {
            unsignedTransactionXdr: unsigned.toXDR(),
            networkPassphrase: Networks.TESTNET,
          },
        },
      ],
    };
    return vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/recover")) return Response.json({}, { status: 404 });
      if (new Headers(init?.headers).has(X402_HEADERS.paymentSignature)) {
        return Response.json({
          item: { slug: "s", title: "t", mimeType: "text/plain" },
          content: "the secret",
        });
      }
      return Response.json(
        {},
        {
          status: 402,
          headers: { [X402_HEADERS.paymentRequired]: btoa(JSON.stringify(challenge)) },
        },
      );
    });
  }

  it("never signs for more than its limits, even if the quoted price is lower", async () => {
    const signer = new SessionKeySigner();
    const payer = await signer.getAddress();
    const buy = (amount: string, limits: { maxPriceUsdc?: string; maxTotalUsdc?: string }) => {
      const client = new Ink402AgentClient({
        apiUrl: "http://localhost:4120",
        agentSecretKey: signer.getSecretKey(),
        fetchImpl: sellerAsking(payer, amount),
        ...limits,
      });
      return { client, first: client.buyAndDownload({ slug: "s" }) };
    };
    expect(await buy("400", {}).first).toMatchObject({
      ok: false,
      error: expect.stringContaining("limit per purchase"),
    });
    const { client, first } = buy("0.60", { maxTotalUsdc: "1.00" });
    expect(await first).toMatchObject({ ok: true });
    expect(await client.buyAndDownload({ slug: "s2" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("$0.40 is left"),
    });
  });

  it("saves only inside its folder, and never over an existing file", async () => {
    const signer = new SessionKeySigner();
    const downloadDir = mkdtempSync(join(tmpdir(), "ink402-"));
    const client = new Ink402AgentClient({
      apiUrl: "http://localhost:4120",
      agentSecretKey: signer.getSecretKey(),
      downloadDir,
      fetchImpl: sellerAsking(await signer.getAddress(), "0.10"),
    });
    for (const saveAs of ["../escape.txt", "/etc/hosts", ".zshrc", "a/b.txt"]) {
      expect(await client.buyAndDownload({ slug: "s", saveAs })).toMatchObject({ ok: false });
    }
    writeFileSync(join(downloadDir, "mine.txt"), "keep me");
    expect(await client.buyAndDownload({ slug: "s", saveAs: "mine.txt" })).toMatchObject({
      ok: true,
      content: "the secret",
      saveError: expect.stringContaining("EEXIST"),
    });
    expect(readFileSync(join(downloadDir, "mine.txt"), "utf8")).toBe("keep me");
    expect(await client.buyAndDownload({ slug: "s", saveAs: "new.txt" })).toMatchObject({
      savedPath: join(downloadDir, "new.txt"),
    });
  });

  it("recovers a past purchase by signature after a restart instead of paying again", async () => {
    const signer = new SessionKeySigner();
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/api/entitlements/recover")) {
        const body = JSON.parse(String(init?.body));
        const message = `ink402:recover:localhost:${body.itemSlug}:${body.buyerAddress}:${body.timestamp}`;
        const valid = await verifyEd25519AuthEntrySignature(
          await signer.getAddress(),
          new TextEncoder().encode(message),
          body.signature,
        );
        return Response.json(valid ? { entitlementToken: "tok" } : {}, {
          status: valid ? 200 : 401,
        });
      }
      const token = new Headers(init?.headers).get(X402_HEADERS.entitlementToken);
      expect(token).toBe("tok");
      return Response.json({
        item: { slug: "banana-bread", title: "t", mimeType: "text/plain" },
        content: "the secret",
      });
    };

    const client = new Ink402AgentClient({
      apiUrl: "http://localhost:4120",
      agentSecretKey: signer.getSecretKey(),
      fetchImpl: mockFetch,
    });
    const outcome = await client.buyAndDownload({ slug: "banana-bread" });
    expect(outcome).toMatchObject({ ok: true, content: "the secret" });
    expect(calls).toHaveLength(2);
  });
});
