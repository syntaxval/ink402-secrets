import type { Person } from "@ink402/whisper";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { removeWallet, type WhisperWallet } from "../../lib/whisper-wallet.js";
import { Ease } from "./Ease.js";
import { InkMark } from "./InkMark.js";
import { LiveInk } from "./LiveInk.js";
import { usePassOn } from "./use-pass-on.js";
import { markSeedOf } from "./words.js";

/** Someone's ink mark, their money and their settings. */
export function YouScreen({
  wallet,
  person,
  balance,
  onNeedWallet,
  onRemoved,
}: {
  wallet: WhisperWallet | null;
  person: Person | null;
  /** In USDC. */
  balance: string | undefined;
  onNeedWallet: () => void;
  onRemoved: () => void;
}) {
  if (!wallet || !person) {
    return (
      <main className="you">
        <h1>You</h1>
        <p>You don’t have a wallet in this browser yet. It takes 12 words and a few seconds.</p>
        <button type="button" className="pill" onClick={onNeedWallet}>
          Open a wallet
        </button>
      </main>
    );
  }
  return (
    <main className="you">
      <InkMark seed={markSeedOf(wallet.address)} />
      <h1>You</h1>
      <p>
        Nobody knows your name here. On the notes you write or buy, people only see this ink mark.
      </p>
      <dl>
        <Setting title="Money">
          <p>{balance === undefined ? "Counting" : `$${balance}, all of it test money for now`}</p>
        </Setting>
        <Setting title="Notifications">
          <PassOn person={person} />
        </Setting>
        <Setting title="Touch ID or PIN">
          <p>
            {wallet.signer.kind === "passkey"
              ? "Your device asks before each payment."
              : "Not asked for in this browser. You can only choose it when you open a new wallet."}
          </p>
        </Setting>
        <Setting title="This browser">
          <RemoveWallet wallet={wallet} onRemoved={onRemoved} />
        </Setting>
      </dl>
    </main>
  );
}

function Setting({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <dt>{title}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function PassOn({ person }: { person: Person }) {
  const { state, line, error, turnOn, turnOff } = usePassOn(person);
  const isTurningOn = state === "turning on" || state === "testing";
  return (
    <Ease view={isTurningOn ? "turning on" : state} hasMovingHeight className="pass-on">
      {isTurningOn && <LiveInk />}
      {state !== "checking" && (
        <div aria-live="polite">
          {isTurningOn && <b>Turning them on</b>}
          {state === "on" && <b>On</b>}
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
    <Ease view={isAsking ? "asking" : ""} hasMovingHeight className="setting">
      {isAsking ? (
        <>
          <p>
            Do you have your 12 words? Without them, you lose this wallet, its money and its notes.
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
          Remove your wallet from it
        </button>
      )}
    </Ease>
  );
}
