import type { LedgerHardwareStatus, LedgerWebHidSigner } from "@ink402/signers";
import {
  Check,
  ChevronDown,
  Compass,
  Cpu,
  ExternalLink,
  Fingerprint,
  KeyRound,
  Loader2,
  PenTool,
  ShieldCheck,
  Smartphone,
  Terminal,
  Wallet,
} from "lucide-react";
import { useEffect, useRef } from "react";
import type { ActiveWalletSummary, WalletMode } from "../lib/format.js";
import type {
  LedgerAccountStatus,
  PasskeyWalletState,
  SplitterStatus,
} from "../lib/x402-client.js";
import { Ink402Wordmark } from "./Ink402Logo.js";

export interface NavbarProps {
  activeTab: "discover" | "studio";
  onSelectTab: (tab: "discover" | "studio") => void;
  devMode: boolean;
  onToggleDevMode: () => void;
  traceCount: number;
  splitterData?: SplitterStatus;
  activeWalletSummary: ActiveWalletSummary | null;
  activeWalletMode: WalletMode;
  walletMenuOpen: boolean;
  onWalletMenuOpenChange: (open: boolean) => void;
  passkeySupported: boolean;
  passkeyWallet: PasskeyWalletState | null;
  isProvisioningPasskey: boolean;
  onSelectPasskey: () => void;
  ledgerHwStatus: LedgerHardwareStatus;
  ledgerProductName: string | null;
  ledgerSigner: LedgerWebHidSigner | null;
  ledgerStatus: LedgerAccountStatus | null;
  isProbingLedger: boolean;
  isConnectingLedger: boolean;
  onSelectLedger: () => void;
  onOpenHardwareVault: () => void;
  verifiedHandle?: string | null;
  onOpenAccountModal: () => void;
  onOpenDevicesModal: () => void;
  onOpenRecoverModal: () => void;
}

