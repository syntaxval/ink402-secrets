import { calculateCurrentPriceUsdc, type PricingRule } from "@ink402/shared";
import { Hono } from "hono";
import type { Ink402Store } from "../store.js";

export function createStudioRouter(deps: {
  store: Ink402Store;
  ensureSeeded: () => Promise<void>;
}) {
  const { store, ensureSeeded } = deps;
  const router = new Hono();

  /**
   * Creator Studio: List all items (including archived) with private Postgres sales analytics.
   */
  router.get("/studio/items", async (c) => {
    await ensureSeeded();
    const [allItems, stats] = await Promise.all([
      store.listItems({ includeArchived: true }),
      store.getItemSalesStats(),
    ]);
    const studioItems = allItems.map((item) => {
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
    const slug = c.req.param("slug");
    const existing = await store.getItemBySlug(slug);
    if (!existing) {
      return c.json({ error: "Item not found" }, 404);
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
    if (typeof body.archived === "boolean") {
      patch.archived = body.archived;
    }
    if (typeof body.priceUsdc === "string" && body.priceUsdc.trim()) {
      const nextPrice = body.priceUsdc.trim();
      if (!/^\d+(\.\d{1,7})?$/.test(nextPrice) || Number(nextPrice) <= 0) {
        return c.json({ error: "Valid positive USD price is required" }, 400);
      }
      patch.pricing = { type: "fixed", priceUsdc: nextPrice };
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
