import type { CatalogItemPreview } from "@ink402/shared";
import {
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  Heart,
  Loader2,
  Lock,
  Maximize2,
  Play,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import { useState } from "react";
import { downloadUnlockedItem, formatUsd, getEffectiveTipUsdc } from "../lib/format.js";
import type { UnlockResult, UnlockStage } from "../lib/x402-client.js";
import { UnlockCardProgress } from "./DelightProgress.js";
import { KindIcon } from "./KindIcon.js";

export interface CatalogCardProps {
  item: CatalogItemPreview;
  unlocked?: UnlockResult;
  devMode: boolean;
  tipValue?: string;
  onTipChange: (slug: string, value: string) => void;
  isUnlockingAny: boolean;
  isUnlockingThis: boolean;
  unlockStage: UnlockStage | null;
  onUnlock: (item: CatalogItemPreview) => void;
  onOpenViewer?: (item: CatalogItemPreview, unlocked: UnlockResult) => void;
}

export function CatalogCard({
  item,
  unlocked,
  devMode,
  tipValue,
  onTipChange,
  isUnlockingAny,
  isUnlockingThis,
  unlockStage,
  onUnlock,
  onOpenViewer,
}: CatalogCardProps) {
  const [tipOpen, setTipOpen] = useState<boolean | undefined>(undefined);
  const [receiptOpen, setReceiptOpen] = useState(false);

  const isAutoLoadingOwned =
    item.accessMode === "unlock_once" && Boolean(item.unlocked) && !unlocked;
  const livePriceUsdc = item.currentPriceUsdc;

  const previewImage =
    typeof item.previewPayload.previewDataUri === "string"
      ? item.previewPayload.previewDataUri
      : null;
  const teaser = typeof item.previewPayload.teaser === "string" ? item.previewPayload.teaser : null;
  const isOwned = Boolean(item.unlocked || unlocked);
  const tipMap = tipValue !== undefined ? { [item.slug]: tipValue } : {};
  const effectiveTip = getEffectiveTipUsdc(item, tipMap);
  const tipNumber = Number(effectiveTip);
  const totalWithTip = Number(livePriceUsdc) + (Number.isFinite(tipNumber) ? tipNumber : 0);
  const showTipPicker = tipOpen !== undefined ? tipOpen : tipNumber > 0;
  const showReceipt = devMode || receiptOpen;

  return (
    <article className="group flex flex-col overflow-hidden rounded-3xl border border-slate-800/80 bg-slate-900/50 shadow-lg shadow-black/25 transition duration-300 hover:-translate-y-0.5 hover:border-slate-700/90 hover:bg-slate-900/75 hover:shadow-xl hover:shadow-black/40">
      {/* Visual-First Edge-to-Edge Media Stage */}
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-slate-950">
        {/* Top-Left Category Glass Pill */}
        <span className="pointer-events-none absolute left-3 top-3 z-10 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-slate-950/70 px-2.5 py-1 text-[11px] font-medium capitalize text-slate-200 backdrop-blur-md">
          <KindIcon kind={item.kind} />
          {item.kind}
        </span>

        {/* Top-Right Price / Owned Glass Pill */}
        {item.unlocked || unlocked ? (
          <span className="pointer-events-none absolute right-3 top-3 z-10 inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 backdrop-blur-md">
            <CheckCircle2 className="h-3 w-3" />
            Owned
          </span>
        ) : (
          <span className="pointer-events-none absolute right-3 top-3 z-10 rounded-full border border-white/10 bg-slate-950/75 px-3 py-1 font-mono text-xs font-semibold tabular-nums text-amber-300 backdrop-blur-md">
            {formatUsd(livePriceUsdc)}
          </span>
        )}

        {/* Live Unlocking Shimmer Overlay on Media Stage */}
        {isUnlockingThis && !unlocked && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-10 bg-gradient-to-t from-slate-950/70 via-amber-400/10 to-transparent animate-pulse"
          />
        )}

        {/* Stage Content */}
        {isAutoLoadingOwned ? (
          <div className="flex h-full w-full items-center justify-center gap-2 bg-slate-950 text-xs text-emerald-300">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading your copy…
          </div>
        ) : unlocked ? (
          <button
            type="button"
            onClick={() => onOpenViewer?.(item, unlocked)}
            aria-label={`Open ${item.title} in viewer`}
            className="group/stage relative block h-full w-full cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
          >
            {item.kind === "photo" ? (
              <img
                src={
                  unlocked.mediaUrl ??
                  (unlocked.content.startsWith("data:")
                    ? unlocked.content
                    : `data:image/svg+xml;utf8,${encodeURIComponent(unlocked.content)}`)
                }
                alt={item.title}
                className="h-full w-full object-cover transition duration-500 group-hover/stage:scale-[1.03]"
              />
            ) : item.kind === "video" ? (
              <div className="relative h-full w-full bg-black">
                <video
                  src={unlocked.mediaUrl ?? unlocked.content}
                  preload="metadata"
                  muted
                  playsInline
                  className="h-full w-full bg-black object-cover transition duration-500 group-hover/stage:scale-[1.02]"
                >
                  <track kind="captions" />
                </video>
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20 transition group-hover/stage:bg-black/35">
                  <span className="flex h-14 w-14 items-center justify-center rounded-full border border-white/25 bg-slate-950/75 text-white shadow-xl backdrop-blur-md transition duration-200 group-hover/stage:scale-110 group-hover/stage:bg-amber-400 group-hover/stage:text-slate-950">
                    <Play className="ml-0.5 h-6 w-6 fill-current" />
                  </span>
                </div>
              </div>
            ) : item.kind === "audio" ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-rose-950/50 via-slate-950 to-amber-950/30 px-5 pt-6">
                <div className="flex h-10 items-end gap-1">
                  {[45, 85, 60, 100, 70, 90, 50, 75, 40].map((h) => (
                    <span
                      key={h}
                      style={{ height: `${h}%` }}
                      className="w-1.5 rounded-full bg-rose-400/85 transition group-hover/stage:bg-amber-300"
                    />
                  ))}
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/70 px-3 py-1 text-[11px] font-medium text-slate-100 backdrop-blur-md">
                  <Play className="h-3 w-3 fill-current" />
                  Open Audio Player
                </span>
              </div>
            ) : (
              <pre className="h-full w-full overflow-hidden bg-slate-950 px-5 pb-4 pt-12 font-mono text-[11px] leading-relaxed text-slate-200 whitespace-pre-wrap">
                {unlocked.content}
              </pre>
            )}
            <span className="pointer-events-none absolute bottom-3 right-3 z-10 inline-flex items-center gap-1 rounded-full border border-white/15 bg-slate-950/75 px-2.5 py-1 text-[10px] font-medium text-slate-200 opacity-0 backdrop-blur-md transition duration-200 group-hover/stage:opacity-100">
              <Maximize2 className="h-3 w-3" />
              {item.kind === "video" ? "Watch" : item.kind === "photo" ? "Expand" : "Open"}
            </span>
          </button>
        ) : previewImage ? (
          <img
            src={previewImage}
            alt={item.title}
            className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
          />
        ) : item.kind === "video" ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-gradient-to-br from-violet-950/60 via-slate-950 to-slate-950">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border border-violet-400/30 bg-violet-500/15 text-violet-200 shadow-lg shadow-violet-950/50 transition group-hover:scale-105 group-hover:bg-violet-500/25">
              <Play className="ml-0.5 h-5 w-5 fill-current" />
            </div>
            <span className="text-[11px] font-medium text-violet-200/70">
              Original Master Video
            </span>
          </div>
        ) : item.kind === "audio" ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-rose-950/50 via-slate-950 to-amber-950/25">
            <div className="flex items-end gap-1.5 h-10">
              {[35, 70, 50, 95, 65, 100, 55, 80, 45, 75, 40].map((h) => (
                <span
                  key={h}
                  style={{ height: `${h}%` }}
                  className="w-1.5 rounded-full bg-gradient-to-t from-rose-500/60 to-amber-300/80 transition group-hover:opacity-100 opacity-80"
                />
              ))}
            </div>
            <span className="text-[11px] font-medium text-rose-200/70">Lossless Studio Audio</span>
          </div>
        ) : teaser ? (
          <div className="relative flex h-full w-full flex-col justify-center bg-gradient-to-br from-amber-950/25 via-slate-950 to-slate-950 px-6 pt-8">
            <p className="line-clamp-4 font-serif text-sm italic leading-relaxed text-slate-300/90">
              “{teaser}”
            </p>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-slate-950 to-transparent"
            />
          </div>
        ) : item.kind === "dataset" ? (
          <div className="relative h-full w-full bg-slate-950 px-5 pt-11">
            <pre className="overflow-hidden font-mono text-[10px] leading-relaxed text-emerald-300/75">
              {JSON.stringify(item.previewPayload.sampleSchema, null, 2)}
            </pre>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-slate-950 to-transparent"
            />
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-600">
            <KindIcon kind={item.kind} />
          </div>
        )}
      </div>

      {/* Card Body */}
      <div className="flex flex-1 flex-col justify-between p-5">
        <div className="space-y-2">
          <div>
            <h3 className="text-[15px] font-semibold leading-snug tracking-tight text-slate-50">
              {item.title}
            </h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
              <span>by {item.creatorName}</span>
              {item.creatorHandle &&
                (item.creatorAnchorExplorerUrl ? (
                  <a
                    href={item.creatorAnchorExplorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="Cryptographically attested & anchored on Stellar"
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300 transition hover:bg-emerald-500/20"
                  >
                    <ShieldCheck className="h-3 w-3" />@{item.creatorHandle}
                  </a>
                ) : (
                  <span
                    title="Cryptographically attested wallet owner"
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300"
                  >
                    <ShieldCheck className="h-3 w-3" />@{item.creatorHandle}
                  </span>
                ))}
            </div>
          </div>

          <p className="line-clamp-2 text-xs leading-relaxed text-slate-400">{item.summary}</p>

          {/* Collapsible Receipt & Provenance on Unlocked Cards */}
          {unlocked?.autograph && (
            <div className="pt-2">
              <button
                type="button"
                onClick={() => setReceiptOpen((prev) => !prev)}
                className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-1.5 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/10"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Autographed to you · Receipt
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${showReceipt ? "rotate-180" : ""}`}
                />
              </button>

              {showReceipt && (
                <div className="mt-2 space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/90 p-3 font-mono text-[10px] text-slate-400">
                  <div className="flex items-center justify-between gap-2 text-amber-300">
                    <span>ID: {unlocked.autograph.autographId.slice(0, 14)}…</span>
                    {unlocked.receipt?.explorerUrl && (
                      <a
                        href={unlocked.receipt.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                      >
                        Proof
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <div className="truncate">Orig: {unlocked.autograph.originalSha256}</div>
                  <div className="truncate">Copy: {unlocked.autograph.autographedSha256}</div>
                  {unlocked.receipt?.split && (
                    <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-1.5 text-violet-300">
                      <span className="truncate">
                        Creator {formatUsd(unlocked.receipt.split.creatorAmountUsdc)}
                        {Number(unlocked.receipt.split.tipUsdc) > 0
                          ? ` (incl. ${formatUsd(unlocked.receipt.split.tipUsdc)} tip)`
                          : ""}{" "}
                        · Fee {formatUsd(unlocked.receipt.split.feeAmountUsdc)}
                      </span>
                      <a
                        href={unlocked.receipt.split.splitterExplorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 hover:underline"
                      >
                        Splitter
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Card Footer Actions */}
        <div className="mt-5 space-y-3">
          {/* Progressive Disclosure Tip Bar */}
          {(!isOwned || item.accessMode === "pay_per_call") &&
            (showTipPicker ? (
              <div className="space-y-2 rounded-2xl border border-slate-800/90 bg-slate-950/70 p-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1 font-medium text-rose-300">
                    <Heart className="h-3 w-3" />
                    Add a tip · 100% to creator
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onTipChange(item.slug, "0");
                      setTipOpen(false);
                    }}
                    className="cursor-pointer text-[10px] text-slate-500 hover:text-slate-300"
                  >
                    Hide
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  {["0", "0.50", "1.00", "5.00"].map((preset) => {
                    const isSelected = Number(effectiveTip) === Number(preset);
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => onTipChange(item.slug, preset)}
                        className={`cursor-pointer rounded-lg px-2 py-1 font-mono text-[11px] font-medium transition ${
                          isSelected
                            ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/40"
                            : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                        }`}
                      >
                        {preset === "0" ? "$0" : `+$${Number(preset)}`}
                      </button>
                    );
                  })}
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label={`Custom tip in USD for ${item.title}`}
                    placeholder="Other"
                    value={tipValue ?? ""}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, "");
                      onTipChange(item.slug, val);
                    }}
                    className="w-16 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200 placeholder:text-slate-500"
                  />
                </div>
              </div>
            ) : (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setTipOpen(true)}
                  className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-500 transition hover:text-rose-300"
                >
                  <Heart className="h-3 w-3" />
                  Add a tip
                </button>
              </div>
            ))}

          {/* Stepped Progress Bar While Unlocking */}
          {isUnlockingThis ? (
            <UnlockCardProgress
              active={isUnlockingThis}
              owned={Boolean(item.unlocked)}
              stage={unlockStage}
            />
          ) : (
            /* Primary Apple-Clean CTA Button */
            <div className="flex items-center gap-2">
              {unlocked && item.accessMode === "unlock_once" ? (
                <button
                  type="button"
                  onClick={() => downloadUnlockedItem(item, unlocked)}
                  className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-emerald-500/15 px-4 py-2.5 text-xs font-semibold text-emerald-200 ring-1 ring-emerald-500/35 transition hover:bg-emerald-500/25"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Copy
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onUnlock(item)}
                    disabled={isUnlockingAny || isAutoLoadingOwned}
                    className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full px-4 py-2.5 text-xs font-semibold transition disabled:opacity-60 ${
                      item.unlocked
                        ? "bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-500/35 hover:bg-emerald-500/25"
                        : "bg-slate-50 text-slate-950 shadow-sm hover:bg-white"
                    }`}
                  >
                    {item.unlocked ? (
                      <Unlock className="h-3.5 w-3.5" />
                    ) : (
                      <Lock className="h-3.5 w-3.5" />
                    )}
                    {item.accessMode === "pay_per_call"
                      ? `Run Query · ${formatUsd(totalWithTip)}`
                      : item.unlocked
                        ? "Open Your Copy"
                        : `Unlock · ${formatUsd(totalWithTip)}`}
                  </button>

                  {unlocked && (
                    <button
                      type="button"
                      onClick={() => downloadUnlockedItem(item, unlocked)}
                      className="inline-flex cursor-pointer items-center justify-center rounded-full border border-slate-700 bg-slate-800 p-2.5 text-slate-200 transition hover:bg-slate-700"
                      title="Download autographed copy"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
