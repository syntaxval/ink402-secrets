import type { Person } from "@ink402/whisper";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { canReceivePushes, isPushOn, turnPushOff, turnPushOn } from "../../lib/whisper-push.js";

/** Whether this browser passes secrets on while the page is closed. `isOn` is null until known. */
export function usePassOn({ wallet }: Person) {
  const queryClient = useQueryClient();
  const queryKey = ["whisper", "push", wallet.address];
  const saved = useQuery({ queryKey, queryFn: () => isPushOn(wallet.address), retry: 1 });
  const change = useMutation({
    mutationFn: () => (saved.data ? turnPushOff() : turnPushOn(wallet)),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  return {
    isPossible: canReceivePushes(),
    isOn: saved.data ?? null,
    isPending: saved.isPending || change.isPending,
    error: change.error ?? saved.error,
    toggle: () => change.mutate(),
  };
}
