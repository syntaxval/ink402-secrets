import type { PasskeySigner } from "@ink402/signers";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AtSign,
  CheckCircle2,
  ExternalLink,
  Fingerprint,
  Loader2,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  claimVerifiedHandle,
  resolveHandleOrWallet,
  type UserProfile,
} from "../lib/x402-client.js";

export interface AccountModalProps {
  open: boolean;
  onClose: () => void;
  activeAddress: string | null;
  signer: PasskeySigner | null;
  profile: UserProfile | null;
  onClaimed: (profile: UserProfile) => void;
}

export function AccountModal({
  open,
  onClose,
  activeAddress,
  signer,
  profile,
  onClaimed,
}: AccountModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const queryClient = useQueryClient();

  const [handleInput, setHandleInput] = useState(profile?.handle ?? "");
  const [displayName, setDisplayName] = useState(profile?.displayName ?? "");
  const [bio, setBio] = useState(profile?.bio ?? "");
  const [formError, setFormError] = useState<string | null>(null);

  // Cygnus-style bidirectional lookup state
  const [lookupQuery, setLookupQuery] = useState("");
  const [lookupResult, setLookupResult] = useState<{
    checked: boolean;
    found: boolean;
    profile?: UserProfile;
  }>({ checked: false, found: false });

  useEffect(() => {
    if (profile) {
      setHandleInput(profile.handle ?? "");
      setDisplayName(profile.displayName ?? "");
      setBio(profile.bio ?? "");
    }
  }, [profile]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const claimMutation = useMutation({
    mutationFn: async () => {
      if (!activeAddress || !signer) {
        throw new Error("Connect a Touch ID Passkey account first.");
      }
      return claimVerifiedHandle({
        walletAddress: activeAddress,
        signer,
        handle: handleInput,
        displayName: displayName || undefined,
        bio: bio || undefined,
      });
    },
    onSuccess: (res) => {
      setFormError(null);
      onClaimed(res.profile);
      void queryClient.invalidateQueries({ queryKey: ["my-profile"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      // Poll once after ~6s so the UI flips to "On-Chain Anchored" when Stellar closes the ledger
      if (res.anchoringInBackground) {
        setTimeout(() => {
          void queryClient.invalidateQueries({ queryKey: ["my-profile"] });
          void queryClient.invalidateQueries({ queryKey: ["catalog"] });
        }, 6500);
      }
    },
    onError: (err) => setFormError(err.message),
  });

  async function handleLookupSubmit(e: FormEvent) {
    e.preventDefault();
    if (!lookupQuery.trim()) return;
    const res = await resolveHandleOrWallet(lookupQuery);
    setLookupResult({ checked: true, found: res.found, profile: res.profile });
  }

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby={titleId}
      className="m-auto w-[calc(100%-1.5rem)] max-w-lg rounded-3xl border border-slate-800 bg-slate-950 p-0 text-slate-100 shadow-2xl shadow-black/80 backdrop:bg-slate-950/75 backdrop:backdrop-blur-sm [&:not([open])]:hidden"
      style={{ overscrollBehavior: "contain" }}
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 px-6 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div>
            <h1 id={titleId} className="text-sm font-semibold text-slate-100">
              Verified Identity &amp; Profile
            </h1>
            <p className="text-[11px] text-slate-400">Prove key ownership</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close identity modal"
          className="cursor-pointer rounded-lg border border-slate-800 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="max-h-[75vh] space-y-5 overflow-y-auto p-6">
        {/* Current Attestation Status Banner */}
        {profile?.handle && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <div>
                <div className="text-xs font-semibold text-emerald-200">
                  @{profile.handle}{" "}
                  <span className="font-normal text-emerald-300/80">
                    ·{" "}
                    {profile.attestationStatus === "anchored"
                      ? "On-Chain Verified"
                      : "Cryptographically Attested · anchoring…"}
                  </span>
                </div>
                <div className="font-mono text-[10px] text-slate-400">
                  {profile.walletAddress.slice(0, 10)}…{profile.walletAddress.slice(-6)}
                </div>
              </div>
            </div>
            {profile.anchorExplorerUrl && (
              <a
                href={profile.anchorExplorerUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
              >
                Stellar Proof
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        )}

        {formError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
          >
            {formError}
          </div>
        )}

        {/* Claim / Update Handle Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            claimMutation.mutate();
          }}
          className="space-y-3.5"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="account-handle" className="text-xs font-medium text-slate-300">
                Handle
              </label>
              <div className="relative">
                <AtSign className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  id="account-handle"
                  required
                  value={handleInput}
                  onChange={(e) =>
                    setHandleInput(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))
                  }
                  placeholder="yourname"
                  minLength={3}
                  maxLength={24}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 py-2 pl-8 pr-3 font-mono text-xs text-slate-100 placeholder:text-slate-500"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="account-display" className="text-xs font-medium text-slate-300">
                Display Name
              </label>
              <input
                id="account-display"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Alex Rivera"
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={claimMutation.isPending || !activeAddress || !signer}
            className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {claimMutation.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Signing attestation…
              </>
            ) : (
              <>
                <Fingerprint className="h-4 w-4" />
                {profile?.handle
                  ? `Re-attest @${handleInput || profile.handle}`
                  : `Sign & Claim @${handleInput || "handle"}`}
              </>
            )}
          </button>
          {!activeAddress && (
            <p className="text-center text-[11px] text-slate-500">
              Connect a Touch ID Passkey account first to sign your handle.
            </p>
          )}
        </form>

        {/* Bidirectional Handle <-> Wallet Resolver */}
        <div className="space-y-2.5 border-t border-slate-800/80 pt-4">
          <div className="text-xs font-semibold text-slate-200">
            Verify Any Creator (@handle ↔ Wallet ID)
          </div>
          <form onSubmit={handleLookupSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={lookupQuery}
                onChange={(e) => setLookupQuery(e.target.value)}
                placeholder="Type @handle or paste C… / G… address"
                className="w-full rounded-xl border border-slate-800 bg-slate-900 py-2 pl-8 pr-3 font-mono text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>
            <button
              type="submit"
              className="cursor-pointer rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700"
            >
              Resolve
            </button>
          </form>

          {lookupResult.checked && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                lookupResult.found && lookupResult.profile
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100"
                  : "border-slate-800 bg-slate-900/60 text-slate-400"
              }`}
            >
              {lookupResult.found && lookupResult.profile ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-200">
                      <CheckCircle2 className="h-3.5 w-3.5" />@{lookupResult.profile.handle}
                      {lookupResult.profile.displayName &&
                        lookupResult.profile.displayName !== `@${lookupResult.profile.handle}` && (
                          <span className="font-normal text-slate-300">
                            ({lookupResult.profile.displayName})
                          </span>
                        )}
                    </span>
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-200">
                      {lookupResult.profile.attestationStatus === "anchored"
                        ? "On-Chain Verified"
                        : "Attested"}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[10px] text-slate-400">
                    {lookupResult.profile.walletAddress}
                  </div>
                </div>
              ) : (
                <span>No verified identity found for “{lookupQuery}”.</span>
              )}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
