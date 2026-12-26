import type { CatalogItemPreview } from "@ink402/shared";
import {
  checkPasskeySupport,
  isWebHidSupported,
  type LedgerHardwareStatus,
  LedgerWebHidSigner,
  PasskeySigner,
  SessionKeySigner,
  subscribeLedgerHidEvents,
} from "@ink402/signers";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PenTool, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountModal } from "./components/AccountModal.js";
import { CatalogCard } from "./components/CatalogCard.js";
import { CatalogSkeletonGrid } from "./components/CatalogSkeletonGrid.js";
import { CreatorStudio } from "./components/CreatorStudio.js";
import { SafeCreationProgress } from "./components/DelightProgress.js";
import { DevInspectorDrawer } from "./components/DevInspectorDrawer.js";
import { DevicesModal } from "./components/DevicesModal.js";
import { DiscoverHero } from "./components/DiscoverHero.js";
import { HardwareVaultDrawer } from "./components/HardwareVaultDrawer.js";
import { Navbar } from "./components/Navbar.js";
import { PairDevicePage } from "./components/PairDevicePage.js";
import { RecoverWalletModal } from "./components/RecoverWalletModal.js";
import { SecretViewerModal } from "./components/SecretViewerModal.js";
import { type ToastItem, type ToastVariant, ToastViewport } from "./components/ToastViewport.js";
import {
  type ActiveWalletSummary,
  type CategoryFilter,
  getEffectiveTipUsdc,
  type StudioSection,
  type WalletMode,
} from "./lib/format.js";
import { usePersistedState } from "./lib/use-persisted-state.js";
import {
  hydrateWalletState,
  type PersistedLedgerMeta,
  persistLedgerMeta,
  persistWalletMode,
  STORAGE_KEYS,
} from "./lib/wallet-storage.js";
import {
  type ActivatedAgentSession,
  type AgentBudgetPolicy,
  activateLedgerTestnetUsdc,
  approveAgentBudgetWithLedger,
  ensureSignedIn,
  fetchAgentBudget,
  fetchCatalog,
  fetchDemoBalance,
  fetchLedgerStatus,
  fetchMyProfile,
  fetchSplitterStatus,
  type HttpTraceEntry,
  type LedgerAccountStatus,
  type PasskeyWalletState,
  provisionPasskeyWallet,
  type SafeCreationStage,
  type UnlockResult,
  type UnlockStage,
  unlockItemWithX402,
} from "./lib/x402-client.js";

const VALID_TABS = new Set(["discover", "studio"]);
const VALID_STUDIO_SECTIONS = new Set(["manage", "publish", "verify"]);
const VALID_CATEGORIES = new Set(["all", "owned"]);

function isActiveTab(value: string): value is "discover" | "studio" {
  return VALID_TABS.has(value);
}

function isStudioSection(value: string): value is StudioSection {
  return VALID_STUDIO_SECTIONS.has(value);
}

function isCategoryFilter(value: string): value is CategoryFilter {
  return VALID_CATEGORIES.has(value);
}

