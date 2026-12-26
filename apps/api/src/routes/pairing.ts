import { randomBytes } from "node:crypto";
import { getStellarExplorerTxUrl, STELLAR_NETWORKS } from "@ink402/shared";
import { StrKey } from "@stellar/stellar-sdk";
import { Hono } from "hono";
import { resolveRequestRpId } from "../lib/rp-id.js";

/** Tickets live in memory, so there is a limit on how many can be open. */
const MAX_OPEN_TICKETS = 10_000;
const PAIRING_TTL_MS = 2 * 60 * 1000; // 2 minutes

export interface PairingTicket {
  code: string;
  contractId: string;
  deviceLabel: string;
  status: "pending" | "device_ready" | "completed" | "expired";
  credentialId: string | null;
  publicKeyHex: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  createdAtIso: string;
  expiresAtMs: number;
}

export function createPairingRouter() {
  const router = new Hono();
  const tickets = new Map<string, PairingTicket>();

  function pruneExpired() {
    const now = Date.now();
    for (const [code, ticket] of tickets.entries()) {
      // Keep completed tickets alive for 5 minutes so the mobile poll is guaranteed to get the ACK
      const cutoff =
        ticket.status === "completed" ? ticket.expiresAtMs + 5 * 60_000 : ticket.expiresAtMs;
      if (cutoff <= now) {
        tickets.delete(code);
      }
    }
  }

  /** Step 1 (Laptop): Create a 2-minute one-time QR pairing ticket. */
  router.post("/start", async (c) => {
    pruneExpired();
    const body = (await c.req.json().catch(() => null)) as {
      contractId?: unknown;
      deviceLabel?: unknown;
    } | null;

    const contractId = typeof body?.contractId === "string" ? body.contractId.trim() : "";
    if (!StrKey.isValidContract(contractId)) {
      return c.json({ error: "Valid Soroban PasskeyAccount contractId (C...) is required" }, 400);
    }

    if (tickets.size >= MAX_OPEN_TICKETS) {
      return c.json({ error: "The server is busy. Please try again in a minute." }, 503);
    }

    const deviceLabel =
      typeof body?.deviceLabel === "string" && body.deviceLabel.trim().length > 0
        ? body.deviceLabel.trim().slice(0, 48)
        : "Secondary Device";

    const code = randomBytes(12).toString("base64url");
    const now = Date.now();
    const ticket: PairingTicket = {
      code,
      contractId,
      deviceLabel,
      status: "pending",
      credentialId: null,
      publicKeyHex: null,
      txHash: null,
      explorerUrl: null,
      createdAtIso: new Date(now).toISOString(),
      expiresAtMs: now + PAIRING_TTL_MS,
    };
    tickets.set(code, ticket);

    const rpId = resolveRequestRpId(c);
    return c.json(
      {
        code,
        contractId,
        deviceLabel,
        expiresAtIso: new Date(ticket.expiresAtMs).toISOString(),
        rpId,
      },
      201,
    );
  });

  /** Step 2 (Laptop & Phone): Poll or inspect pairing ticket status. */
  router.get("/:code", (c) => {
    pruneExpired();
    const code = c.req.param("code").trim();
    const ticket = tickets.get(code);
    if (!ticket) {
      return c.json({ error: "Pairing link expired or not found" }, 404);
    }
    const rpId = resolveRequestRpId(c);
    return c.json({
      code: ticket.code,
      contractId: ticket.contractId,
      deviceLabel: ticket.deviceLabel,
      status: ticket.status,
      credentialId: ticket.credentialId,
      publicKeyHex: ticket.publicKeyHex,
      txHash: ticket.txHash,
      explorerUrl: ticket.explorerUrl,
      expiresAtIso: new Date(ticket.expiresAtMs).toISOString(),
      rpId,
    });
  });

  /**
   * Step 3 (Phone): Submit ONLY the newly created WebAuthn public key + credentialId
   * from the phone's security chip (private key never leaves the phone!).
   */
  router.post("/:code/register", async (c) => {
    pruneExpired();
    const code = c.req.param("code").trim();
    const ticket = tickets.get(code);
    if (!ticket) {
      return c.json({ error: "Pairing link expired or not found" }, 404);
    }
    if (ticket.status !== "pending") {
      return c.json({ error: "This pairing link has already been used" }, 409);
    }

    const body = (await c.req.json().catch(() => null)) as {
      credentialId?: unknown;
      publicKeyHex?: unknown;
      deviceLabel?: unknown;
    } | null;

    const credentialId = typeof body?.credentialId === "string" ? body.credentialId.trim() : "";
    const publicKeyHex = typeof body?.publicKeyHex === "string" ? body.publicKeyHex.trim() : "";
    if (!credentialId || credentialId.length > 1024 || !/^04[0-9a-f]{128}$/i.test(publicKeyHex)) {
      return c.json(
        { error: "Valid credentialId and 65-byte uncompressed P-256 publicKeyHex required" },
        400,
      );
    }

    ticket.credentialId = credentialId;
    ticket.publicKeyHex = publicKeyHex;
    if (typeof body?.deviceLabel === "string" && body.deviceLabel.trim().length > 0) {
      ticket.deviceLabel = body.deviceLabel.trim().slice(0, 48);
    }
    ticket.status = "device_ready";
    // Grant a fresh 2-minute window for the laptop to tap Touch ID & Stellar ledger to close
    ticket.expiresAtMs = Date.now() + PAIRING_TTL_MS;

    return c.json({
      ok: true,
      status: ticket.status,
      contractId: ticket.contractId,
      deviceLabel: ticket.deviceLabel,
    });
  });

  /** Step 4 (Laptop): Mark ticket completed once on-chain add_signer confirms. */
  router.post("/:code/complete", async (c) => {
    const code = c.req.param("code").trim();
    const ticket = tickets.get(code);
    if (!ticket) {
      return c.json({ error: "Pairing link not found" }, 404);
    }
    const body = (await c.req.json().catch(() => null)) as {
      txHash?: unknown;
    } | null;
    const txHash = typeof body?.txHash === "string" ? body.txHash : "";
    if (ticket.status !== "device_ready" || !/^[0-9a-f]{64}$/i.test(txHash)) {
      return c.json({ error: "This pairing isn't ready to complete" }, 409);
    }
    ticket.status = "completed";
    ticket.txHash = txHash;
    // Built here, so the other device never shows a link that a caller chose.
    ticket.explorerUrl = getStellarExplorerTxUrl(STELLAR_NETWORKS.testnet, txHash);
    return c.json({ ok: true, status: ticket.status });
  });

  return router;
}
