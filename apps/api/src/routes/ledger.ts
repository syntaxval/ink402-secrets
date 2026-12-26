import { Hono } from "hono";
import type { StellarTestnetRelayer } from "../stellar-testnet.js";

export function createLedgerRouter(deps: {
  relayer: StellarTestnetRelayer | null;
  mode: "live" | "simulated";
  seededSlugs: string[];
  ensureSeeded: () => Promise<void>;
}) {
  const { relayer, mode, seededSlugs, ensureSeeded } = deps;
  const router = new Hono();

  router.get("/ledger/status/:address", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ error: "Ledger mode requires live Stellar Testnet" }, 400);
    }
    const status = await relayer.getLedgerStatus(c.req.param("address"), seededSlugs);
    return c.json(status);
  });

  router.post("/ledger/prepare-trustline", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ error: "Ledger mode requires live Stellar Testnet" }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as { address?: unknown } | null;
    const address = typeof body?.address === "string" ? body.address.trim() : "";
    if (!address.startsWith("G")) {
      return c.json({ error: "Valid Stellar G... Ledger address required" }, 400);
    }
    try {
      const prepared = await relayer.prepareLedgerTrustline(address, seededSlugs);
      return c.json(prepared);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to prepare trustline" },
        500,
      );
    }
  });

  router.post("/ledger/complete-trustline", async (c) => {
    await ensureSeeded();
    if (mode !== "live" || !relayer) {
      return c.json({ error: "Ledger mode requires live Stellar Testnet" }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as {
      address?: unknown;
      signedTxXdr?: unknown;
    } | null;
    const address = typeof body?.address === "string" ? body.address.trim() : "";
    const signedTxXdr = typeof body?.signedTxXdr === "string" ? body.signedTxXdr.trim() : "";
    if (!address.startsWith("G") || !signedTxXdr) {
      return c.json({ error: "address and signedTxXdr are required" }, 400);
    }
    try {
      const result = await relayer.completeLedgerTrustline({
        address,
        signedTxXdr,
        creatorSlugs: seededSlugs,
        initialUsdc: "500.00",
      });
      return c.json(result, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to complete trustline" },
        500,
      );
    }
  });

  return router;
}
