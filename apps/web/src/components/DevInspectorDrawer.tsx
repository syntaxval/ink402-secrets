import { Bot, ExternalLink, Fingerprint, Layers, Terminal, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type {
  ActivatedAgentSession,
  HttpTraceEntry,
  PasskeyWalletState,
  SplitterStatus,
} from "../lib/x402-client.js";

export interface DevInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  traces: HttpTraceEntry[];
  onClearTraces: () => void;
  splitterData?: SplitterStatus;
  passkeyWallet: PasskeyWalletState | null;
  agentSession: ActivatedAgentSession | null;
}

function shortId(id: string): string {
  return `${id.slice(0, 6)}…${id.slice(-5)}`;
}

export function DevInspectorDrawer({
  open,
  onClose,
  traces,
  onClearTraces,
  splitterData,
  passkeyWallet,
  agentSession,
}: DevInspectorDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.show();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const splitter = splitterData?.active ? splitterData.splitter : undefined;
  const budgetVaultId = splitter?.budgetVaultContractId ?? agentSession?.vaultContractId ?? null;
  const budgetVaultUrl =
    splitter?.budgetVaultExplorerUrl ??
    (budgetVaultId ? `https://stellar.expert/explorer/testnet/contract/${budgetVaultId}` : null);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="fixed inset-x-0 bottom-0 top-auto z-40 m-0 max-h-[55vh] w-full max-w-none border-0 border-t border-violet-500/30 bg-slate-950/95 p-0 text-slate-100 shadow-2xl shadow-black/80 backdrop-blur-xl [&:not([open])]:hidden"
    >
      <div className="mx-auto flex max-h-[55vh] max-w-6xl flex-col px-6 py-4">
        {/* Drawer Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300 ring-1 ring-violet-400/30">
              <Terminal className="h-4 w-4" />
            </div>
            <div>
              <h2 id={titleId} className="text-xs font-semibold text-slate-100">
                Developer Inspector · HTTP 402 &amp; Soroban Contracts
              </h2>
              <p className="text-[11px] text-slate-400">
                Non-blocking drawer — keep unlocking above while traces stream in
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="rounded-full bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-slate-400 ring-1 ring-slate-800">
              {traces.length} {traces.length === 1 ? "event" : "events"}
            </span>
            {traces.length > 0 && (
              <button
                type="button"
                onClick={onClearTraces}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close developer drawer"
              className="cursor-pointer rounded-lg border border-slate-800 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Soroban Contracts Strip (3 Contracts) */}
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {/* 1. Ink402Splitter */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-900/70 px-3 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-violet-200">
                <Layers className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                <span className="truncate">Ink402Splitter</span>
              </div>
              <div className="truncate font-mono text-[10px] text-slate-400">
                {splitter
                  ? `${shortId(splitter.contractId)} · ${(splitter.feeBps / 100).toFixed(1)}%`
                  : "Testnet only"}
              </div>
            </div>
            {splitter && (
              <a
                href={splitter.explorerUrl}
                target="_blank"
                rel="noreferrer"
                title={`View Ink402Splitter (${splitter.contractId}) on Stellar Expert`}
                className="shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-violet-300"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>

          {/* 2. PasskeyAccount */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-900/70 px-3 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
                <Fingerprint className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="truncate">PasskeyAccount</span>
              </div>
              <div className="truncate font-mono text-[10px] text-slate-400">
                {passkeyWallet
                  ? shortId(passkeyWallet.contractId)
                  : splitter?.passkeyWasmHash
                    ? `WASM ${splitter.passkeyWasmHash.slice(0, 10)}…`
                    : "Not deployed yet"}
              </div>
            </div>
            {passkeyWallet && (
              <a
                href={passkeyWallet.explorerUrl}
                target="_blank"
                rel="noreferrer"
                title={`View PasskeyAccount (${passkeyWallet.contractId}) on Stellar Expert`}
                className="shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-amber-300"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>

          {/* 3. Ink402BudgetVault */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-900/70 px-3 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-sky-200">
                <Bot className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span className="truncate">Ink402BudgetVault</span>
              </div>
              <div className="truncate font-mono text-[10px] text-slate-400">
                {budgetVaultId ? shortId(budgetVaultId) : "Testnet only"}
              </div>
            </div>
            {budgetVaultUrl && (
              <a
                href={budgetVaultUrl}
                target="_blank"
                rel="noreferrer"
                title={`View Ink402BudgetVault (${budgetVaultId}) on Stellar Expert`}
                className="shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>

        {/* Scrollable Live HTTP 402 Trace Stream */}
        <div className="mt-3 flex-1 overflow-y-auto pr-1">
          {traces.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 px-4 py-6 text-center text-xs text-slate-400">
              Connect a wallet from the top-right switcher and unlock an item to inspect live HTTP
              402 headers and Stellar settlements here.
            </div>
          ) : (
            <div className="space-y-2">
              {traces.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 font-mono text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-1.5 py-0.5 font-bold ${
                          entry.status === 402
                            ? "bg-amber-400/20 text-amber-300"
                            : "bg-emerald-500/20 text-emerald-300"
                        }`}
                      >
                        {entry.status}
                      </span>
                      <span className="text-slate-200">{entry.step}</span>
                    </div>
                    <span className="text-[11px] text-slate-500">{entry.timestamp}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-slate-400">{entry.summary}</p>
                    {entry.explorerUrl && (
                      <a
                        href={entry.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-sky-400 underline hover:text-sky-300"
                      >
                        View on Stellar Expert
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
