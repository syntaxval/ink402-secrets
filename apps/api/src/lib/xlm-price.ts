/** The best offer for XLM in USDC on Stellar's own exchange. Read from the main network. */
const ORDER_BOOK =
  "https://horizon.stellar.org/order_book?selling_asset_type=native&buying_asset_type=credit_alphanum4&buying_asset_code=USDC&buying_asset_issuer=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN&limit=1";

/** Used until the first lookup works. More than twice the price of December 2026. */
const CAUTIOUS_PRICE = 0.25;
const REFRESH_AFTER_MS = 10 * 60_000;

let latest = { price: CAUTIOUS_PRICE, readAt: 0 };

/** What 1 XLM costs in dollars. `INK402_XLM_USD` replaces the lookup. */
export async function xlmPriceUsd(): Promise<number> {
  const fixed = Number(process.env.INK402_XLM_USD);
  if (fixed > 0) return fixed;
  if (Date.now() - latest.readAt < REFRESH_AFTER_MS) return latest.price;
  const price = await fetch(ORDER_BOOK, { signal: AbortSignal.timeout(5_000) })
    .then((response) => response.json() as Promise<{ asks?: Array<{ price: string }> }>)
    .then(({ asks }) => Number(asks?.[0]?.price))
    .catch(() => Number.NaN);
  // Keep the last price if the lookup fails, and try again later.
  latest = { price: price > 0 ? price : latest.price, readAt: Date.now() };
  return latest.price;
}
