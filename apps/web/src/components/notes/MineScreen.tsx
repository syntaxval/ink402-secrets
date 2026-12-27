import type { OwnSecret, Person } from "@ink402/whisper";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { removeWallet, type WhisperWallet } from "../../lib/whisper-wallet.js";
import { Ease } from "./Ease.js";
import { LiveInk } from "./LiveInk.js";
import { NoteGrid } from "./NoteGrid.js";
import { usePassOn } from "./use-pass-on.js";
import { place, usd } from "./words.js";

export function MineScreen({
  wallet,
  person,
  secrets,
  error,
  onNeedWallet,
  onRemoved,
}: {
  wallet: WhisperWallet | null;
  person: Person | null;
  secrets: OwnSecret[] | undefined;
  error: Error | null;
  onNeedWallet: () => void;
  onRemoved: () => void;
}) {
  return (
    <main>
      <header className="head">
        <h1>Mine</h1>
        <p>
          Notes you wrote and notes you know. When someone buys a note you bought before them, and
          your browser passes it on, you keep 10%.
        </p>
        {person ? (
          <PassOn person={person} />
        ) : (
          <button type="button" className="pill" onClick={onNeedWallet}>
            Open a wallet
          </button>
        )}
        {error && <p role="alert">{error.message}</p>}
        {secrets?.length === 0 && <p>You haven’t written or bought any yet.</p>}
      </header>
      {secrets && <NoteGrid secrets={secrets} describe={describe} />}
      {wallet && <RemoveWallet wallet={wallet} onRemoved={onRemoved} />}
    </main>
  );
}

function describe({ status, buyers, number, price }: OwnSecret) {
  if (status === "waiting") return "Waiting for someone who knows";
  if (status === "wrote") return `${usd(price)}   ${buyers === 1 ? "1 buyer" : `${buyers} buyers`}`;
  return number === null ? "You know this" : `You are the ${place(number)} to know`;
}

function PassOn({ person }: { person: Person }) {
  const { state, line, error, turnOn, turnOff } = usePassOn(person);
  const isTurningOn = state === "turning on" || state === "testing";
  return (
    <Ease view={isTurningOn ? "turning on" : state} hasMovingHeight className="pass-on">
      {isTurningOn && <LiveInk />}
      {state !== "checking" && (
        <div aria-live="polite">
          {isTurningOn && <h2>Turning notifications on</h2>}
          {state === "on" && <h2>Notifications are on</h2>}
          <Ease view={line}>
            <p>{line}</p>
          </Ease>
          {state === "off" && (
            <button type="button" className="pill" onClick={turnOn}>
              {error ? "Try again" : "Allow notifications"}
            </button>
          )}
          {state === "on" && (
            <button type="button" className="link" onClick={turnOff}>
              Turn them off
            </button>
          )}
          {error && <p role="alert">{error.message}</p>}
        </div>
      )}
    </Ease>
  );
}

function RemoveWallet({ wallet, onRemoved }: { wallet: WhisperWallet; onRemoved: () => void }) {
  const [isAsking, setIsAsking] = useState(false);
  const remove = useMutation({ mutationFn: () => removeWallet(wallet), onSuccess: onRemoved });
  return (
    <footer>
      <Ease view={isAsking ? "asking" : ""} hasMovingHeight className="foot">
        {isAsking ? (
          <>
            <p>
              Do you have your 12 words? Without them, you lose this wallet, its money and its
              notes.
            </p>
            <div className="buttons">
              <button type="button" className="pill" onClick={() => setIsAsking(false)}>
                Keep it
              </button>
              <button
                type="button"
                className="link"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
              >
                I have them, remove it
              </button>
            </div>
            {remove.error && <p role="alert">{remove.error.message}</p>}
          </>
        ) : (
          <button type="button" className="link" onClick={() => setIsAsking(true)}>
            Remove this wallet from this browser
          </button>
        )}
      </Ease>
    </footer>
  );
}