export function App() {
  const queryClient = useQueryClient();

  // Synchronously hydrate persisted account state so frame 0 already has the
  // active account, accent color, and address without any primary-button flash.
  const [initialWalletState] = useState(hydrateWalletState);

  // Account & signer state
  const [passkeyWallet, setPasskeyWallet] = useState<PasskeyWalletState | null>(
    initialWalletState.passkeyWallet,
  );
  const [passkeySupported, setPasskeySupported] = useState(
    () => typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined",
  );
  const [viewerTarget, setViewerTarget] = useState<{
    item: CatalogItemPreview;
    unlocked: UnlockResult;
  } | null>(null);
  const [ledgerMeta, setLedgerMeta] = useState<PersistedLedgerMeta | null>(
    initialWalletState.ledgerMeta,
  );
  const [ledgerSigner, setLedgerSigner] = useState<LedgerWebHidSigner | null>(null);
  const [ledgerStatus, setLedgerStatus] = useState<LedgerAccountStatus | null>(null);
  const [ledgerHwStatus, setLedgerHwStatus] = useState<LedgerHardwareStatus>(() =>
    isWebHidSupported() ? "disconnected" : "unsupported",
  );
  const [ledgerProductName, setLedgerProductName] = useState<string | null>(
    initialWalletState.ledgerMeta?.productName ?? null,
  );
  const [isProbingLedger, setIsProbingLedger] = useState(false);
  const ledgerProbeInFlight = useRef(false);
  const [agentSession, setAgentSession] = useState<ActivatedAgentSession | null>(
    initialWalletState.agentSession,
  );
  const [agentPolicy, setAgentPolicy] = useState<AgentBudgetPolicy | null>(
    initialWalletState.agentSession?.policy ?? null,
  );
  const [activeWalletMode, setActiveWalletMode] = useState<WalletMode>(
    initialWalletState.activeWalletMode,
  );
  const [budgetTotalCap, setBudgetTotalCap] = useState("5.00");
  const [budgetPerTxCap, setBudgetPerTxCap] = useState("0.60");

  const selectWalletMode = useCallback((mode: WalletMode) => {
    setActiveWalletMode(mode);
    persistWalletMode(mode);
  }, []);

  // Refs to read latest accounts inside stable callbacks without re-triggering hardware probes
  const passkeyWalletRef = useRef(passkeyWallet);
  passkeyWalletRef.current = passkeyWallet;
  const agentSessionRef = useRef(agentSession);
  agentSessionRef.current = agentSession;

  // Navigation, drawers & discovery state (persisted synchronously across reloads)
  const [activeTab, setActiveTab] = usePersistedState<"discover" | "studio">(
    STORAGE_KEYS.activeTab,
    "discover",
    isActiveTab,
  );
  const [studioSection, setStudioSection] = usePersistedState<StudioSection>(
    STORAGE_KEYS.studioSection,
    "manage",
    isStudioSection,
  );
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [showLedgerConsole, setShowLedgerConsole] = useState(false);
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [showDevicesModal, setShowDevicesModal] = useState(false);
  const [showRecoverModal, setShowRecoverModal] = useState(false);
  const [pairCode, setPairCode] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("pair");
  });
  const [devMode, setDevMode] = useState(false);
  const [categoryFilter, setCategoryFilter] = usePersistedState<CategoryFilter>(
    STORAGE_KEYS.categoryFilter,
    "all",
    isCategoryFilter,
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((message: string, variant: ToastVariant = "info") => {
    const trimmed = message.trim();
    if (!trimmed) return;
    setToasts((prev) => {
      // Deduplicate identical active toasts so repeated clicks don't spam the stack
      const existing = prev.find((t) => t.variant === variant && t.message === trimmed);
      if (existing) return prev;
      const next: ToastItem = {
        id: crypto.randomUUID(),
        message: trimmed,
        variant,
        durationMs: variant === "error" ? null : 5000,
      };
      return [...prev.slice(-3), next];
    });
  }, []);

  const setErrorBanner = useCallback(
    (message: string | null) => {
      if (message === null) {
        setToasts((prev) => prev.filter((t) => t.variant !== "error"));
      } else {
        pushToast(message, "error");
      }
    },
    [pushToast],
  );

  // Storefront entitlements, unlocked media, tips & dev traces
  const [entitlements, setEntitlements] = useState<Record<string, string>>(
    initialWalletState.entitlements,
  );
  const [unlockedMap, setUnlockedMap] = useState<Record<string, UnlockResult>>({});
  const [unlockingSlug, setUnlockingSlug] = useState<string | null>(null);
  const [unlockStage, setUnlockStage] = useState<UnlockStage | null>(null);
  const [safeCreationStage, setSafeCreationStage] = useState<SafeCreationStage | null>(null);
  const [tipBySlug, setTipBySlug] = useState<Record<string, string>>({});
  const [traces, setTraces] = useState<HttpTraceEntry[]>([]);

  const probeLedgerHardware = useCallback(async () => {
    if (ledgerProbeInFlight.current) return;
    ledgerProbeInFlight.current = true;
    setIsProbingLedger(true);
    try {
      const result = await LedgerWebHidSigner.probePaired();
      setLedgerHwStatus(result.status);
      if (result.productName) {
        setLedgerProductName(result.productName);
      }
      if (result.status === "ready" && result.signer) {
        setLedgerSigner(result.signer);
        const meta: PersistedLedgerMeta = {
          address: result.signer.address,
          productName: result.productName ?? null,
        };
        setLedgerMeta(meta);
        persistLedgerMeta(meta);
        const status = await fetchLedgerStatus(result.signer.address);
        setLedgerStatus(status);
        queryClient.setQueryData(
          ["wallet-balance", "ledger", result.signer.address],
          status.balanceUsdc,
        );
      } else {
        setLedgerSigner(null);
        setActiveWalletMode((mode) => {
          if (mode !== "ledger") return mode;
          if (passkeyWalletRef.current) return "passkey";
          if (agentSessionRef.current) return "agent";
          return "passkey";
        });
      }
    } finally {
      ledgerProbeInFlight.current = false;
      setIsProbingLedger(false);
    }
  }, [queryClient]);

  useEffect(() => {
    void probeLedgerHardware();
    return subscribeLedgerHidEvents(() => {
      void probeLedgerHardware();
    });
  }, [probeLedgerHardware]);

  useEffect(() => {
    if (walletMenuOpen || showLedgerConsole) {
      void probeLedgerHardware();
    }
  }, [walletMenuOpen, showLedgerConsole, probeLedgerHardware]);

  const activeAddress =
    activeWalletMode === "ledger" && (ledgerSigner?.address ?? ledgerMeta?.address)
      ? (ledgerSigner?.address ?? ledgerMeta?.address ?? null)
      : activeWalletMode === "agent" && agentSession
        ? agentSession.agentAddress
        : activeWalletMode === "passkey" && passkeyWallet
          ? passkeyWallet.contractId
          : (passkeyWallet?.contractId ?? agentSession?.agentAddress ?? null);

  const signer = useMemo<SessionKeySigner | PasskeySigner | LedgerWebHidSigner | null>(() => {
    if (activeWalletMode === "ledger" && ledgerSigner) {
      return ledgerSigner;
    }
    if (activeWalletMode === "agent" && agentSession) {
      return new SessionKeySigner(agentSession.agentSecretKey);
    }
    if (passkeyWallet) {
      return new PasskeySigner(passkeyWallet.contractId, passkeyWallet.credentialId);
    }
    return null;
  }, [activeWalletMode, ledgerSigner, agentSession, passkeyWallet]);

  const activeSignerMode =
    activeWalletMode === "ledger" && ledgerSigner
      ? ("ledger-clear" as const)
      : activeWalletMode === "agent" && agentSession
        ? ("agent-vault" as const)
        : ("passkey" as const);

  // Refine passkey platform-authenticator capability & refresh saved agent policy in background
  useEffect(() => {
    void checkPasskeySupport().then((caps) => setPasskeySupported(caps.supported));
    if (initialWalletState.agentSession) {
      void fetchAgentBudget(initialWalletState.agentSession.agentAddress).then((pol) => {
        if (pol) setAgentPolicy(pol);
      });
    }
  }, [initialWalletState.agentSession]);

  // Live wallet balance — never displays stale localStorage balances before the live fetch completes
  const walletBalanceQuery = useQuery({
    queryKey: ["wallet-balance", activeWalletMode, activeAddress],
    enabled: Boolean(activeAddress),
    staleTime: 10_000,
    queryFn: async (): Promise<string> => {
      if (!activeAddress) throw new Error("No active wallet");
      if (activeWalletMode === "agent") {
        const policy = await fetchAgentBudget(activeAddress);
        if (policy) {
          setAgentPolicy(policy);
          return policy.remainingUsdc;
        }
        return "0.00";
      }
      if (activeWalletMode === "ledger") {
        const status = await fetchLedgerStatus(activeAddress);
        setLedgerStatus(status);
        return status.balanceUsdc;
      }
      return fetchDemoBalance(activeAddress);
    },
  });

  const liveBalanceUsdc = walletBalanceQuery.data ?? null;

  const profileQuery = useQuery({
    queryKey: ["my-profile", activeAddress],
    queryFn: () => fetchMyProfile(activeAddress ?? undefined),
    staleTime: 15_000,
  });
  const signedIn = Boolean(activeAddress) && profileQuery.data?.authenticated === true;

  // Purchases only show for a signed-in wallet, so reload when that changes
  const catalogQuery = useQuery({
    queryKey: ["catalog", activeAddress, signedIn],
    queryFn: () => fetchCatalog(activeAddress ?? undefined),
    placeholderData: keepPreviousData,
  });

  const splitterQuery = useQuery({
    queryKey: ["splitter-status"],
    queryFn: fetchSplitterStatus,
    staleTime: 30_000,
  });

  // Reset in-memory unlocked content whenever the active wallet changes
  useEffect(() => {
    void activeAddress;
    setUnlockedMap({});
  }, [activeAddress]);

  // Auto-load owned items for the currently active wallet (zero clicks!)
  useEffect(() => {
    if (!catalogQuery.data || !activeAddress) return;
    let cancelled = false;
    for (const item of catalogQuery.data) {
      if (!item.unlocked || unlockedMap[item.slug]) continue;
      const headers: Record<string, string> = {
        "X-Payer-Address": activeAddress,
      };
      const token = entitlements[item.slug];
      if (token) {
        headers["X-Entitlement-Token"] = token;
      }

      void fetch(`/api/items/${encodeURIComponent(item.slug)}`, { headers })
        .then(async (res) => {
          if (!res.ok || cancelled) return;
          const data = (await res.json()) as UnlockResult;
          setUnlockedMap((prev) => (prev[item.slug] ? prev : { ...prev, [item.slug]: data }));
        })
        .catch(() => {
          // Ignore transient fetch errors on auto-restore
        });
    }
    return () => {
      cancelled = true;
    };
  }, [catalogQuery.data, activeAddress, entitlements, unlockedMap]);

  const signInMutation = useMutation({
    mutationFn: async () => {
      if (signer) await ensureSignedIn(signer);
    },
    onSuccess: () => {
      setErrorBanner(null);
      void queryClient.invalidateQueries({ queryKey: ["my-profile"] });
    },
    onError: (err) => setErrorBanner(err.message),
  });

  const connectLedgerMutation = useMutation({
    mutationFn: async () => {
      const connected = await LedgerWebHidSigner.connect();
      const status = await fetchLedgerStatus(connected.address);
      return { connected, status };
    },
    onSuccess: ({ connected, status }) => {
      setErrorBanner(null);
      setLedgerSigner(connected);
      setLedgerStatus(status);
      setLedgerHwStatus("ready");
      setLedgerProductName(connected.productName);
      const meta: PersistedLedgerMeta = {
        address: connected.address,
        productName: connected.productName,
      };
      setLedgerMeta(meta);
      persistLedgerMeta(meta);
      selectWalletMode("ledger");
      queryClient.setQueryData(["wallet-balance", "ledger", connected.address], status.balanceUsdc);
      setTraces((prev) => [
        {
          id: crypto.randomUUID(),
          timestamp: new Date().toLocaleTimeString(),
          step: "WebHID Ledger Connect",
          status: 200,
          summary: `Connected ${connected.productName} (Stellar App v${connected.appConfig.version}) • ${connected.address.slice(0, 8)}… (${status.balanceUsdc} USDC)`,
        },
        ...prev,
      ]);
    },
    onError: (err) => setErrorBanner(err.message),
  });

  const activateLedgerUsdcMutation = useMutation({
    mutationFn: async () => {
      if (!ledgerSigner) throw new Error("Connect your Ledger first.");
      const res = await activateLedgerTestnetUsdc(ledgerSigner);
      const status = await fetchLedgerStatus(ledgerSigner.address);
      return { res, status };
    },
    onSuccess: ({ res, status }) => {
      setErrorBanner(null);
      setLedgerStatus(status);
      if (ledgerSigner) {
        queryClient.setQueryData(
          ["wallet-balance", "ledger", ledgerSigner.address],
          status.balanceUsdc,
        );
      }
      setTraces((prev) => [
        {
          id: crypto.randomUUID(),
          timestamp: new Date().toLocaleTimeString(),
          step: "POST /api/ledger/complete-trustline",
          status: 201,
          summary: "Ledger clear-signed USDC trustline & received 500.00 Testnet USDC!",
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${res.fundTxHash}`,
        },
        ...prev,
      ]);
    },
    onError: (err) => setErrorBanner(err.message),
  });

  const approveBudgetMutation = useMutation({
    mutationFn: async () => {
      if (!ledgerSigner) throw new Error("Connect your Ledger Nano S first.");
      const activated = await approveAgentBudgetWithLedger({
        ledger: ledgerSigner,
        totalCapUsdc: budgetTotalCap,
        perTxCapUsdc: budgetPerTxCap,
        durationHours: 24,
      });
      const status = await fetchLedgerStatus(ledgerSigner.address);
      return { activated, status };
    },
    onSuccess: ({ activated, status }) => {
      setErrorBanner(null);
      setLedgerStatus(status);
      setAgentSession(activated);
      setAgentPolicy(activated.policy);
      selectWalletMode("agent");
      queryClient.setQueryData(
        ["wallet-balance", "agent", activated.agentAddress],
        activated.policy.remainingUsdc,
      );
      localStorage.setItem(STORAGE_KEYS.agentSession, JSON.stringify(activated));
      setTraces((prev) => [
        {
          id: crypto.randomUUID(),
          timestamp: new Date().toLocaleTimeString(),
          step: "POST /api/budget/activate",
          status: 201,
          summary: `Ledger approved ${activated.policy.totalCapUsdc} USDC Soroban BudgetVault (per-tx cap: ${activated.policy.perTxCapUsdc} USDC) for AI Agent ${activated.agentAddress.slice(0, 8)}…`,
          explorerUrl: activated.createExplorerUrl,
        },
        ...prev,
      ]);
    },
    onError: (err) => setErrorBanner(err.message),
  });

  const startPasskeyMutation = useMutation({
    mutationFn: async () => {
      try {
        return await provisionPasskeyWallet((stage) => setSafeCreationStage(stage));
      } finally {
        setSafeCreationStage(null);
      }
    },
    onSuccess: (wallet) => {
      setErrorBanner(null);
      setPasskeyWallet(wallet);
      selectWalletMode("passkey");
      queryClient.setQueryData(
        ["wallet-balance", "passkey", wallet.contractId],
        wallet.balanceUsdc,
      );
      localStorage.setItem(STORAGE_KEYS.passkeyWallet, JSON.stringify(wallet));
      setTraces((prev) => [
        {
          id: crypto.randomUUID(),
          timestamp: new Date().toLocaleTimeString(),
          step: "POST /api/passkey/account",
          status: 201,
          summary: `Deployed Soroban Passkey Smart Account ${wallet.contractId.slice(0, 8)}… (${wallet.balanceUsdc} USDC, secp256r1 __check_auth)`,
          explorerUrl: wallet.deployExplorerUrl ?? wallet.explorerUrl,
        },
        ...prev,
      ]);
    },
    onError: (err) => setErrorBanner(err.message),
  });

  const unlockMutation = useMutation({
    mutationFn: async (item: CatalogItemPreview) => {
      if (!signer || !activeAddress) {
        throw new Error("Connect a Touch ID, Ledger, or AI Agent account first.");
      }
      setUnlockingSlug(item.slug);
      setUnlockStage("preparing");
      try {
        const selectedTip = getEffectiveTipUsdc(item, tipBySlug);
        const result = await unlockItemWithX402({
          slug: item.slug,
          signer,
          signerMode: activeSignerMode,
          existingEntitlementToken: entitlements[item.slug],
          tipUsdc: selectedTip,
          onStage: (stage) => setUnlockStage(stage),
          onTrace: (entry) => setTraces((prev) => [entry, ...prev]),
        });
        let latestBalance = liveBalanceUsdc;
        const balanceMode = activeWalletMode;
        const balanceAddress = activeAddress;
        if (activeSignerMode === "agent-vault" && agentSession) {
          const updatedPolicy = await fetchAgentBudget(agentSession.agentAddress);
          if (updatedPolicy) {
            setAgentPolicy(updatedPolicy);
            latestBalance = updatedPolicy.remainingUsdc;
          }
        } else {
          latestBalance = await fetchDemoBalance(activeAddress);
          if (activeSignerMode === "ledger-clear" && ledgerSigner) {
            const st = await fetchLedgerStatus(ledgerSigner.address);
            setLedgerStatus(st);
          }
        }
        return { slug: item.slug, result, latestBalance, balanceMode, balanceAddress };
      } finally {
        setUnlockingSlug(null);
        setUnlockStage(null);
      }
    },
    onSuccess: ({ slug, result, latestBalance, balanceMode, balanceAddress }) => {
      setErrorBanner(null);
      if (latestBalance !== null) {
        queryClient.setQueryData(["wallet-balance", balanceMode, balanceAddress], latestBalance);
      }
      setUnlockedMap((prev) => ({ ...prev, [slug]: result }));
      if (result.reusedEntitlement) {
        pushToast("You already bought this one. Nothing was charged.");
      }
      if (result.entitlementToken) {
        setEntitlements((prev) => {
          const next = { ...prev, [slug]: result.entitlementToken as string };
          localStorage.setItem(STORAGE_KEYS.entitlements, JSON.stringify(next));
          return next;
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      void queryClient.invalidateQueries({ queryKey: ["studio-items"] });
      void queryClient.invalidateQueries({ queryKey: ["my-profile"] });
      void queryClient.invalidateQueries({ queryKey: ["splitter-status"] });
    },
    onError: (err) => setErrorBanner(err.message),
  });

  const filteredCatalog = useMemo(() => {
    const items = catalogQuery.data ?? [];
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (categoryFilter === "owned" && !item.unlocked && !unlockedMap[item.slug]) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.creatorName.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q)
      );
    });
  }, [catalogQuery.data, categoryFilter, searchQuery, unlockedMap]);

  const categoryCounts = useMemo<Record<CategoryFilter, number>>(() => {
    const items = catalogQuery.data ?? [];
    return {
      all: items.length,
      owned: items.filter((i) => Boolean(i.unlocked || unlockedMap[i.slug])).length,
    };
  }, [catalogQuery.data, unlockedMap]);

  const activeWalletSummary = useMemo<ActiveWalletSummary | null>(() => {
    if (activeWalletMode === "passkey" && passkeyWallet) {
      return {
        label: "Touch ID",
        shortAddress: `${passkeyWallet.contractId.slice(0, 5)}…${passkeyWallet.contractId.slice(-4)}`,
        balance: liveBalanceUsdc,
        accent: "amber",
      };
    }
    if (activeWalletMode === "ledger" && (ledgerSigner || ledgerMeta)) {
      const addr = ledgerSigner?.address ?? ledgerMeta?.address ?? "";
      return {
        label: "Ledger",
        shortAddress: `${addr.slice(0, 5)}…${addr.slice(-4)}`,
        balance: liveBalanceUsdc,
        accent: "sky",
      };
    }
    if (activeWalletMode === "agent" && agentSession) {
      return {
        label: "AI Agent",
        shortAddress: `${agentSession.agentAddress.slice(0, 5)}…${agentSession.agentAddress.slice(-4)}`,
        balance: liveBalanceUsdc,
        accent: "violet",
      };
    }
    return null;
  }, [activeWalletMode, passkeyWallet, ledgerSigner, ledgerMeta, agentSession, liveBalanceUsdc]);

  if (pairCode) {
    return (
      <PairDevicePage
        code={pairCode}
        onPairedComplete={(wallet) => {
          setPasskeyWallet(wallet);
          selectWalletMode("passkey");
          queryClient.setQueryData(
            ["wallet-balance", "passkey", wallet.contractId],
            wallet.balanceUsdc,
          );
          setPairCode(null);
          window.history.replaceState({}, "", "/");
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Navbar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        devMode={devMode}
        onToggleDevMode={() => setDevMode((v) => !v)}
        traceCount={traces.length}
        splitterData={splitterQuery.data}
        activeWalletSummary={activeWalletSummary}
        activeWalletMode={activeWalletMode}
        walletMenuOpen={walletMenuOpen}
        onWalletMenuOpenChange={setWalletMenuOpen}
        passkeySupported={passkeySupported}
        passkeyWallet={passkeyWallet}
        isProvisioningPasskey={startPasskeyMutation.isPending}
        onSelectPasskey={() => {
          if (passkeyWallet) {
            selectWalletMode("passkey");
            void queryClient.invalidateQueries({
              queryKey: ["wallet-balance", "passkey", passkeyWallet.contractId],
            });
          } else {
            startPasskeyMutation.mutate();
          }
        }}
        ledgerHwStatus={ledgerHwStatus}
        ledgerProductName={ledgerProductName}
        ledgerSigner={ledgerSigner}
        ledgerStatus={ledgerStatus}
        isProbingLedger={isProbingLedger}
        isConnectingLedger={connectLedgerMutation.isPending}
        onSelectLedger={() => {
          if (ledgerHwStatus === "ready" && ledgerSigner) {
            selectWalletMode("ledger");
            void queryClient.invalidateQueries({
              queryKey: ["wallet-balance", "ledger", ledgerSigner.address],
            });
          } else if (ledgerHwStatus === "app_closed") {
            setShowLedgerConsole(true);
          } else {
            connectLedgerMutation.mutate();
          }
        }}
        agentSession={agentSession}
        agentPolicy={agentPolicy}
        onSelectAgent={() => {
          if (agentSession && agentPolicy) {
            selectWalletMode("agent");
            void queryClient.invalidateQueries({
              queryKey: ["wallet-balance", "agent", agentSession.agentAddress],
            });
          } else {
            setShowLedgerConsole(true);
          }
        }}
        onOpenHardwareVault={() => setShowLedgerConsole(true)}
        verifiedHandle={profileQuery.data?.profile?.handle ?? null}
        onOpenAccountModal={() => setShowAccountModal(true)}
        onOpenDevicesModal={() => setShowDevicesModal(true)}
        onOpenRecoverModal={() => setShowRecoverModal(true)}
      />

      <HardwareVaultDrawer
        open={showLedgerConsole}
        onClose={() => setShowLedgerConsole(false)}
        devMode={devMode}
        activeWalletMode={activeWalletMode}
        ledgerHwStatus={ledgerHwStatus}
        ledgerProductName={ledgerProductName}
        ledgerSigner={ledgerSigner}
        ledgerStatus={ledgerStatus}
        isProbingLedger={isProbingLedger}
        isConnectingLedger={connectLedgerMutation.isPending}
        isActivatingUsdc={activateLedgerUsdcMutation.isPending}
        isApprovingBudget={approveBudgetMutation.isPending}
        agentSession={agentSession}
        agentPolicy={agentPolicy}
        budgetTotalCap={budgetTotalCap}
        budgetPerTxCap={budgetPerTxCap}
        onBudgetTotalCapChange={setBudgetTotalCap}
        onBudgetPerTxCapChange={setBudgetPerTxCap}
        onProbeLedger={() => void probeLedgerHardware()}
        onConnectLedger={() => connectLedgerMutation.mutate()}
        onUseLedger={() => {
          selectWalletMode("ledger");
          if (ledgerSigner) {
            void queryClient.invalidateQueries({
              queryKey: ["wallet-balance", "ledger", ledgerSigner.address],
            });
          }
        }}
        onActivateLedgerUsdc={() => activateLedgerUsdcMutation.mutate()}
        onUseAgent={() => {
          selectWalletMode("agent");
          if (agentSession) {
            void queryClient.invalidateQueries({
              queryKey: ["wallet-balance", "agent", agentSession.agentAddress],
            });
          }
        }}
        onApproveBudget={() => approveBudgetMutation.mutate()}
      />

      <main
        className={`mx-auto max-w-6xl space-y-6 px-4 pt-6 sm:space-y-8 sm:px-6 sm:pt-8 ${devMode ? "pb-80" : "pb-12"}`}
      >
        <SafeCreationProgress active={startPasskeyMutation.isPending} stage={safeCreationStage} />

        {activeTab === "discover" && (
          <DiscoverHero
            activeWalletSummary={activeWalletSummary}
            passkeySupported={passkeySupported}
            isProvisioningWallet={startPasskeyMutation.isPending}
            categoryFilter={categoryFilter}
            categoryCounts={categoryCounts}
            isCatalogLoading={catalogQuery.isPending}
            searchQuery={searchQuery}
            onGetStarted={() => {
              if (passkeySupported) {
                startPasskeyMutation.mutate();
              } else {
                setShowLedgerConsole(true);
              }
            }}
            onOpenPublish={() => {
              setStudioSection("publish");
              setActiveTab("studio");
            }}
            onCategoryChange={setCategoryFilter}
            onSearchChange={setSearchQuery}
          />
        )}

        {activeTab === "studio" && (
          <CreatorStudio
            section={studioSection}
            onSectionChange={setStudioSection}
            activeAddress={activeAddress}
            signer={signer}
            signedIn={signedIn}
            verifiedHandle={profileQuery.data?.profile?.handle ?? null}
            verifiedDisplayName={profileQuery.data?.profile?.displayName ?? null}
            onPublished={(trace) => {
              setTraces((prev) => [trace, ...prev]);
              setActiveTab("discover");
            }}
            onError={setErrorBanner}
          />
        )}

        {activeTab === "discover" && (
          <>
            <CatalogSkeletonGrid loading={catalogQuery.isPending} />
            {!catalogQuery.isPending &&
              (catalogQuery.isError ? (
                <section className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-rose-500/30 bg-rose-500/5 px-6 py-14 text-center">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-slate-200">
                      Couldn&apos;t load secrets right now
                    </p>
                    <p className="text-xs text-slate-400">
                      {catalogQuery.error instanceof Error
                        ? catalogQuery.error.message
                        : "Please check your connection and try again."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void catalogQuery.refetch()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-600"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                </section>
              ) : (catalogQuery.data?.length ?? 0) === 0 ? (
                <section className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 px-6 py-16 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-400/10 text-amber-400 ring-1 ring-amber-400/25">
                    <PenTool className="h-5 w-5" />
                  </div>
                  <div className="max-w-md space-y-1.5">
                    <p className="text-base font-semibold text-slate-100">No secrets yet</p>
                    <p className="text-xs leading-relaxed text-slate-400">
                      Write the first one. You set the price, and 98% of every sale is yours.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setStudioSection("publish");
                      setActiveTab("studio");
                    }}
                    className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 shadow-lg shadow-amber-400/10 transition hover:bg-amber-300"
                  >
                    <PenTool className="h-3.5 w-3.5" />
                    Sell the first secret
                  </button>
                </section>
              ) : filteredCatalog.length === 0 ? (
                <section className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 px-6 py-14 text-center">
                  <Search className="h-6 w-6 text-slate-500" />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-slate-200">
                      {categoryFilter !== "owned"
                        ? "No matching secrets"
                        : signedIn
                          ? "Your library is empty"
                          : "Your library is private"}
                    </p>
                    <p className="text-xs text-slate-400">
                      {categoryFilter === "owned"
                        ? signedIn
                          ? "Secrets you buy appear here, on all your paired devices."
                          : "Sign once with your wallet to see what you bought. It's free."
                        : "Try clearing your search."}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    {categoryFilter === "owned" && signer && !signedIn && (
                      <button
                        type="button"
                        onClick={() => signInMutation.mutate()}
                        disabled={signInMutation.isPending}
                        className="cursor-pointer rounded-xl bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-60"
                      >
                        Sign in
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryFilter("all");
                        setSearchQuery("");
                      }}
                      className="cursor-pointer rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-600"
                    >
                      Show all secrets
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStudioSection("publish");
                        setActiveTab("studio");
                      }}
                      className="cursor-pointer rounded-xl bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                    >
                      Sell one
                    </button>
                  </div>
                </section>
              ) : (
                <section className="grid gap-6 md:grid-cols-3">
                  {filteredCatalog.map((item) => (
                    <CatalogCard
                      key={item.id}
                      item={item}
                      unlocked={unlockedMap[item.slug]}
                      devMode={devMode}
                      tipValue={tipBySlug[item.slug]}
                      onTipChange={(slug, val) =>
                        setTipBySlug((prev) => ({ ...prev, [slug]: val }))
                      }
                      isUnlockingAny={unlockMutation.isPending}
                      isUnlockingThis={unlockingSlug === item.slug}
                      unlockStage={unlockingSlug === item.slug ? unlockStage : null}
                      onUnlock={(target) => unlockMutation.mutate(target)}
                      onOpenViewer={(targetItem, targetUnlocked) =>
                        setViewerTarget({ item: targetItem, unlocked: targetUnlocked })
                      }
                    />
                  ))}
                </section>
              ))}
          </>
        )}
      </main>

      <AccountModal
        open={showAccountModal}
        onClose={() => setShowAccountModal(false)}
        activeAddress={activeAddress}
        signer={signer instanceof LedgerWebHidSigner ? null : signer}
        profile={profileQuery.data?.profile ?? null}
        onClaimed={(claimed) => {
          setTraces((prev) => [
            {
              id: crypto.randomUUID(),
              timestamp: new Date().toLocaleTimeString(),
              step: "POST /api/accounts/claim-handle",
              status: 201,
              summary: `Cryptographically attested @${claimed.handle} → ${claimed.walletAddress.slice(0, 8)}… (anchoring on Stellar in background)`,
            },
            ...prev,
          ]);
        }}
      />

      <DevicesModal
        open={showDevicesModal}
        onClose={() => setShowDevicesModal(false)}
        passkeyWallet={passkeyWallet}
        onTrace={(entry) => setTraces((prev) => [entry, ...prev])}
        onUpgradePasskey={() => startPasskeyMutation.mutate()}
        isUpgradingPasskey={startPasskeyMutation.isPending}
      />

      {viewerTarget && (
        <SecretViewerModal
          item={viewerTarget.item}
          unlocked={viewerTarget.unlocked}
          onClose={() => setViewerTarget(null)}
        />
      )}

      <RecoverWalletModal
        open={showRecoverModal}
        onClose={() => setShowRecoverModal(false)}
        onRecovered={({ wallet, explorerUrl }) => {
          setErrorBanner(null);
          setPasskeyWallet(wallet);
          selectWalletMode("passkey");
          queryClient.setQueryData(
            ["wallet-balance", "passkey", wallet.contractId],
            wallet.balanceUsdc,
          );
          localStorage.setItem(STORAGE_KEYS.passkeyWallet, JSON.stringify(wallet));
          setTraces((prev) => [
            {
              id: crypto.randomUUID(),
              timestamp: new Date().toLocaleTimeString(),
              step: "PasskeyAccount.add_signer (Recovery)",
              status: 201,
              summary: `Recovered Passkey Smart Safe ${wallet.contractId.slice(0, 8)}… with Emergency Recovery Card ($0 gas)`,
              explorerUrl,
            },
            ...prev,
          ]);
        }}
      />

      <DevInspectorDrawer
        open={devMode}
        onClose={() => setDevMode(false)}
        traces={traces}
        onClearTraces={() => setTraces([])}
        splitterData={splitterQuery.data}
        passkeyWallet={passkeyWallet}
        agentSession={agentSession}
      />

      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
