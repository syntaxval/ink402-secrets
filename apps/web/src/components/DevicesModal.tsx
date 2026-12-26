import { PasskeySigner } from "@ink402/signers";
import { StrKey } from "@stellar/stellar-sdk";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Fingerprint,
  KeyRound,
  Loader2,
  Pencil,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useId, useRef, useState } from "react";
import { deriveKeypairFromRecoveryPhrase, generateRecoveryPhrase } from "../lib/recovery-phrase.js";
import {
  addPasskeySignerOnChain,
  completePairingTicket,
  fetchPairingTicket,
  fetchPasskeySigners,
  type HttpTraceEntry,
  type PairingTicketState,
  type PasskeyWalletState,
  removePasskeySignerOnChain,
  startDevicePairing,
} from "../lib/x402-client.js";

const DEVICE_LABELS_STORAGE_KEY = "ink402_private_device_labels";

function loadPrivateLabels(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DEVICE_LABELS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function savePrivateLabel(signerId: string, label: string): Record<string, string> {
  const next = { ...loadPrivateLabels(), [signerId]: label };
  localStorage.setItem(DEVICE_LABELS_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export interface DevicesModalProps {
  open: boolean;
  onClose: () => void;
  passkeyWallet: PasskeyWalletState | null;
  onTrace: (entry: HttpTraceEntry) => void;
  onUpgradePasskey?: () => void;
  isUpgradingPasskey?: boolean;
}

export function DevicesModal({
  open,
  onClose,
  passkeyWallet,
  onTrace,
  onUpgradePasskey,
  isUpgradingPasskey,
}: DevicesModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const queryClient = useQueryClient();

  const [privateLabels, setPrivateLabels] = useState<Record<string, string>>(loadPrivateLabels);
  const [editingSignerId, setEditingSignerId] = useState<string | null>(null);
  const [editingLabelValue, setEditingLabelValue] = useState("");
  const [newDeviceName, setNewDeviceName] = useState("My phone");
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingExpiresAtMs, setPairingExpiresAtMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [pairingState, setPairingState] = useState<PairingTicketState | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedPhrase, setCopiedPhrase] = useState(false);
  const [recoveryCard, setRecoveryCard] = useState<{
    signerId: string;
    phrase: string;
    publicKey: string;
    secretKey: string;
    contractId: string;
    explorerUrl: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const signersQuery = useQuery({
    queryKey: ["passkey-signers", passkeyWallet?.contractId],
    queryFn: () => fetchPasskeySigners(passkeyWallet?.contractId ?? ""),
    enabled: open && Boolean(passkeyWallet?.contractId),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    retry: false,
  });

  // Live 1-second countdown while QR pairing code is active
  useEffect(() => {
    if (!open || !pairingCode || !pairingExpiresAtMs) return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= pairingExpiresAtMs) {
        setPairingCode(null);
        setPairingExpiresAtMs(null);
        setPairingState(null);
        setQrDataUrl(null);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [open, pairingCode, pairingExpiresAtMs]);

  // Poll pairing ticket every 2s while QR is active
  useEffect(() => {
    if (!open || !pairingCode) return;
    let active = true;
    const poll = async () => {
      try {
        const state = await fetchPairingTicket(pairingCode);
        if (!active) return;
        setPairingState(state);
        if (state.status === "completed") {
          setPairingCode(null);
        }
      } catch {
        if (active) {
          setPairingCode(null);
          setPairingState(null);
        }
      }
    };
    void poll();
    const id = setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [open, pairingCode]);

  const startPairingMutation = useMutation({
    mutationFn: async () => {
      if (!passkeyWallet) throw new Error("Create a Touch ID Passkey wallet first.");
      const started = await startDevicePairing({
        contractId: passkeyWallet.contractId,
        deviceLabel: newDeviceName || "Secondary device",
      });
      const pairUrl = `${window.location.origin}/?pair=${encodeURIComponent(started.code)}`;
      const qr = await QRCode.toDataURL(pairUrl, {
        width: 220,
        margin: 2,
        color: { dark: "#0f172a", light: "#f8fafc" },
      });
      return { started, qr };
    },
    onSuccess: ({ started, qr }) => {
      setErrorMsg(null);
      setPairingCode(started.code);
      setPairingExpiresAtMs(new Date(started.expiresAtIso).getTime());
      setQrDataUrl(qr);
      setPairingState(null);
    },
    onError: (err) => setErrorMsg(err.message),
  });

  const approvePairedDeviceMutation = useMutation({
    mutationFn: async () => {
      if (!passkeyWallet || !pairingState?.credentialId || !pairingState.publicKeyHex) {
        throw new Error("Waiting for the second device to register its passkey.");
      }
      const existingSigner = new PasskeySigner(
        passkeyWallet.contractId,
        passkeyWallet.credentialId,
      );
      const res = await addPasskeySignerOnChain({
        contractId: passkeyWallet.contractId,
        existingSigner,
        signerId: pairingState.credentialId,
        signerKind: "webauthn",
        publicKeyHex: pairingState.publicKeyHex,
      });
      await completePairingTicket({
        code: pairingState.code,
        txHash: res.txHash,
      });
      return {
        res,
        credentialId: pairingState.credentialId,
        label: pairingState.deviceLabel,
      };
    },
    onSuccess: ({ res, credentialId, label }) => {
      setErrorMsg(null);
      setPrivateLabels(savePrivateLabel(credentialId, label));
      setPairingCode(null);
      setPairingExpiresAtMs(null);
      setPairingState(null);
      setQrDataUrl(null);
      onTrace({
        id: crypto.randomUUID(),
        timestamp: new Date().toLocaleTimeString(),
        step: "PasskeyAccount.add_signer",
        status: 201,
        summary: `Approved "${label}" passkey on-chain ($0 gas, opaque tag on Soroban)`,
        explorerUrl: res.explorerUrl,
      });
      void queryClient.invalidateQueries({
        queryKey: ["passkey-signers", passkeyWallet?.contractId],
      });
    },
    onError: (err) => setErrorMsg(err.message),
  });

  const revokeSignerMutation = useMutation({
    mutationFn: async (signerId: string) => {
      if (!passkeyWallet) throw new Error("No Passkey wallet connected.");
      const existingSigner = new PasskeySigner(
        passkeyWallet.contractId,
        passkeyWallet.credentialId,
      );
      return removePasskeySignerOnChain({
        contractId: passkeyWallet.contractId,
        existingSigner,
        signerId,
      });
    },
    onSuccess: (res) => {
      setErrorMsg(null);
      onTrace({
        id: crypto.randomUUID(),
        timestamp: new Date().toLocaleTimeString(),
        step: "PasskeyAccount.remove_signer",
        status: 200,
        summary: "Revoked device signer on Soroban PasskeyAccount",
        explorerUrl: res.explorerUrl,
      });
      void queryClient.invalidateQueries({
        queryKey: ["passkey-signers", passkeyWallet?.contractId],
      });
    },
    onError: (err) => setErrorMsg(err.message),
  });

  const createRecoveryCardMutation = useMutation({
    mutationFn: async () => {
      if (!passkeyWallet) throw new Error("Create a Touch ID Passkey wallet first.");
      // Generate a 12-word BIP-39 / SEP-0005 recovery phrase purely in the browser (never sent to server!)
      const phrase = generateRecoveryPhrase();
      const { publicKey, secretKey } = await deriveKeypairFromRecoveryPhrase(phrase, 0);
      const rawPubBytes = StrKey.decodeEd25519PublicKey(publicKey);
      const publicKeyHex = Array.from(rawPubBytes, (b) => b.toString(16).padStart(2, "0")).join("");
      const signerId = `recovery-${publicKey.slice(-8).toLowerCase()}`;

      const existingSigner = new PasskeySigner(
        passkeyWallet.contractId,
        passkeyWallet.credentialId,
      );
      const res = await addPasskeySignerOnChain({
        contractId: passkeyWallet.contractId,
        existingSigner,
        signerId,
        signerKind: "ed25519",
        publicKeyHex,
      });

      return {
        signerId,
        phrase,
        publicKey,
        secretKey,
        contractId: passkeyWallet.contractId,
        explorerUrl: res.explorerUrl,
      };
    },
    onSuccess: (card) => {
      setErrorMsg(null);
      setPrivateLabels(savePrivateLabel(card.signerId, "Emergency recovery card"));
      setRecoveryCard(card);
      onTrace({
        id: crypto.randomUUID(),
        timestamp: new Date().toLocaleTimeString(),
        step: "PasskeyAccount.add_signer (Ed25519)",
        status: 201,
        summary: "Registered 1-time Emergency Recovery Card on Soroban PasskeyAccount",
        explorerUrl: card.explorerUrl,
      });
      void queryClient.invalidateQueries({
        queryKey: ["passkey-signers", passkeyWallet?.contractId],
      });
    },
    onError: (err) => setErrorMsg(err.message),
  });

  function downloadRecoveryCard() {
    if (!recoveryCard) return;
    const words = recoveryCard.phrase.split(" ");
    const numberedWords = words.map((w, idx) => `${String(idx + 1).padStart(2, " ")}. ${w}`);
    const text = [
      "ink402: EMERGENCY RECOVERY CARD (KEEP OFFLINE AND PRIVATE)",
      "===========================================================",
      `Account Safe ID:        ${recoveryCard.contractId}`,
      `Recovery Signer ID:     ${recoveryCard.signerId}`,
      "",
      "12-word recovery phrase (keep in exact order):",
      `12-word recovery phrase: ${recoveryCard.phrase}`,
      "",
      ...numberedWords,
      "",
      "Advanced backup key (derived from the 12 words above):",
      `Recovery Public Key:    ${recoveryCard.publicKey}`,
      `Recovery Secret Key:    ${recoveryCard.secretKey}`,
      "",
      "Store this card offline on paper or in a password manager.",
      "Anyone with these 12 words can restore access to your safe.",
    ].join("\n");
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ink402-recovery-card-${recoveryCard.contractId.slice(0, 8)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const pairUrl = pairingCode
    ? `${window.location.origin}/?pair=${encodeURIComponent(pairingCode)}`
    : null;
  const pairingRemSec =
    pairingExpiresAtMs !== null ? Math.max(0, Math.ceil((pairingExpiresAtMs - nowMs) / 1000)) : 0;
  const pairingCountdown = `${Math.floor(pairingRemSec / 60)}:${String(pairingRemSec % 60).padStart(2, "0")}`;
  const isLegacyV1Contract = signersQuery.isError;
  const signers = signersQuery.data ?? [];

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby={titleId}
      className="m-auto w-[calc(100%-1.5rem)] max-w-xl rounded-3xl border border-slate-800 bg-slate-950 p-0 text-slate-100 shadow-2xl shadow-black/80 backdrop:bg-slate-950/75 backdrop:backdrop-blur-sm [&:not([open])]:hidden"
      style={{ overscrollBehavior: "contain" }}
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 px-6 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/30">
            <Smartphone className="h-4 w-4" />
          </div>
          <div>
            <h1 id={titleId} className="text-sm font-semibold text-slate-100">
              Devices &amp; emergency recovery
            </h1>
            <p className="text-[11px] text-slate-400">
              Manage your linked devices and offline backup. Device nicknames stay private.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close devices modal"
          className="cursor-pointer rounded-lg border border-slate-800 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="max-h-[78vh] space-y-5 overflow-y-auto p-6">
        {!passkeyWallet ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5 text-center text-xs text-slate-400">
            Create or switch to a <strong className="text-amber-300">Touch ID Passkey</strong>{" "}
            wallet first to manage multi-device passkeys and recovery cards.
          </div>
        ) : (
          <>
            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
              >
                {errorMsg}
              </div>
            )}

            {/* 1. Active On-Chain Signers */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Authorized keys ({signers.length})
                  </h2>
                  <button
                    type="button"
                    onClick={() => void signersQuery.refetch()}
                    disabled={signersQuery.isFetching}
                    title="Refresh on-chain signers from Soroban"
                    className="cursor-pointer rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${signersQuery.isFetching ? "animate-spin" : ""}`}
                    />
                  </button>
                </div>
                <a
                  href={passkeyWallet.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[10px] text-amber-300 hover:underline"
                >
                  {passkeyWallet.contractId.slice(0, 8)}…{passkeyWallet.contractId.slice(-5)}
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              {signersQuery.isLoading ? (
                <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-900/40 py-6 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Checking your authorized keys…
                </div>
              ) : isLegacyV1Contract ? (
                <div className="space-y-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
                  <p className="leading-relaxed">
                    Your current passkey wallet uses v1 (single-key). Deploy a v2 multi-passkey safe
                    to add QR device pairing and recovery cards.
                  </p>
                  {onUpgradePasskey && (
                    <button
                      type="button"
                      onClick={onUpgradePasskey}
                      disabled={isUpgradingPasskey}
                      className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-60"
                    >
                      {isUpgradingPasskey ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Deploying v2 multi-passkey safe…
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-4 w-4" />
                          Upgrade to v2 multi-passkey safe ($500 testnet)
                        </>
                      )}
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {signers.map((s, idx) => {
                    const isCurrent = s.signerId === passkeyWallet.credentialId;
                    const defaultLabel =
                      s.kind === "ed25519"
                        ? "Emergency recovery card"
                        : idx === 0
                          ? "Primary passkey"
                          : `Passkey #${idx + 1}`;
                    const displayLabel = privateLabels[s.signerId] ?? defaultLabel;
                    const isEditing = editingSignerId === s.signerId;
                    const isLastSigner = signers.length <= 1;
                    return (
                      <div
                        key={s.signerId}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <div
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                              s.kind === "ed25519"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : "bg-amber-400/15 text-amber-300"
                            }`}
                          >
                            {s.kind === "ed25519" ? (
                              <KeyRound className="h-4 w-4" />
                            ) : (
                              <Fingerprint className="h-4 w-4" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            {isEditing ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  const trimmed = editingLabelValue.trim();
                                  if (trimmed) {
                                    setPrivateLabels(savePrivateLabel(s.signerId, trimmed));
                                  }
                                  setEditingSignerId(null);
                                }}
                                className="flex items-center gap-1.5"
                              >
                                <input
                                  type="text"
                                  value={editingLabelValue}
                                  onChange={(e) => setEditingLabelValue(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape") setEditingSignerId(null);
                                  }}
                                  placeholder={defaultLabel}
                                  maxLength={48}
                                  className="w-full max-w-[190px] rounded-lg border border-amber-400/50 bg-slate-950 px-2 py-0.5 text-xs text-slate-100 focus:outline-none"
                                />
                                <button
                                  type="submit"
                                  aria-label="Save key name"
                                  className="cursor-pointer rounded-md bg-amber-400/20 p-1 text-amber-300 hover:bg-amber-400/30"
                                >
                                  <Check className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Cancel rename"
                                  onClick={() => setEditingSignerId(null)}
                                  className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </form>
                            ) : (
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                                <span className="truncate">{displayLabel}</span>
                                <button
                                  type="button"
                                  aria-label={`Rename ${displayLabel}`}
                                  title="Rename key (saved privately in this browser)"
                                  onClick={() => {
                                    setEditingSignerId(s.signerId);
                                    setEditingLabelValue(displayLabel);
                                  }}
                                  className="cursor-pointer rounded p-0.5 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                {isCurrent && (
                                  <span className="shrink-0 rounded bg-amber-400/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
                                    This device
                                  </span>
                                )}
                              </div>
                            )}
                            <div className="truncate font-mono text-[10px] text-slate-500">
                              {s.kind === "ed25519" ? "Ed25519 backup" : "WebAuthn P-256"} ·{" "}
                              {s.signerId.slice(0, 14)}…
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isLastSigner || revokeSignerMutation.isPending}
                          title={
                            isLastSigner
                              ? "Add a second device or recovery card before revoking your last key"
                              : "Revoke this key on-chain"
                          }
                          onClick={() => revokeSignerMutation.mutate(s.signerId)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 className="h-3 w-3" />
                          Revoke
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 2. Add Another Device via QR Code */}
            <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
              <div className="flex items-center gap-2">
                <QrCode className="h-4 w-4 text-sky-400" />
                <h2 className="text-xs font-semibold text-slate-100">Add another device</h2>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-400">
                Scan the QR code in Safari or Chrome on your second device, with no app to install.
                Then confirm with Touch ID here to authorize it on-chain.
              </p>

              {!pairingCode ? (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newDeviceName}
                    onChange={(e) => setNewDeviceName(e.target.value)}
                    placeholder="Private nickname (e.g. iPhone)"
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => startPairingMutation.mutate()}
                    disabled={startPairingMutation.isPending || isLegacyV1Contract}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-sky-400 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {startPairingMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <QrCode className="h-3.5 w-3.5" />
                    )}
                    Show QR
                  </button>
                </div>
              ) : pairingState?.status === "device_ready" ? (
                <div className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5">
                  <div className="text-xs font-semibold text-emerald-200">
                    "{pairingState.deviceLabel}" registered its passkey.
                  </div>
                  <p className="text-[11px] text-slate-300">
                    Tap Touch ID on this device to authorize it on your digital safe ($0 fees).
                  </p>
                  <button
                    type="button"
                    onClick={() => approvePairedDeviceMutation.mutate()}
                    disabled={approvePairedDeviceMutation.isPending}
                    className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-400 px-4 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-60"
                  >
                    {approvePairedDeviceMutation.isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Authorizing device…
                      </>
                    ) : (
                      <>
                        <Fingerprint className="h-4 w-4" />
                        Approve "{pairingState.deviceLabel}" with Touch ID
                      </>
                    )}
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/80 p-4">
                  {qrDataUrl && (
                    <img
                      src={qrDataUrl}
                      alt="QR code to pair another device"
                      className="h-44 w-44 rounded-xl bg-white p-1.5"
                    />
                  )}
                  <div className="flex items-center gap-2 text-[11px] text-sky-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Waiting for "{newDeviceName || "Secondary device"}" to scan…</span>
                    <span className="rounded-full bg-slate-900 px-2 py-0.5 font-mono text-[10px] tabular-nums text-amber-300 ring-1 ring-slate-800">
                      {pairingCountdown}
                    </span>
                  </div>
                  {pairUrl && (
                    <div className="flex w-full items-center gap-2">
                      <input
                        readOnly
                        value={pairUrl}
                        className="flex-1 truncate rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-[10px] text-slate-400"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(pairUrl);
                          setCopiedLink(true);
                          setTimeout(() => setCopiedLink(false), 2000);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700"
                      >
                        {copiedLink ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedLink ? "Copied" : "Copy"}
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPairingCode(null);
                      setQrDataUrl(null);
                    }}
                    className="cursor-pointer text-[11px] text-slate-500 hover:text-slate-300"
                  >
                    Cancel pairing
                  </button>
                </div>
              )}
            </section>

            {/* 3. Emergency Recovery Card (12-Word Recovery Phrase) */}
            <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-emerald-400" />
                <h2 className="text-xs font-semibold text-slate-100">
                  12-word emergency recovery card
                </h2>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-400">
                Creates a 12-word recovery phrase in your browser. It never leaves your device, and
                lets you restore your safe if you lose all your devices.
              </p>

              {recoveryCard ? (
                <div className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-emerald-200">
                      Recovery phrase active
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(recoveryCard.phrase);
                        setCopiedPhrase(true);
                        setTimeout(() => setCopiedPhrase(false), 2000);
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-emerald-400/30 bg-slate-950/60 px-2 py-1 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20"
                    >
                      {copiedPhrase ? (
                        <Check className="h-3 w-3 text-emerald-300" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedPhrase ? "Copied" : "Copy 12 words"}
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px]">
                    {recoveryCard.phrase
                      .split(" ")
                      .map((word, idx) => ({ slot: idx + 1, word }))
                      .map((entry) => (
                        <div
                          key={`word-${entry.slot}`}
                          className="flex items-center gap-1.5 rounded-lg border border-emerald-500/20 bg-slate-950/75 px-2 py-1.5"
                        >
                          <span className="w-4 text-right text-[10px] text-slate-500">
                            {entry.slot}.
                          </span>
                          <span className="font-medium text-slate-100">{entry.word}</span>
                        </div>
                      ))}
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={downloadRecoveryCard}
                      className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-400 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-300"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download recovery card (.txt)
                    </button>
                    <a
                      href={recoveryCard.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/30 px-3 py-2 text-xs text-emerald-200 hover:bg-emerald-500/20"
                    >
                      Proof
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => createRecoveryCardMutation.mutate()}
                  disabled={createRecoveryCardMutation.isPending || isLegacyV1Contract}
                  className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {createRecoveryCardMutation.isPending ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Confirm on your device…
                    </>
                  ) : (
                    <>
                      <KeyRound className="h-4 w-4" />
                      Generate 12-word recovery card
                    </>
                  )}
                </button>
              )}
            </section>
          </>
        )}
      </div>
    </dialog>
  );
}
