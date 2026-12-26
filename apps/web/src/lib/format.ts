import type { CatalogItemPreview } from "@ink402/shared";
import type { UnlockResult } from "./x402-client.js";

export type WalletMode = "passkey" | "ledger" | "agent";

export type CategoryFilter = "all" | "owned" | "photo" | "video" | "audio" | "writing" | "api";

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
  const a = document.createElement("a");

  // Binary HTTP streaming fast path (zero base64 decoding!)
  if (unlocked.mediaUrl) {
    const ext =
      item.kind === "video"
        ? "mp4"
        : item.kind === "audio"
          ? "m4a"
          : item.kind === "photo"
            ? "png"
            : "bin";
    const filename = `${item.slug}-autographed.${ext}`;
    const sep = unlocked.mediaUrl.includes("?") ? "&" : "?";
    a.href = `${unlocked.mediaUrl}${sep}download=${encodeURIComponent(filename)}`;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }

  let blob: Blob;
  let ext: string;

  if (unlocked.content.startsWith("data:")) {
    const commaIdx = unlocked.content.indexOf(",");
    const base64 = commaIdx >= 0 ? unlocked.content.slice(commaIdx + 1) : unlocked.content;
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const mime = unlocked.content.startsWith("data:audio/mp4")
      ? "audio/mp4"
      : unlocked.content.startsWith("data:audio/mpeg")
        ? "audio/mpeg"
        : unlocked.item.mimeType;
    blob = new Blob([bytes], { type: mime });
    ext =
      mime === "video/mp4"
        ? "mp4"
        : mime === "audio/mp4"
          ? "m4a"
          : mime === "audio/mpeg"
            ? "mp3"
            : mime === "audio/wav"
              ? "wav"
              : mime === "image/png"
                ? "png"
                : "jpg";
  } else {
    blob = new Blob([unlocked.content], { type: unlocked.item.mimeType });
    ext = item.kind === "photo" ? "svg" : item.kind === "dataset" ? "json" : "md";
  }

  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `${item.slug}-autographed.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
