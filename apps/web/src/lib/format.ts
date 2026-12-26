import type { CatalogItemPreview } from "@ink402/shared";
import type { UnlockResult } from "./x402-client.js";

export type WalletMode = "passkey" | "ledger" | "agent";

export type CategoryFilter = "all" | "owned";

export type StudioSection = "publish" | "manage" | "verify";

export interface ActiveWalletSummary {
  label: string;
  shortAddress: string;
  /** `null` while the live balance for the active wallet is still loading. */
  balance: string | null;
  accent: "amber" | "sky" | "violet";
}

export function formatUsd(raw: string | number): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) return "$0.00";
  // Preserve sub-cent precision (up to 4 decimals) whenever non-zero sub-cent
  // digits exist (e.g. $0.098 creator + $0.002 fee = $0.10 on 7-decimal Stellar USDC).
  const fixed4 = num.toFixed(4);
  const trimmed = fixed4.replace(/0+$/, "");
  const [, frac = ""] = trimmed.split(".");
  if (frac.length > 2) {
    return `$${trimmed}`;
  }
  return `$${num.toFixed(2)}`;
}

export function getEffectiveTipUsdc(
  item: CatalogItemPreview,
  tipBySlug: Record<string, string>,
): string {
  const manual = tipBySlug[item.slug];
  if (manual !== undefined) {
    const trimmed = manual.trim();
    if (!trimmed || !/^\d+(\.\d{1,7})?$/.test(trimmed)) return "0";
    return Number(trimmed) > 0 ? trimmed : "0";
  }
  return "0";
}

export function downloadUnlockedItem(item: CatalogItemPreview, unlocked: UnlockResult): void {
  const url = URL.createObjectURL(new Blob([unlocked.content], { type: unlocked.item.mimeType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${item.slug}-autographed.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
