import type { Person } from "@ink402/whisper";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createDealer } from "../../notes/designs.js";
import type { Director } from "../../notes/director.js";
import { loadHands } from "../../notes/sheet.js";
import { openingPart } from "./NoteScreen.js";
import { StageScreen, useClearedTable } from "./stage.js";
import { usePassOn } from "./use-pass-on.js";
import { type Draft, priceInUnits } from "./WriteScreen.js";
import { markSeedOf, usd } from "./words.js";

const dealNext = createDealer();

/** Hands the author a finished note with their words on it, and sells it. */
export function FoldScreen({
  draft,
  person,
  director,
  onNeedWallet,
  onSold,
}: {
  draft: Draft;
  person: Person | null;
  director: Director | null;
  onNeedWallet: () => void;
  onSold: () => void;
}) {
  const queryClient = useQueryClient();
  const address = person?.wallet.address;
  // Kept here, because the form is emptied once this is sold.
  const [{ text, title }] = useState({ text: draft.text.trim(), title: draft.title.trim() });
  const [price] = useState(() => priceInUnits(draft));
  const [dealt, setDealt] = useState(dealNext);
  const markSeed = address ? markSeedOf(address) : dealt.seed;
  const fees = useQuery({
    queryKey: ["whisper", "fees", address],
    queryFn: () => (person as Person).fees(),
    enabled: person !== null,
    refetchInterval: 60_000,
  });
  const sell = useMutation({
    mutationFn: async () => {
      if (!person || !fees.data) throw new Error("The fee isn't known yet");
      void director?.turn(0);
      const look = { design: dealt.design.id, seed: dealt.seed };
      await person.seal(title, text, price, fees.data, look);
    },
    onError: () => void director?.turn(1),
    onSuccess: () => {
      onSold();
      void queryClient.invalidateQueries({ queryKey: ["whisper"] });
    },
  });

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
  if (sell.isSuccess && person) {
    return (
      <Sold person={person} color={design.stage} director={director} onDone={goTo("#/mine")} />
    );
  }
  return (
    <StageScreen
      director={director}
      color={design.stage}
      title={design.name}
      error={sell.error ?? fees.error}
      note={fees.data && `costs ${usd(fees.data.seal)}${openingPart(fees.data.opening)}`}
      onBack={goTo("#/write")}
      actions={
        <>
          <button
            type="button"
            className="quiet"
            disabled={sell.isPending}
            onClick={() => setDealt(dealNext())}
          >
            Deal me another
          </button>
          <button
            type="button"
            className="main"
            disabled={sell.isPending || (person !== null && !fees.data)}
            onClick={() => (person ? sell.mutate() : onNeedWallet())}
          >
            {sell.isPending ? "Sealing it" : "Fold and sell"}
          </button>
        </>
      }
    >
      {design.line}
      {design.isRare && " Rare, about 1 in 20."}
    </StageScreen>
  );
}

function Sold({
  person,
  color,
  director,
  onDone,
}: {
  person: Person;
  color: string;
  director: Director | null;
  onDone: () => void;
}) {
  const passOn = usePassOn(person);
  const canAsk = passOn.isPossible && passOn.isOn === false;
  return (
    <StageScreen
      director={director}
      color={color}
      title="It’s for sale"
      error={passOn.error}
      onBack={onDone}
      actions={
        <>
          {canAsk && (
            <button type="button" className="quiet" onClick={onDone}>
              Later
            </button>
          )}
          <button
            type="button"
            className="main"
            disabled={passOn.isPending}
            onClick={canAsk ? passOn.toggle : onDone}
          >
            {canAsk ? (passOn.isPending ? "One moment" : "Allow notifications") : "See my notes"}
          </button>
        </>
      }
    >
      {passOn.isOn
        ? "When someone pays, this browser passes it on and tells you. You can close the page."
        : `You are the only one who knows, so this browser has to pass it on to the first buyer. ${
            canAsk
              ? "Allow notifications and you can close the page."
              : "Keep the page open for that."
          }`}
    </StageScreen>
  );
}
