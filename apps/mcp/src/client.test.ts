import { X402_HEADERS } from "@ink402/shared";
import { SessionKeySigner } from "@ink402/signers";
import { describe, expect, it } from "vitest";
import { Ink402AgentClient } from "./client.js";

describe("Ink402AgentClient (MCP)", () => {
  it("reports requiresLedgerEscalation when BudgetVault enforces per-tx cap", async () => {
    const signer = new SessionKeySigner();
    const challenge = {
      x402Version: 2,
      resource: {
        url: "http://localhost:4120/api/items/banana-bread",
        description: "Every single morning",
        mimeType: "text/plain",
      },
      accepts: [
        {
          scheme: "exact",
          network: "stellar:testnet",
          asset: "CCVR...",
          amount: "10000000",
          amountUsdc: "1.00",
          payTo: "GBK7...",
          maxTimeoutSeconds: 60,
          extra: {
            areFeesSponsored: true,
            itemId: "item-banana-bread",
            accessMode: "unlock_once",
            mode: "testnet_live",
            escalationReason:
              "Price (1.00 USDC) exceeds Agent per-tx cap (0.60 USDC) — Ledger hardware approval required",
          },
        },
      ],
    };

    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: "Payment Required", challenge }), {
        status: 402,
        headers: {
          "Content-Type": "application/json",
          [X402_HEADERS.paymentRequired]: Buffer.from(JSON.stringify(challenge)).toString("base64"),
        },
      });

    const client = new Ink402AgentClient({
      apiUrl: "http://localhost:4120",
      agentSecretKey: signer.getSecretKey(),
      signerMode: "agent-vault",
      fetchImpl: mockFetch,
    });

    const outcome = await client.buyAndDownload({ slug: "banana-bread" });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.requiresLedgerEscalation).toBe(true);
      expect(outcome.error).toContain("exceeds Agent per-tx cap");
    }
  });
});