export function Navbar({
  activeTab,
  onSelectTab,
  devMode,
  onToggleDevMode,
  traceCount,
  splitterData,
  activeWalletSummary,
  activeWalletMode,
  walletMenuOpen,
  onWalletMenuOpenChange,
  passkeySupported,
  passkeyWallet,
  isProvisioningPasskey,
  onSelectPasskey,
  ledgerHwStatus,
  ledgerProductName,
  ledgerSigner,
  ledgerStatus,
  isProbingLedger,
  isConnectingLedger,
  onSelectLedger,
  onOpenHardwareVault,
  verifiedHandle,
  onOpenAccountModal,
  onOpenDevicesModal,
  onOpenRecoverModal,
}: NavbarProps) {
  const walletMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!walletMenuOpen) return;
    function handleOutsideClick(event: MouseEvent) {
      if (walletMenuRef.current && !walletMenuRef.current.contains(event.target as Node)) {
        onWalletMenuOpenChange(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onWalletMenuOpenChange(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [walletMenuOpen, onWalletMenuOpenChange]);

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:gap-4 sm:px-6 sm:py-3.5">
        {/* Left: Brand + Primary 2-tab Nav */}
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => onSelectTab("discover")}
            className="flex cursor-pointer items-center text-left group"
          >
            <Ink402Wordmark className="h-8 w-auto transition group-hover:brightness-110 sm:h-9" />
            <span className="sr-only">ink402</span>
          </button>

          <nav
            aria-label="Primary navigation"
            className="flex items-center rounded-xl border border-slate-800/90 bg-slate-900/80 p-1"
          >
            <button
              type="button"
              onClick={() => onSelectTab("discover")}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === "discover"
                  ? "bg-slate-800 text-slate-50 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Compass className="h-3.5 w-3.5 text-amber-400" />
              Discover
            </button>
            <button
              type="button"
              onClick={() => onSelectTab("studio")}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === "studio"
                  ? "bg-slate-800 text-slate-50 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <PenTool className="h-3.5 w-3.5 text-amber-400" />
              Studio
            </button>
          </nav>
        </div>

        {/* Right: Unified Wallet Pill + Subtle Dev Toggle */}
        <div className="flex items-center gap-2.5">
          {devMode && splitterData?.active && splitterData.splitter && (
            <a
              href={splitterData.splitter.explorerUrl}
              target="_blank"
              rel="noreferrer"
              title={`Soroban Ink402Splitter ${splitterData.splitter.contractId} — ${splitterData.splitter.totalPayments} payments (${splitterData.splitter.totalVolumeUsdc} USDC)`}
              className="hidden md:inline-flex items-center gap-1.5 rounded-xl border border-violet-500/30 bg-violet-500/10 px-2.5 py-1.5 text-[11px] font-medium text-violet-200 transition hover:border-violet-400/60"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-violet-400" />
              <span>Splitter {(splitterData.splitter.feeBps / 100).toFixed(1)}%</span>
              <ExternalLink className="h-3 w-3 text-violet-300" />
            </a>
          )}

          {/* Live Account Balance — positioned to the left of the account pill so digits grow leftward without shifting controls */}
          {activeWalletSummary && !isProvisioningPasskey && (
            <output
              aria-label="Account balance"
              className="flex min-w-[4.5rem] items-center justify-end pl-2"
            >
              {activeWalletSummary.balance !== null ? (
                <span className="font-mono text-xs font-semibold tabular-nums text-slate-100">
                  ${Number(activeWalletSummary.balance).toFixed(2)}
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="skeleton-pill inline-block h-4 w-14 rounded-md"
                />
              )}
            </output>
          )}

          {/* Unified Account Type Pill */}
          <div ref={walletMenuRef} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={walletMenuOpen}
              onClick={() => onWalletMenuOpenChange(!walletMenuOpen)}
              className={`inline-flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                activeWalletSummary?.accent === "amber"
                  ? "border-amber-400/40 bg-amber-400/10 text-amber-100 hover:border-amber-400/70"
                  : activeWalletSummary?.accent === "sky"
                    ? "border-sky-400/40 bg-sky-500/10 text-sky-100 hover:border-sky-400/70"
                    : "border-amber-400/50 bg-amber-400 text-slate-950 hover:bg-amber-300"
              }`}
            >
              {isProvisioningPasskey ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : activeWalletSummary?.accent === "amber" ? (
                <Fingerprint className="h-4 w-4 text-amber-300" />
              ) : activeWalletSummary?.accent === "sky" ? (
                <Cpu className="h-4 w-4 text-sky-400" />
              ) : (
                <Wallet className="h-4 w-4" />
              )}

              <span>
                {isProvisioningPasskey
                  ? "Creating Safe…"
                  : activeWalletSummary
                    ? activeWalletSummary.label
                    : "Connect Account"}
              </span>

              <ChevronDown
                className={`h-3.5 w-3.5 opacity-70 transition-transform ${
                  walletMenuOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {walletMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-2 w-[calc(100vw-2rem)] max-w-80 origin-top-right rounded-2xl border border-slate-800 bg-slate-900/95 p-2 shadow-2xl shadow-black/60 backdrop-blur-xl sm:w-80"
              >
                <div className="flex items-center justify-between px-2.5 py-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Your Accounts
                  </span>
                </div>

                <div className="space-y-1">
                  {/* 1. Touch ID Passkey */}
                  {passkeySupported && (
                    <div
                      className={`flex items-center justify-between rounded-xl px-2.5 py-2 transition ${
                        activeWalletMode === "passkey" && passkeyWallet
                          ? "bg-amber-400/10 ring-1 ring-amber-400/30"
                          : "hover:bg-slate-800/80"
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isProvisioningPasskey}
                        onClick={() => {
                          onSelectPasskey();
                          onWalletMenuOpenChange(false);
                        }}
                        className="flex flex-1 cursor-pointer items-center gap-2.5 text-left disabled:opacity-60"
                      >
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-400/15 text-amber-300">
                          {isProvisioningPasskey ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Fingerprint className="h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                            <span>Touch ID Passkey</span>
                            {!passkeyWallet && (
                              <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
                                Recommended
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[10px] text-slate-400">
                            {passkeyWallet
                              ? `${passkeyWallet.contractId.slice(0, 8)}…${passkeyWallet.contractId.slice(-6)}`
                              : "Create biometric smart wallet"}
                          </div>
                        </div>
                      </button>
                      <div className="flex items-center gap-1">
                        {passkeyWallet && (
                          <a
                            href={passkeyWallet.explorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            title="View Passkey Smart Account on Stellar Expert"
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-amber-300"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                        {activeWalletMode === "passkey" && passkeyWallet && (
                          <Check className="h-4 w-4 text-amber-300" />
                        )}
                      </div>
                    </div>
                  )}

                  {/* 2. Ledger Hardware Wallet (live 4-state WebHID detection) */}
                  <div
                    className={`flex items-center justify-between rounded-xl px-2.5 py-2 transition ${
                      activeWalletMode === "ledger" && ledgerSigner && ledgerHwStatus === "ready"
                        ? "bg-sky-500/10 ring-1 ring-sky-400/30"
                        : ledgerHwStatus === "ready"
                          ? "hover:bg-slate-800/80"
                          : "opacity-75 hover:bg-slate-800/50"
                    }`}
                  >
                    <button
                      type="button"
                      disabled={ledgerHwStatus === "unsupported" || isConnectingLedger}
                      onClick={() => {
                        onSelectLedger();
                        onWalletMenuOpenChange(false);
                      }}
                      className="flex flex-1 cursor-pointer items-center gap-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <div
                        className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                          ledgerHwStatus === "ready"
                            ? "bg-sky-500/15 text-sky-400"
                            : ledgerHwStatus === "app_closed"
                              ? "bg-amber-400/15 text-amber-300"
                              : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {isProbingLedger || isConnectingLedger ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Cpu className="h-4 w-4" />
                        )}
                        <span
                          className={`absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-slate-900 ${
                            ledgerHwStatus === "ready"
                              ? "bg-emerald-400"
                              : ledgerHwStatus === "app_closed"
                                ? "bg-amber-400"
                                : "bg-slate-500"
                          }`}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                          <span>{ledgerProductName ?? "Ledger Nano S"}</span>
                          {ledgerHwStatus === "ready" && (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                              Ready
                            </span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[10px] text-slate-400">
                          {ledgerHwStatus === "ready" && ledgerSigner
                            ? ledgerStatus
                              ? `$${Number(ledgerStatus.balanceUsdc).toFixed(2)} · ${ledgerSigner.address.slice(0, 6)}…${ledgerSigner.address.slice(-4)}`
                              : `${ledgerSigner.address.slice(0, 6)}…${ledgerSigner.address.slice(-4)}`
                            : ledgerHwStatus === "app_closed"
                              ? "Plugged in · Open Stellar app"
                              : ledgerHwStatus === "unsupported"
                                ? "Requires Chrome or Edge"
                                : "Not connected · Plug in & pair"}
                        </div>
                      </div>
                    </button>
                    {activeWalletMode === "ledger" &&
                      ledgerSigner &&
                      ledgerHwStatus === "ready" && <Check className="h-4 w-4 text-sky-400" />}
                  </div>
                </div>

                <div className="mt-2 space-y-1 border-t border-slate-800 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenAccountModal();
                      onWalletMenuOpenChange(false);
                    }}
                    className="flex w-full cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-emerald-200"
                  >
                    <span className="inline-flex items-center gap-2">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                      {verifiedHandle ? `@${verifiedHandle}` : "Claim Verified @handle"}
                    </span>
                    <span className="text-[10px] text-slate-500">
                      {verifiedHandle ? "Verified ✓" : "Attest →"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onOpenDevicesModal();
                      onWalletMenuOpenChange(false);
                    }}
                    className="flex w-full cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-amber-200"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Smartphone className="h-3.5 w-3.5 text-amber-400" />
                      Devices &amp; Recovery
                    </span>
                    <span className="text-[10px] text-slate-500">QR / Backup →</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onOpenRecoverModal();
                      onWalletMenuOpenChange(false);
                    }}
                    className="flex w-full cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-emerald-200"
                  >
                    <span className="inline-flex items-center gap-2">
                      <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                      Recover from Backup Card
                    </span>
                    <span className="text-[10px] text-slate-500">Restore →</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onOpenHardwareVault();
                      onWalletMenuOpenChange(false);
                    }}
                    className="flex w-full cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-sky-200"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Cpu className="h-3.5 w-3.5 text-sky-400" />
                      Hardware wallet
                    </span>
                    <span className="text-[10px] text-slate-500">Manage →</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Subtle Dev Mode Toggle */}
          <button
            type="button"
            aria-expanded={devMode}
            onClick={onToggleDevMode}
            title="Toggle Developer Drawer (Soroban Contracts & Live HTTP 402 Trace)"
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-medium transition ${
              devMode
                ? "border-violet-400/50 bg-violet-500/15 text-violet-200"
                : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Dev</span>
            {traceCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] tabular-nums ${
                  devMode ? "bg-violet-400/25 text-violet-100" : "bg-slate-800 text-slate-300"
                }`}
              >
                {traceCount}
              </span>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
