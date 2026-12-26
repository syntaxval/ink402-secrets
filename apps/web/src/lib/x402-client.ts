import {
  type CatalogItemPreview,
  type DemoAccountResponse,
  type PaymentReceipt,
  type PaymentRequiredChallenge,
  X402_HEADERS,
} from "@ink402/shared";
import {
  createPasskeyCredential,
  LedgerWebHidSigner,
  PasskeySigner,
  type SessionKeySigner,
} from "@ink402/signers";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

export interface LedgerAccountStatus {
  address: string;
  existsOnChain: boolean;
  hasUsdcTrustline: boolean;
  balanceUsdc: string;
  assetCode: string;
  assetIssuer: string;
}

export interface AgentBudgetPolicy {
  vaultContractId: string;
  vaultExplorerUrl: string;
  owner: string;
  agent: string;
  totalCapUsdc: string;
  perTxCapUsdc: string;
  spentUsdc: string;
  remainingUsdc: string;
  expiresAtLedger: number;
  currentLedger: number;
  active: boolean;
  isExpired: boolean;
}

export interface ActivatedAgentSession {
  vaultContractId: string;
  vaultExplorerUrl: string;
  approvalTxHash: string;
  createTxHash: string;
  createExplorerUrl: string;
  agentAddress: string;
  agentSecretKey: string;
  policy: AgentBudgetPolicy;
}

export async function fetchLedgerStatus(address: string): Promise<LedgerAccountStatus> {
  const res = await fetch(`/api/ledger/status/${encodeURIComponent(address)}`);
  if (!res.ok) throw new Error(`Failed to fetch Ledger status (${res.status})`);
  return (await res.json()) as LedgerAccountStatus;
}

