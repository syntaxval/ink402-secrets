import { createPasskeyCredential } from "@ink402/signers";

/** Create a passkey on this device, and a wallet that it and the 12 words can sign for. */
export async function openPasskeyWallet(recoveryKeyHex: string) {
  const { rpId, rpName } = await call<{ rpId: string; rpName: string }>("/api/passkey/config");
  const created = new Date().toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const { credentialIdBase64Url: credentialId, publicKeyHex } = await createPasskeyCredential({
    rpId,
    rpName,
    userName: `${rpName} · ${created}`,
    displayName: rpName,
  });
  const address = await openWallet({ credentialId, publicKeyHex, recoveryKeyHex });
  return { address, credentialId, rpId };
}

/** Returns the new wallet's address. */
export async function openWallet(keys: {
  credentialId?: string;
  publicKeyHex?: string;
  recoveryKeyHex: string;
}): Promise<string> {
  const { contractId } = await call<{ contractId: string }>("/api/passkey/account", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(keys),
  });
  return contractId;
}

export async function findWallet(recoveryKeyHex: string): Promise<string> {
  const { contractId } = await call<{ contractId: string }>(
    `/api/passkey/recovery/${recoveryKeyHex}`,
  );
  return contractId;
}

/** In USDC, such as "499.96". */
export async function fetchBalance(address: string): Promise<string> {
  const { balanceUsdc } = await call<{ balanceUsdc: string }>(`/api/demo/account/${address}`);
  return balanceUsdc;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `The server didn't answer (${response.status})`);
  return body;
}
