import type { Fees, Person } from "@ink402/whisper";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { fetchFeesForNewWallet } from "../../lib/wallet-api.js";

/** What someone who opens a wallet first needs, to go on where they were. */
export interface WalletNeed {
  onNeedWallet: (purpose: string, fee: string) => void;
  /** The fee they agreed to before they had a wallet. */
  agreedFee: string | null;
  onWentOn: () => void;
}

/** The fees for this person. Without a wallet they include opening one. */
export function useFees(person: Person | null, isNeeded = true) {
  return useQuery({
    queryKey: ["whisper", "fees", person?.wallet.address ?? "new"],
    queryFn: () => (person ? person.fees() : fetchFeesForNewWallet()),
    enabled: isNeeded,
    refetchInterval: 120_000,
  });
}

/** Do what someone agreed to before their wallet opened, unless it became more expensive. */
export function useGoOn(
  { agreedFee, onWentOn }: WalletNeed,
  isReady: boolean,
  fees: Fees | undefined,
  action: "seal" | "ask",
  run: () => void,
) {
  const latest = useRef({ run, onWentOn });
  latest.current = { run, onWentOn };
  useEffect(() => {
    if (agreedFee === null || !isReady || !fees) return;
    latest.current.onWentOn();
    if (BigInt(fees[action]) <= BigInt(agreedFee)) latest.current.run();
  }, [agreedFee, isReady, fees, action]);
}