export async function activateLedgerTestnetUsdc(
  ledger: LedgerWebHidSigner,
): Promise<{ trustlineTxHash: string; fundTxHash: string; balanceUsdc: string }> {
  const prepRes = await fetch("/api/ledger/prepare-trustline", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: ledger.address }),
  });
  if (!prepRes.ok) {
    const err = (await prepRes.json().catch(() => ({ error: "Prepare trustline failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to prepare Ledger trustline");
  }
  const { unsignedTxXdr, networkPassphrase } = (await prepRes.json()) as {
    unsignedTxXdr: string;
    networkPassphrase: string;
  };

  const signedTxXdr = await ledger.signTransactionXdr(unsignedTxXdr, networkPassphrase);

  const compRes = await fetch("/api/ledger/complete-trustline", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: ledger.address, signedTxXdr }),
  });
  if (!compRes.ok) {
    const err = (await compRes.json().catch(() => ({ error: "Complete trustline failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to complete Ledger trustline");
  }
  return (await compRes.json()) as {
    trustlineTxHash: string;
    fundTxHash: string;
    balanceUsdc: string;
  };
}

export async function approveAgentBudgetWithLedger(params: {
  ledger: LedgerWebHidSigner;
  totalCapUsdc: string;
  perTxCapUsdc: string;
  durationHours: number;
}): Promise<ActivatedAgentSession> {
  const prepRes = await fetch("/api/budget/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ledgerAddress: params.ledger.address,
      totalCapUsdc: params.totalCapUsdc,
      perTxCapUsdc: params.perTxCapUsdc,
    }),
  });
  if (!prepRes.ok) {
    const err = (await prepRes.json().catch(() => ({ error: "Prepare budget failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to prepare budget approval");
  }
  const { unsignedTxXdr, networkPassphrase } = (await prepRes.json()) as {
    unsignedTxXdr: string;
    networkPassphrase: string;
  };

  const signedApprovalTxXdr = await params.ledger.signTransactionXdr(
    unsignedTxXdr,
    networkPassphrase,
  );

  const actRes = await fetch("/api/budget/activate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      signedApprovalTxXdr,
      ledgerAddress: params.ledger.address,
      totalCapUsdc: params.totalCapUsdc,
      perTxCapUsdc: params.perTxCapUsdc,
      durationHours: params.durationHours,
    }),
  });
  if (!actRes.ok) {
    const err = (await actRes.json().catch(() => ({ error: "Activate budget failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to activate BudgetVault");
  }
  return (await actRes.json()) as ActivatedAgentSession;
}

export async function fetchAgentBudget(agentAddress: string): Promise<AgentBudgetPolicy | null> {
  const res = await fetch(`/api/budget/${encodeURIComponent(agentAddress)}`);
  if (!res.ok) return null;
  const json = (await res.json()) as { active: boolean; policy?: AgentBudgetPolicy };
  return json.policy ?? null;
}

export interface PasskeyWalletState {
  kind: "passkey";
  contractId: string;
  explorerUrl: string;
  credentialId: string;
  balanceUsdc: string;
  deployTxHash?: string;
  deployExplorerUrl?: string;
  rpId: string;
}

export type SafeCreationStage = "biometric" | "deploying";

export type UnlockStage = "preparing" | "biometric" | "settling";

export async function provisionPasskeyWallet(
  onStage?: (stage: SafeCreationStage) => void,
): Promise<PasskeyWalletState> {
  onStage?.("biometric");
  const cfgRes = await fetch("/api/passkey/config");
  const cfg = (cfgRes.ok ? await cfgRes.json() : { rpId: "localhost", rpName: "ink402" }) as {
    rpId: string;
    rpName: string;
  };

  const shortStamp = new Date().toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const created = await createPasskeyCredential({
    rpId: cfg.rpId,
    rpName: cfg.rpName,
    userName: `ink402 · ${shortStamp}`,
    displayName: "ink402 Safe",
  });

  onStage?.("deploying");
  const res = await fetch("/api/passkey/account", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      credentialId: created.credentialIdBase64Url,
      publicKeyHex: created.publicKeyHex,
    }),
  });
  if (!res.ok) {
    const err = (await res
      .json()
      .catch(() => ({ error: "Failed to deploy Passkey Smart Account" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? `Passkey deployment failed (${res.status})`);
  }

  const deployed = (await res.json()) as Omit<PasskeyWalletState, "kind">;
  return { kind: "passkey", ...deployed };
}

export interface SplitterStatus {
  active: boolean;
  mode: string;
  splitter?: {
    contractId: string;
    explorerUrl: string;
    usdcSacId: string;
    adminAddress: string;
    treasuryAddress: string;
    feeBps: number;
    maxFeeBps: number;
    totalVolumeUsdc: string;
    totalPayments: number;
    budgetVaultContractId?: string | null;
    budgetVaultExplorerUrl?: string | null;
    passkeyWasmHash?: string | null;
  };
}

export interface PasskeySignerRecord {
  signerId: string;
  kind: "webauthn" | "ed25519";
  publicKeyHex: string;
  label: string;
}

export interface PairingTicketState {
  code: string;
  contractId: string;
  deviceLabel: string;
  status: "pending" | "device_ready" | "completed" | "expired";
  credentialId: string | null;
  publicKeyHex: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  expiresAtIso: string;
  rpId: string;
}

export async function fetchPasskeySigners(contractId: string): Promise<PasskeySignerRecord[]> {
  const res = await fetch(`/api/passkey/account/${encodeURIComponent(contractId)}/signers`);
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Failed to load signers" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to load registered signers");
  }
  const json = (await res.json()) as { signers: PasskeySignerRecord[] };
  return json.signers;
}

