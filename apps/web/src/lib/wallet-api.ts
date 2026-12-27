import { createPasskey } from "@ink402/signers";
import type { Fees } from "@ink402/whisper";

/** Ask this device for a new passkey. */
export async function createWalletPasskey() {
  // Passkeys belong to the site that makes them. They stop working if it moves to another address.
  const rpId = window.location.hostname;
  const rpName = "ink402";
  const created = new Date().toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const userName = `${rpName} · ${created}`;
  return { rpId, ...(await createPasskey({ rpId, rpName, userName, displayName: rpName })) };
}

/** In USDC, such as "499.96". */
export async function fetchBalance(address: string): Promise<string> {
  return (await call<{ balanceUsdc: string }>(`/api/wallets/${address}/balance`)).balanceUsdc;
}

/** What someone without a wallet will pay. It includes opening one. */
export const fetchFeesForNewWallet = () => call<Fees>("/api/whisper/fees/new");

export async function deleteOnServer(address: string, signature: string) {
  await call(`/api/wallets/${address}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signature }),
  });
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `The server didn't answer (${response.status})`);
  return body;
}

/** Feedback for the person who made this site. */
export const sendMessage = (message: { text: string; replyTo: string }) =>
  call("/api/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(message),
  });
