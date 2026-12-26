import { calculateCurrentPriceUsdc, type PricingRule, PricingRuleSchema } from "@ink402/shared";
import { Hono } from "hono";
import { checkSecretText } from "../lib/secret-text.js";
import { readSession } from "../lib/session.js";
import type { Ink402Store } from "../store.js";

export function createStudioRouter(deps: {
  store: Ink402Store;
  ensureSeeded: () => Promise<void>;
}) {
  const { store, ensureSeeded } = deps;
  const router = new Hono();

  /**
   * Creator Studio: List the signed-in author's items (including archived) with private Postgres sales analytics.
   */
  router.get("/studio/items", async (c) => {
    await ensureSeeded();
    const session = await readSession(c, store);
    if (!session) {
      return c.json({ error: "Sign in with your wallet to see your secrets" }, 401);
    }
    const [allItems, stats] = await Promise.all([
      store.listItems({ includeArchived: true }),
      store.getItemSalesStats(),
    ]);
    const ownItems = allItems.filter((item) => item.creatorAddress === session.walletAddress);
    const studioItems = ownItems.map((item) => {
      const s = stats[item.slug] ?? {
        salesCount: 0,
        totalRevenueUsdc: "0.00",
        lastSaleAtIso: null,
      };
      return {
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
        archived: Boolean(item.archived),
        salesCount: s.salesCount,
        totalRevenueUsdc: s.totalRevenueUsdc,
        lastSaleAtIso: s.lastSaleAtIso,
      };
    });
    return c.json({ items: studioItems });
  });

  /**
   * Creator Studio: Safe Commerce metadata/price edit & soft-unpublish (archive).
   * Never deletes master files or revokes existing buyers' entitlements.
   */
  router.patch("/items/:slug", async (c) => {
    await ensureSeeded();
    const session = await readSession(c, store);
    if (!session) {
      return c.json({ error: "Sign in with your wallet to edit a secret" }, 401);
    }
    const slug = c.req.param("slug");
    const existing = await store.getItemBySlug(slug);
    if (!existing || existing.published === false) {
      return c.json({ error: "Item not found" }, 404);
    }
    if (existing.creatorAddress !== session.walletAddress) {
      return c.json({ error: "Only the author can edit this secret" }, 403);
    }
    const body = (await c.req.json().catch(() => null)) as {
      title?: unknown;
      summary?: unknown;
      priceUsdc?: unknown;
      archived?: unknown;
    } | null;
    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const patch: {
      title?: string;
      summary?: string;
      pricing?: PricingRule;
      archived?: boolean;
    } = {};

    if (typeof body.title === "string" && body.title.trim()) {
      patch.title = body.title.trim();
    }
    if (typeof body.summary === "string" && body.summary.trim()) {
      patch.summary = body.summary.trim();
    }
    const problem = checkSecretText(patch);
    if (problem) return c.json({ error: problem }, 400);
    if (typeof body.archived === "boolean") {
      patch.archived = body.archived;
    }
    if (typeof body.priceUsdc === "string" && body.priceUsdc.trim()) {
      const pricing = PricingRuleSchema.safeParse({
        type: "fixed",
        priceUsdc: body.priceUsdc.trim(),
      });
      if (!pricing.success) {
        return c.json({ error: `Invalid price: ${pricing.error.issues[0]?.message}` }, 400);
      }
      patch.pricing = pricing.data;
    }

    const updated = await store.updateItem(slug, patch);
    if (!updated) {
      return c.json({ error: "Failed to update item" }, 500);
    }
    return c.json({
      id: updated.id,
      slug: updated.slug,
      title: updated.title,
      summary: updated.summary,
      pricing: updated.pricing,
      currentPriceUsdc: calculateCurrentPriceUsdc(updated.pricing),
      archived: Boolean(updated.archived),
    });
  });

  return router;
}
