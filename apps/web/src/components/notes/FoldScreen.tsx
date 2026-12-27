import type { Person } from "@ink402/whisper";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createDealer } from "../../notes/designs.js";
import type { Director } from "../../notes/director.js";
import { loadHands } from "../../notes/sheet.js";
import { StageScreen, useClearedTable } from "./stage.js";
import { useFees, useGoOn, type WalletNeed } from "./use-fees.js";
import { usePassOn } from "./use-pass-on.js";
import { type Draft, priceInUnits } from "./WriteScreen.js";
import { feeParts, markSeedOf, usd } from "./words.js";

const dealNext = createDealer();

/** Hands the author a finished note with their words on it, and sells it. */
export function FoldScreen({
  draft,
  person,
  director,
  onSold,
  ...need
}: WalletNeed & {
  draft: Draft;
  person: Person | null;
  director: Director | null;
  onSold: () => void;
}) {
  const queryClient = useQueryClient();
  const address = person?.wallet.address;
  // Kept here, because the form is emptied once this is sold.
  const [{ text, title }] = useState({ text: draft.text.trim(), title: draft.title.trim() });
  const [price] = useState(() => priceInUnits(draft));
  const [dealt, setDealt] = useState(dealNext);
  const markSeed = address ? markSeedOf(address) : dealt.seed;
  const fees = useFees(person);
  const passOn = usePassOn(person);
  const sell = useMutation({
    mutationFn: async () => {
      if (!person || !fees.data) throw new Error("The fee isn't known yet");
      void director?.turn(0);
      const look = { design: dealt.design.id, seed: dealt.seed };
      await person.seal(title, text, price, fees.data, look);
    },
    onError: () => void director?.turn(1),
    onSuccess: () => {
      void director?.land();
      onSold();
      void queryClient.invalidateQueries({ queryKey: ["whisper"] });
    },
  });

  useGoOn(need, person !== null, fees.data, "seal", sell.mutate);
  const start = () => {
    if (person) sell.mutate();
    else if (fees.data) need.onNeedWallet(`seal it for ${usd(fees.data.seal)}`, fees.data.seal);
  };

  useClearedTable(director);
  const shown = useRef<typeof dealt | null>(null);
  useEffect(() => {
    if (!director) return;
    let isOver = false;
    void loadHands().then(() => {
      if (isOver) return;
      const content = { ...dealt, markSeed, text };
      // With a new wallet, only the ink mark changes.
      if (shown.current === dealt) director.put(content, 1);
      else void director.deal(content);
      shown.current = dealt;
    });
    return () => {
      isOver = true;
    };
  }, [director, dealt, markSeed, text]);

  const goTo = (hash: string) => () => {
    window.location.hash = hash;
  };
  const { design } = dealt;
  const shared = { director, color: design.stage };
  if (sell.isSuccess)
    return <StageScreen {...shared} {...describeSold(passOn, goTo("#/opened"))} />;
  if (sell.isPending) {
    return (
      <StageScreen {...shared} title="Sealing your note" isBusy onBack={goTo("#/opened")}>
        Once it’s sealed, only people who buy it can read it. This takes about ten seconds.
      </StageScreen>
    );
  }
  return (
    <StageScreen
      {...shared}
      title={design.name}
      error={sell.error ?? fees.error}
      note={
        fees.data &&
        `Costs ${usd(fees.data.seal)}. All included: ${feeParts(fees.data.seal, fees.data.opening, "sealing")}`
      }
      onBack={goTo("#/write")}
      actions={
        <>
          <button type="button" className="quiet" onClick={() => setDealt(dealNext())}>
            Deal me another
          </button>
          <button type="button" className="main" disabled={!fees.data} onClick={start}>
            Fold and sell
          </button>
        </>
      }
    >
      {design.line}
      {design.isRare && " Rare, about 1 in 20."}
    </StageScreen>
  );
}

/** What to show once a note is for sale, and while its author turns notifications on. */
function describeSold(
  { state, line, error, turnOn }: ReturnType<typeof usePassOn>,
  onDone: () => void,
) {
  if (state === "turning on" || state === "testing") {
    return { title: "Turning notifications on", children: line, isBusy: true, onBack: onDone };
  }
  const canAsk = state === "off";
  return {
    title: state === "on" ? "It’s for sale, and notifications are on" : "It’s for sale",
    children: canAsk
      ? "You are the only one who knows, so this browser has to pass it on to the first buyer. Allow notifications and you can close the page."
      : line,
    error,
    isReady: state !== "checking",
    onBack: onDone,
    actions: (
      <>
        {canAsk && (
          <button type="button" className="quiet" onClick={onDone}>
            Later
          </button>
        )}
        <button type="button" className="main" onClick={canAsk ? turnOn : onDone}>
          {canAsk ? (error ? "Try again" : "Allow notifications") : "See my secrets"}
        </button>
      </>
    ),
  };
}