export async function addPasskeySignerOnChain(params: {
  contractId: string;
  existingSigner: PasskeySigner;
  signerId: string;
  signerKind: "webauthn" | "ed25519";
  publicKeyHex: string;
}): Promise<{ txHash: string; explorerUrl: string; signers: PasskeySignerRecord[] }> {
  const prepRes = await fetch(
    `/api/passkey/account/${encodeURIComponent(params.contractId)}/signers/prepare-add`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        signerId: params.signerId,
        signerKind: params.signerKind,
        publicKeyHex: params.publicKeyHex,
      }),
    },
  );
  if (!prepRes.ok) {
    const err = (await prepRes.json().catch(() => ({ error: "Prepare add_signer failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to prepare add_signer");
  }
  const prepared = (await prepRes.json()) as {
    authEntryXdr: string;
    authEntryHashHex: string;
    signatureExpirationLedger: number;
    rpId: string;
  };

  const webauthn = await params.existingSigner.signSorobanAuthHash(
    prepared.authEntryHashHex,
    prepared.rpId,
  );

  const subRes = await fetch(
    `/api/passkey/account/${encodeURIComponent(params.contractId)}/signers/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        authEntryXdr: prepared.authEntryXdr,
        signatureExpirationLedger: prepared.signatureExpirationLedger,
        webauthn,
      }),
    },
  );
  if (!subRes.ok) {
    const err = (await subRes.json().catch(() => ({ error: "Submit add_signer failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to submit add_signer");
  }
  return (await subRes.json()) as {
    txHash: string;
    explorerUrl: string;
    signers: PasskeySignerRecord[];
  };
}

export async function removePasskeySignerOnChain(params: {
  contractId: string;
  existingSigner: PasskeySigner;
  signerId: string;
}): Promise<{ txHash: string; explorerUrl: string; signers: PasskeySignerRecord[] }> {
  const prepRes = await fetch(
    `/api/passkey/account/${encodeURIComponent(params.contractId)}/signers/prepare-remove`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signerId: params.signerId }),
    },
  );
  if (!prepRes.ok) {
    const err = (await prepRes.json().catch(() => ({ error: "Prepare remove_signer failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to prepare remove_signer");
  }
  const prepared = (await prepRes.json()) as {
    authEntryXdr: string;
    authEntryHashHex: string;
    signatureExpirationLedger: number;
    rpId: string;
  };

  const webauthn = await params.existingSigner.signSorobanAuthHash(
    prepared.authEntryHashHex,
    prepared.rpId,
  );

  const subRes = await fetch(
    `/api/passkey/account/${encodeURIComponent(params.contractId)}/signers/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        authEntryXdr: prepared.authEntryXdr,
        signatureExpirationLedger: prepared.signatureExpirationLedger,
        webauthn,
      }),
    },
  );
  if (!subRes.ok) {
    const err = (await subRes.json().catch(() => ({ error: "Submit remove_signer failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to revoke signer");
  }
  return (await subRes.json()) as {
    txHash: string;
    explorerUrl: string;
    signers: PasskeySignerRecord[];
  };
}

export async function startDevicePairing(params: {
  contractId: string;
  deviceLabel: string;
}): Promise<{
  code: string;
  contractId: string;
  deviceLabel: string;
  expiresAtIso: string;
  rpId: string;
}> {
  const res = await fetch("/api/passkey/pairing/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Failed to start pairing" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to start device pairing");
  }
  return (await res.json()) as {
    code: string;
    contractId: string;
    deviceLabel: string;
    expiresAtIso: string;
    rpId: string;
  };
}

export async function fetchPairingTicket(code: string): Promise<PairingTicketState> {
  const res = await fetch(`/api/passkey/pairing/${encodeURIComponent(code)}`);
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Pairing link expired" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Pairing link expired or not found");
  }
  return (await res.json()) as PairingTicketState;
}

export async function registerDeviceOnPairingTicket(params: {
  code: string;
  credentialId: string;
  publicKeyHex: string;
  deviceLabel?: string;
}): Promise<{ ok: boolean; status: string; contractId: string; deviceLabel: string }> {
  const res = await fetch(`/api/passkey/pairing/${encodeURIComponent(params.code)}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      credentialId: params.credentialId,
      publicKeyHex: params.publicKeyHex,
      deviceLabel: params.deviceLabel,
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Registration failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to register device on pairing ticket");
  }
  return (await res.json()) as {
    ok: boolean;
    status: string;
    contractId: string;
    deviceLabel: string;
  };
}

export async function completePairingTicket(params: {
  code: string;
  txHash: string;
  explorerUrl: string;
}): Promise<void> {
  await fetch(`/api/passkey/pairing/${encodeURIComponent(params.code)}/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ txHash: params.txHash, explorerUrl: params.explorerUrl }),
  });
}

/**
 * Trustless wallet recovery: validates the Emergency Recovery Card's StrKey CRC-16 checksums,
 * creates a brand-new local Touch ID / Face ID passkey, signs PasskeyAccount.add_signer()
 * purely in the browser using the Ed25519 Recovery Secret (never sent to the server!),
 * and returns the restored PasskeyWalletState.
 */
