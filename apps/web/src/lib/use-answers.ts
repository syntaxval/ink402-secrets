import type { Person } from "@ink402/whisper";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ANSWER_LOCK } from "./whisper-storage.js";

/** Answer buyers while this page is open. Only one tab does it at a time. */
export function useAnswers(person: Person | null) {
  const queryClient = useQueryClient();
  const queryKey = ["whisper", "answer", person?.wallet.address];
  const { data } = useQuery({
    queryKey,
    enabled: person !== null,
    // A free Cloudflare account takes 100,000 requests a day from everyone together.
    refetchInterval: () => (document.hidden ? 30_000 : 10_000),
    refetchIntervalInBackground: true,
    queryFn: async () => {
      const answered = await navigator.locks.request(
        ANSWER_LOCK,
        { ifAvailable: true },
        async (lock) => {
          if (!lock || !person) return { isStuck: false };
          const results = await person.answerWaiting();
          for (const { error } of results) {
            if (error) console.warn(`[whisper] Didn't pass a secret on: ${error}`);
          }
          return { isStuck: (await person.undelivered()) !== null };
        },
      );
      return answered;
    },
  });
  const goOn = async () => {
    await person?.forgetUndelivered();
    await queryClient.invalidateQueries({ queryKey });
  };
  return { isStuck: data?.isStuck ?? false, goOn };
}
