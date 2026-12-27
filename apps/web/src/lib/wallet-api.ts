import { createPasskey } from "@ink402/signers";
import type { Fees } from "@ink402/whisper";

/** Ask this device for a new passkey. */
export async function createWalletPasskey() {
  const { rpId, rpName } = await get<{ rpId: string; rpName: string }>("/api/wallets/config");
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
  return (await get<{ balanceUsdc: string }>(`/api/wallets/${address}/balance`)).balanceUsdc;
}

/** What someone without a wallet will pay. It includes opening one. */
export const fetchFeesForNewWallet = () => get<Fees>("/api/whisper/fees/new");

async function get<T>(path: string): Promise<T> {
  const response = await fetch(path);
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `The server didn't answer (${response.status})`);
  return body;
}