export async function recoverPasskeyWalletWithCard(params: {
  contractId: string;
  recoverySecretKey: string;
  recoverySignerId?: string;
}): Promise<{ wallet: PasskeyWalletState; txHash: string; explorerUrl: string }> {
  const contractId = params.contractId.trim();
  const secret = params.recoverySecretKey.trim();

  if (!StrKey.isValidContract(contractId)) {
    throw new Error("Invalid Smart Account address (must be a valid C… Soroban contract ID).");
  }
  if (!StrKey.isValidEd25519SecretSeed(secret)) {
    throw new Error(
      "Invalid Recovery Secret Key — StrKey CRC-16 checksum failed. Please check for typos.",
    );
  }

  const kp = Keypair.fromSecret(secret);
  const signerId =
    params.recoverySignerId?.trim() || `recovery-${kp.publicKey().slice(-8).toLowerCase()}`;

  // 1. Create a brand-new passkey on this replacement device
  const cfgRes = await fetch("/api/passkey/config");
  const cfg = (cfgRes.ok ? await cfgRes.json() : { rpId: "localhost", rpName: "ink402" }) as {
    rpId: string;
    rpName: string;
  };
  const created = await createPasskeyCredential({
    rpId: cfg.rpId,
    rpName: cfg.rpName,
    userName: `ink402 Recovered (${new Date().toLocaleDateString()})`,
  });

  // 2. Prepare unsigned Soroban add_signer auth entry
  const prepRes = await fetch(
    `/api/passkey/account/${encodeURIComponent(contractId)}/signers/prepare-add`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        signerId: created.credentialIdBase64Url,
        signerKind: "webauthn",
        publicKeyHex: created.publicKeyHex,
      }),
    },
  );
  if (!prepRes.ok) {
    const err = (await prepRes.json().catch(() => ({ error: "Prepare recovery failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to prepare recovery transaction");
  }
  const prepared = (await prepRes.json()) as {
    authEntryXdr: string;
    authEntryHashHex: string;
    signatureExpirationLedger: number;
    rpId: string;
  };

  // 3. Sign the 32-byte Soroban auth entry hash purely in the browser (secret never leaves client!)
  const hashBytes = new Uint8Array(
    (prepared.authEntryHashHex.match(/.{2}/g) ?? []).map((b) => Number.parseInt(b, 16)),
  );
  const rawSig = kp.sign(hashBytes as Buffer);
  let binary = "";
  for (const b of rawSig) binary += String.fromCharCode(b);
  const signatureBase64 = btoa(binary);

  // 4. Submit Ed25519-authorized add_signer gaslessly via relayer
  const subRes = await fetch(
    `/api/passkey/account/${encodeURIComponent(contractId)}/signers/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        authEntryXdr: prepared.authEntryXdr,
        signatureExpirationLedger: prepared.signatureExpirationLedger,
        ed25519: { signerId, signatureBase64 },
      }),
    },
  );
  if (!subRes.ok) {
    const err = (await subRes.json().catch(() => ({ error: "Recovery failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Recovery signature was rejected by PasskeyAccount");
  }
  const submitted = (await subRes.json()) as { txHash: string; explorerUrl: string };
  const balanceUsdc = await fetchDemoBalance(contractId).catch(() => "0.00");

  const wallet: PasskeyWalletState = {
    kind: "passkey",
    contractId,
    explorerUrl: `https://stellar.expert/explorer/testnet/contract/${contractId}`,
    credentialId: created.credentialIdBase64Url,
    balanceUsdc,
    deployTxHash: submitted.txHash,
    deployExplorerUrl: submitted.explorerUrl,
    rpId: prepared.rpId,
  };
  return { wallet, txHash: submitted.txHash, explorerUrl: submitted.explorerUrl };
}

export interface UserProfile {
  walletAddress: string;
  handle: string | null;
  displayName: string | null;
  bio: string | null;
  email?: string | null;
  attestationStatus: "unverified" | "attested" | "anchored";
  anchorTxHash: string | null;
  anchorExplorerUrl: string | null;
  updatedAtIso: string;
}

export async function fetchMyProfile(walletAddress?: string): Promise<{
  authenticated: boolean;
  walletAddress: string | null;
  profile: UserProfile | null;
}> {
  const qs = walletAddress ? `?wallet=${encodeURIComponent(walletAddress)}` : "";
  const res = await fetch(`/api/accounts/me${qs}`, { credentials: "same-origin" });
  if (!res.ok) return { authenticated: false, walletAddress: null, profile: null };
  return (await res.json()) as {
    authenticated: boolean;
    walletAddress: string | null;
    profile: UserProfile | null;
  };
}

export async function resolveHandleOrWallet(
  query: string,
): Promise<{ found: boolean; profile?: UserProfile }> {
  const trimmed = query.trim();
  if (!trimmed) return { found: false };
  const res = await fetch(`/api/accounts/resolve/${encodeURIComponent(trimmed)}`);
  if (!res.ok) return { found: false };
  return (await res.json()) as { found: boolean; profile?: UserProfile };
}

export type WalletSigner = SessionKeySigner | PasskeySigner | LedgerWebHidSigner;

async function readError(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return new Error(body?.error ?? fallback);
}

/**
 * Prove control of the wallet with one signature and get a 30-day session cookie.
 * Does nothing if this wallet is already signed in. Nothing is sent to Stellar.
 */
export async function ensureSignedIn(signer: WalletSigner): Promise<void> {
  const walletAddress = await signer.getAddress();
  const current = await fetchMyProfile(walletAddress);
  if (current.authenticated) return;

  const challengeRes = await fetch("/api/accounts/challenge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ walletAddress, action: "signin" }),
  });
  if (!challengeRes.ok) throw await readError(challengeRes, "Failed to start sign-in");
  const challenge = (await challengeRes.json()) as {
    challengeHex: string;
    rpId: string;
    transactionXdr?: string;
    networkPassphrase?: string;
  };

  let proof: Record<string, unknown>;
  if (signer instanceof PasskeySigner) {
    proof = { webauthn: await signer.signSorobanAuthHash(challenge.challengeHex, challenge.rpId) };
  } else if (challenge.transactionXdr && challenge.networkPassphrase) {
    proof = {
      signedTransactionXdr: await signer.signTransactionXdr(
        challenge.transactionXdr,
        challenge.networkPassphrase,
      ),
    };
  } else {
    throw new Error("The server returned no sign-in challenge for this wallet");
  }

  const res = await fetch("/api/accounts/signin", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ walletAddress, challengeHex: challenge.challengeHex, ...proof }),
  });
  if (!res.ok) throw await readError(res, "Sign-in failed");
}

