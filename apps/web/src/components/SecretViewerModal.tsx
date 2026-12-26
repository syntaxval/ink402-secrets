import type { CatalogItemPreview } from "@ink402/shared";
import { Download, X } from "lucide-react";
import { useEffect } from "react";
import { downloadUnlockedItem } from "../lib/format.js";
import type { UnlockResult } from "../lib/x402-client.js";

export interface SecretViewerModalProps {
  item: CatalogItemPreview;
  unlocked: UnlockResult;
  onClose: () => void;
}

export function SecretViewerModal({ item, unlocked, onClose }: SecretViewerModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
    >
      <button
        type="button"
        aria-label="Close viewer"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-slate-950/88 backdrop-blur-md"
      />
      <div className="relative z-10 flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-slate-700/70 bg-slate-900/95 shadow-2xl shadow-black/70">
        <div className="flex items-center justify-between gap-4 border-b border-slate-800/80 px-5 py-3.5">
          <h2 className="truncate text-sm font-semibold text-slate-50 sm:text-base">
            {item.title}
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => downloadUnlockedItem(item, unlocked)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:border-slate-600 hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close viewer"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-slate-700/80 bg-slate-800/70 text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <p className="overflow-auto whitespace-pre-wrap break-words px-6 py-10 font-serif text-lg leading-relaxed text-slate-100 sm:px-10">
          {unlocked.content}
        </p>
      </div>
    </div>
  );
}
