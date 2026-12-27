import type { Person } from "@ink402/whisper";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { canReceivePushes, isPushOn, turnPushOff, turnPushOn } from "../../lib/whisper-push.js";

/**
 * Whether this browser passes secrets on while the page is closed.
 * `turning on` lasts until the browser has an address for notifications, which can take a while.
 * `testing` lasts until the first notification arrives.
 */
type PassOnState = "impossible" | "checking" | "off" | "turning on" | "testing" | "on";

export function usePassOn(person: Person | null) {
  const queryClient = useQueryClient();
  const queryKey = ["whisper", "push", person?.wallet.address];
  const [isTesting, setIsTesting] = useState(false);
  const saved = useQuery({
    queryKey,
    queryFn: () => isPushOn((person as Person).wallet.address),
    enabled: person !== null,
    retry: 1,
  });
  const turnOn = useMutation({
    mutationFn: () => turnPushOn((person as Person).wallet, () => setIsTesting(true)),
    onSettled: () => {
      setIsTesting(false);
      return queryClient.invalidateQueries({ queryKey });
    },
  });
  const turnOff = useMutation({
    mutationFn: turnPushOff,
    onSettled: () => {
      turnOn.reset();
      return queryClient.invalidateQueries({ queryKey });
    },
  });

  let state: PassOnState;
  if (!canReceivePushes()) state = "impossible";
  else if (turnOn.isPending) state = isTesting ? "testing" : "turning on";
  else if (saved.isPending) state = "checking";
  else state = saved.data ? "on" : "off";
  return {
    state,
    line: describe(state, turnOn.data),
    error: turnOn.error ?? turnOff.error ?? saved.error,
    turnOn: () => turnOn.mutate(),
    turnOff: () => turnOff.mutate(),
  };
}

function describe(state: PassOnState, hasArrived: boolean | undefined) {
  switch (state) {
    case "checking":
      return "";
    case "impossible":
      return "Keep this page open to pass your notes on. This browser can’t do it while the page is closed.";
    case "off":
      return "This page has to be open to pass your notes on, unless you allow notifications.";
    case "turning on":
      return "Your browser is asking for an address to reach you at. This can take up to a minute.";
    case "testing":
      return "A test notification is on its way to you.";
    case "on":
      if (hasArrived === false) {
        return "Notifications are on, but the test one hasn’t arrived yet. Keep this page open until you see it.";
      }
      return `${
        hasArrived
          ? "The test one arrived. If you didn’t see it, allow notifications from this browser in your computer’s settings. "
          : ""
      }You can close this page, and your browser still passes your notes on. It only has to be running.`;
  }
}