export async function claimVerifiedHandle(params: {
  walletAddress: string;
  signer: SessionKeySigner | PasskeySigner;
  handle: string;
  displayName?: string;
  email?: string;
  bio?: string;
}): Promise<{ verified: boolean; anchoringInBackground: boolean; profile: UserProfile }> {
  // 1. Request a one-time cryptographic challenge
  const chalRes = await fetch("/api/accounts/challenge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      walletAddress: params.walletAddress,
      action: "claim_handle",
      handle: params.handle,
    }),
  });
  if (!chalRes.ok) {
    const err = (await chalRes.json().catch(() => ({ error: "Challenge failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to create attestation challenge");
  }
  const { challengeHex, statement, rpId } = (await chalRes.json()) as {
    challengeHex: string;
    statement: string;
    rpId: string;
  };

  // 2. Sign the 32-byte challenge with Touch ID Passkey or Ed25519 key
  let webauthn:
    | {
        credentialId: string;
        signatureBase64: string;
        authenticatorDataBase64: string;
        clientDataJsonBase64: string;
      }
    | undefined;
  let ed25519SignatureBase64: string | undefined;

  if (params.signer instanceof PasskeySigner) {
    webauthn = await params.signer.signSorobanAuthHash(challengeHex, rpId);
  } else {
    const signed = await params.signer.signAuthEntryPayload(new TextEncoder().encode(statement));
    ed25519SignatureBase64 = signed.signatureBase64;
  }

  // 3. Submit signed attestation → instant Postgres save + background Stellar anchor
  const claimRes = await fetch("/api/accounts/claim-handle", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      walletAddress: params.walletAddress,
      handle: params.handle,
      displayName: params.displayName,
      email: params.email,
      bio: params.bio,
      challengeHex,
      webauthn,
      ed25519SignatureBase64,
    }),
  });
  if (!claimRes.ok) {
    const err = (await claimRes.json().catch(() => ({ error: "Handle claim failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to claim handle");
  }
  return (await claimRes.json()) as {
    verified: boolean;
    anchoringInBackground: boolean;
    profile: UserProfile;
  };
}

export async function updateMyProfile(patch: {
  displayName?: string;
  email?: string;
  bio?: string;
}): Promise<{ profile: UserProfile }> {
  const res = await fetch("/api/accounts/profile", {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Profile update failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to update profile");
  }
  return (await res.json()) as { profile: UserProfile };
}

export async function fetchSplitterStatus(): Promise<SplitterStatus> {
  const res = await fetch("/api/splitter");
  if (!res.ok) return { active: false, mode: "unknown" };
  return (await res.json()) as SplitterStatus;
}

export interface HttpTraceEntry {
  id: string;
  timestamp: string;
  step: string;
  status: number;
  summary: string;
  explorerUrl?: string;
  headers?: Record<string, string>;
  payload?: unknown;
}

export interface UnlockResult {
  item: {
    slug: string;
    title: string;
    kind: string;
    mimeType: string;
    accessMode: string;
  };
  content: string;
  reusedEntitlement: boolean;
  receipt?: PaymentReceipt;
  autograph?: {
    autographId: string;
    originalSha256: string;
    autographedSha256: string;
    tier: string;
    txHash: string;
    buyerAddress: string;
  };
  entitlementToken?: string;
}

function encodeBase64Json(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function decodeBase64Json<T>(raw: string): T {
  const binary = atob(raw);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

function buildCanonicalChallenge(params: {
  network: string;
  asset: string;
  payTo: string;
  amount: string;
  itemSlug: string;
  payer: string;
  nonce: string;
  expirationLedger: number;
}): Uint8Array {
  return new TextEncoder().encode(
    [
      "ink402:x402:v2",
      params.network,
      params.asset,
      params.payTo,
      params.amount,
      params.itemSlug,
      params.payer,
      params.nonce,
      String(params.expirationLedger),
    ].join("|"),
  );
}

export async function fetchCatalog(buyer?: string): Promise<CatalogItemPreview[]> {
  const query = buyer ? `?buyer=${encodeURIComponent(buyer)}` : "";
  const res = await fetch(`/api/catalog${query}`);
  if (!res.ok) throw new Error("Failed to load catalog");
  const json = (await res.json()) as { items: CatalogItemPreview[] };
  return json.items;
}

export async function provisionDemoAccount(fresh = false): Promise<DemoAccountResponse> {
  const res = await fetch(`/api/demo/account${fresh ? "?fresh=true" : ""}`, { method: "POST" });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Failed to provision demo account" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? "Failed to provision demo account");
  }
  return (await res.json()) as DemoAccountResponse;
}

export async function publishCreatorItem(form: FormData): Promise<CatalogItemPreview> {
  const res = await fetch("/api/items", {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Failed to publish item" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? `Publish failed (${res.status})`);
  }
  const json = (await res.json()) as { item: CatalogItemPreview };
  return json.item;
}

export interface StudioItemSummary extends CatalogItemPreview {
  archived: boolean;
  salesCount: number;
  totalRevenueUsdc: string;
  lastSaleAtIso: string | null;
}

export async function fetchStudioItems(): Promise<StudioItemSummary[]> {
  const res = await fetch("/api/studio/items");
  if (!res.ok) throw new Error("Failed to load Creator Studio items");
  const json = (await res.json()) as { items: StudioItemSummary[] };
  return json.items;
}

export async function updateStudioItem(
  slug: string,
  patch: { title?: string; summary?: string; priceUsdc?: string; archived?: boolean },
): Promise<void> {
  const res = await fetch(`/api/items/${encodeURIComponent(slug)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Failed to update item" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? `Update failed (${res.status})`);
  }
}

export interface AutographVerifyResult {
  detected: boolean;
  autographId: string | null;
  confidence: number;
  crcValid: boolean;
  blocksSampled: number;
  matchedPurchase: {
    autographId: string;
    itemSlug: string;
    creatorAddress: string;
    buyerAddress: string;
    txHash: string;
    originalSha256: string;
    autographedSha256: string;
    settledAtIso: string;
  } | null;
  explorerUrl: string | null;
}

export async function verifyImageAutograph(file: File): Promise<AutographVerifyResult> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/autographs/verify-image", {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: "Verification failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? `Verification failed (${res.status})`);
  }
  return (await res.json()) as AutographVerifyResult;
}

export async function fetchDemoBalance(address: string): Promise<string> {
  const res = await fetch(`/api/demo/account/${encodeURIComponent(address)}`);
  if (!res.ok) throw new Error("Failed to fetch demo balance");
  const json = (await res.json()) as { balanceUsdc: string };
  return json.balanceUsdc;
}

export async function unlockItemWithX402(params: {
  slug: string;
  signer: WalletSigner;
  signerMode?: "demo" | "passkey" | "ledger-clear" | "agent-vault";
  existingEntitlementToken?: string;
  tipUsdc?: string;
  onStage?: (stage: UnlockStage) => void;
  onTrace: (entry: HttpTraceEntry) => void;
}): Promise<UnlockResult> {
  const { slug, signer, signerMode, tipUsdc, onStage, onTrace } = params;
  onStage?.("preparing");
  const { existingEntitlementToken } = params;
  const now = () => new Date().toLocaleTimeString();
  const payer = await signer.getAddress();

  // 1. Initial GET (passes X-Payer-Address so server can prepare 0-fee inner tx on live Testnet)
  const initialHeaders: Record<string, string> = {
    [X402_HEADERS.payerAddress]: payer,
  };
  if (existingEntitlementToken) {
    initialHeaders[X402_HEADERS.entitlementToken] = existingEntitlementToken;
  }
  if (tipUsdc && Number(tipUsdc) > 0) {
    initialHeaders[X402_HEADERS.tipUsdc] = tipUsdc;
  }
  if (signerMode === "ledger-clear" || signerMode === "agent-vault") {
    initialHeaders[X402_HEADERS.signerKind] = signerMode;
  }

  const firstRes = await fetch(`/api/items/${encodeURIComponent(slug)}`, {
    headers: initialHeaders,
  });

  if (firstRes.status === 200) {
    const data = (await firstRes.json()) as UnlockResult;
    if (existingEntitlementToken && !data.entitlementToken) {
      data.entitlementToken = existingEntitlementToken;
    }
    onTrace({
      id: crypto.randomUUID(),
      timestamp: now(),
      step: `GET /api/items/${slug} (Entitlement Reused)`,
      status: 200,
      summary: "Read again with proof of purchase, at no charge",
    });
    return data;
  }

  if (firstRes.status !== 402) {
    const err = (await firstRes.json().catch(() => ({ error: "Request failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? `Unexpected status ${firstRes.status}`);
  }

  const rawChallenge = firstRes.headers.get(X402_HEADERS.paymentRequired);
  if (!rawChallenge) {
    throw new Error("Server returned 402 without PAYMENT-REQUIRED header");
  }

  const challenge = decodeBase64Json<PaymentRequiredChallenge>(rawChallenge);
  const requirement = challenge.accepts[0];
  if (!requirement) {
    throw new Error("Empty payment requirements in 402 challenge");
  }

  if (requirement.extra.escalationReason) {
    onTrace({
      id: crypto.randomUUID(),
      timestamp: now(),
      step: `GET /api/items/${slug} (Budget Cap Enforced)`,
      status: 402,
      summary: `Blocked by Soroban BudgetVault: ${requirement.extra.escalationReason}`,
      payload: challenge,
    });
    throw new Error(requirement.extra.escalationReason);
  }

  const isPasskeyLive =
    requirement.extra.mode === "testnet_live" &&
    requirement.extra.authScheme === "soroban_passkey_auth" &&
    Boolean(requirement.extra.authEntryXdr) &&
    Boolean(requirement.extra.authEntryHashHex) &&
    signer instanceof PasskeySigner;

  const isLive =
    requirement.extra.mode === "testnet_live" &&
    Boolean(requirement.extra.unsignedTransactionXdr) &&
    Boolean(requirement.extra.networkPassphrase);

  const tipNote =
    requirement.extra.tipUsdc && Number(requirement.extra.tipUsdc) > 0
      ? ` + ${requirement.extra.tipUsdc} tip (0% fee)`
      : "";

  const splitNote =
    requirement.extra.splitterContractId &&
    requirement.extra.creatorAmountUsdc &&
    requirement.extra.feeAmountUsdc
      ? ` • Split: ${requirement.extra.creatorAmountUsdc} creator + ${requirement.extra.feeAmountUsdc} treasury (${((requirement.extra.feeBps ?? 0) / 100).toFixed(1)}%)`
      : "";

  onTrace({
    id: crypto.randomUUID(),
    timestamp: now(),
    step: `GET /api/items/${slug}`,
    status: 402,
    summary: isPasskeyLive
      ? `Payment Required: ${requirement.amountUsdc} USDC${tipNote}${splitNote} • Prompting Touch ID / Passkey (secp256r1)…`
      : signer instanceof LedgerWebHidSigner
        ? `Payment Required: ${requirement.amountUsdc} USDC${tipNote}${splitNote} • Confirm on your Ledger Nano S screen…`
        : signerMode === "agent-vault"
          ? `Payment Required: ${requirement.amountUsdc} USDC${tipNote}${splitNote} • Autonomous Agent signing BudgetVault.spend…`
          : isLive
            ? `Payment Required: ${requirement.amountUsdc} USDC${tipNote}${splitNote} • Signing gasless Soroban FeeBump…`
            : `Payment Required: ${requirement.amountUsdc} USDC (${requirement.network})`,
    headers: { [X402_HEADERS.paymentRequired]: `${rawChallenge.slice(0, 44)}...` },
    payload: challenge,
  });

  // 2. Sign via WebAuthn Passkey (secp256r1), Ledger WebHID, Agent Vault, or Demo Wallet
  onStage?.("biometric");
  const nonce = `ink402-${crypto.randomUUID()}`;
  const expirationLedger =
    requirement.extra.signatureExpirationLedger ?? Math.floor(Date.now() / 5000) + 18;

  let encodedSignature: string;
  if (
    isPasskeyLive &&
    signer instanceof PasskeySigner &&
    requirement.extra.authEntryXdr &&
    requirement.extra.authEntryHashHex
  ) {
    const webauthn = await signer.signSorobanAuthHash(
      requirement.extra.authEntryHashHex,
      requirement.extra.rpId ?? "localhost",
    );
    encodedSignature = encodeBase64Json({
      x402Version: 2 as const,
      scheme: "exact" as const,
      network: requirement.network,
      payer,
      nonce,
      expirationLedger,
      authEntryXdr: requirement.extra.authEntryXdr,
      webauthn,
      mode: "testnet_live" as const,
    });
  } else if (
    isLive &&
    !(signer instanceof PasskeySigner) &&
    requirement.extra.unsignedTransactionXdr &&
    requirement.extra.networkPassphrase
  ) {
    const signedTransactionXdr = await signer.signTransactionXdr(
      requirement.extra.unsignedTransactionXdr,
      requirement.extra.networkPassphrase,
    );
    encodedSignature = encodeBase64Json({
      x402Version: 2 as const,
      scheme: "exact" as const,
      network: requirement.network,
      payer,
      nonce,
      expirationLedger,
      signedTransactionXdr,
      mode: "testnet_live" as const,
    });
  } else if (!(signer instanceof PasskeySigner) && !(signer instanceof LedgerWebHidSigner)) {
    const messageBytes = buildCanonicalChallenge({
      network: requirement.network,
      asset: requirement.asset,
      payTo: requirement.payTo,
      amount: requirement.amount,
      itemSlug: slug,
      payer,
      nonce,
      expirationLedger,
    });
    const signed = await signer.signAuthEntryPayload(messageBytes);
    encodedSignature = encodeBase64Json({
      x402Version: 2 as const,
      scheme: "exact" as const,
      network: requirement.network,
      payer,
      nonce,
      expirationLedger,
      signature: signed.signatureBase64,
      authEntryHash: signed.authEntryHashHex,
      mode: "testnet_simulated" as const,
    });
  } else if (signer instanceof PasskeySigner) {
    // Simulated local dev harness (`pnpm dev:sim`) — bypasses live Soroban RPC while testing UI & streaming
    encodedSignature = encodeBase64Json({
      x402Version: 2 as const,
      scheme: "exact" as const,
      network: requirement.network,
      payer,
      nonce,
      expirationLedger,
      signature: "simulated-passkey-sig",
      authEntryHash: nonce,
      mode: "testnet_simulated" as const,
    });
  } else {
    throw new Error("Hardware Ledger requires live Stellar Testnet mode");
  }

  // 3. Retry with PAYMENT-SIGNATURE -> Relayer submits real FeeBumpTransaction (~5s on Testnet!)
  onStage?.("settling");
  const secondRes = await fetch(`/api/items/${encodeURIComponent(slug)}`, {
    headers: {
      [X402_HEADERS.paymentSignature]: encodedSignature,
    },
  });

  if (!secondRes.ok) {
    const err = (await secondRes.json().catch(() => ({ error: "Settlement failed" }))) as {
      error?: string;
    };
    throw new Error(err.error ?? `Settlement failed (${secondRes.status})`);
  }

  const result = (await secondRes.json()) as UnlockResult;
  if (result.reusedEntitlement) {
    onTrace({
      id: crypto.randomUUID(),
      timestamp: now(),
      step: `GET /api/items/${slug} (+ PAYMENT-SIGNATURE)`,
      status: 200,
      summary: "This wallet already bought this secret. The payment was not submitted.",
    });
    return result;
  }

  const secs = result.receipt ? (result.receipt.settlementMs / 1000).toFixed(1) : "0.0";
  const settledSplit = result.receipt?.split
    ? ` (Soroban split: ${result.receipt.split.creatorAmountUsdc} creator${Number(result.receipt.split.tipUsdc) > 0 ? ` incl. ${result.receipt.split.tipUsdc} tip` : ""} + ${result.receipt.split.feeAmountUsdc} treasury)`
    : " (FeeBump gasless)";
  onTrace({
    id: crypto.randomUUID(),
    timestamp: now(),
    step: `GET /api/items/${slug} (+ PAYMENT-SIGNATURE)`,
    status: 200,
    summary: `Settled ${requirement.amountUsdc} USDC on-chain in ${secs}s${settledSplit} • Autograph #${result.autograph?.autographId.slice(0, 10)}…`,
    explorerUrl: result.receipt?.explorerUrl,
    headers: {
      [X402_HEADERS.paymentSignature]: `${encodedSignature.slice(0, 44)}...`,
    },
    payload: result.receipt,
  });

  return result;
}
