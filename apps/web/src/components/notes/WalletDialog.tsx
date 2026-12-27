import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { generateRecoveryPhrase } from "../../lib/recovery-phrase.js";
import { createWallet, restoreWallet, type WhisperWallet } from "../../lib/whisper-wallet.js";

/** Opens a wallet the first time someone pays or sells, or brings one back. */
export function WalletDialog({
  onWallet,
  onClose,
}: {
  onWallet: (wallet: WhisperWallet) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="wallet-title"
      onCancel={(event) => {
        // A wallet that is being opened can't be stopped any more.
        if (isBusy) event.preventDefault();
      }}
      onClose={onClose}
    >
      {isRestoring ? (
        <Restore onWallet={onWallet} onBusy={setIsBusy} onBack={() => setIsRestoring(false)} />
      ) : (
        <Create onWallet={onWallet} onBusy={setIsBusy} onRestore={() => setIsRestoring(true)} />
      )}
      <button
        type="button"
        className="link"
        disabled={isBusy}
        onClick={() => dialog.current?.close()}
      >
        Not now
      </button>
    </dialog>
  );
}

interface StepProps {
  onWallet: (wallet: WhisperWallet) => void;
  onBusy: (isBusy: boolean) => void;
}

function Create({ onWallet, onBusy, onRestore }: StepProps & { onRestore: () => void }) {
  const [phrase] = useState(generateRecoveryPhrase);
  const [isSaved, setIsSaved] = useState(false);
  const [withPasskey, setWithPasskey] = useState(false);
  const copy = useMutation({ mutationFn: () => navigator.clipboard.writeText(phrase) });
  const create = useMutation({
    mutationFn: () => createWallet(phrase, withPasskey),
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: onWallet,
  });
  return (
    <>
      <h2 id="wallet-title">Your wallet is these 12 words</h2>
      <p>
        They bring back your money and your notes on any device. You only see them now, and nobody
        can replace them. Whoever has them has everything.
      </p>
      <p className="words">{phrase}</p>
      <button type="button" className="quiet" onClick={() => copy.mutate()}>
        {copy.isSuccess ? "Copied" : "Copy the words"}
      </button>
      {copy.isError && (
        <p role="alert">Your browser didn’t allow copying. Select the words and copy them.</p>
      )}
      <label>
        <input
          type="checkbox"
          checked={isSaved}
          disabled={create.isPending}
          onChange={(event) => setIsSaved(event.target.checked)}
        />
        I saved them
      </label>
      <label>
        <input
          type="checkbox"
          checked={withPasskey}
          disabled={create.isPending}
          onChange={(event) => setWithPasskey(event.target.checked)}
        />
        Also ask for Touch ID or my PIN before each payment
      </label>
      <button
        type="button"
        className="pill"
        disabled={!isSaved || create.isPending}
        onClick={() => create.mutate()}
      >
        {create.isPending ? "Opening your wallet" : "Open my wallet"}
      </button>
      {create.error && <p role="alert">{create.error.message}</p>}
      <button type="button" className="link" disabled={create.isPending} onClick={onRestore}>
        I already have 12 words
      </button>
    </>
  );
}

function Restore({ onWallet, onBusy, onBack }: StepProps & { onBack: () => void }) {
  const [phrase, setPhrase] = useState("");
  const restore = useMutation({
    mutationFn: () => restoreWallet(phrase),
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: onWallet,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    restore.mutate();
  };
  return (
    <form onSubmit={submit}>
      <h2 id="wallet-title">Bring back your wallet</h2>
      <p>The words stay in this browser. The server never gets them.</p>
      <textarea
        aria-label="Your 12 words"
        placeholder="Paste your 12 words"
        required
        rows={3}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        value={phrase}
        onChange={(event) => setPhrase(event.target.value)}
      />
      <button type="submit" className="pill" disabled={restore.isPending}>
        {restore.isPending ? "Looking for your wallet" : "Bring it back"}
      </button>
      {restore.error && <p role="alert">{restore.error.message}</p>}
      <button type="button" className="link" disabled={restore.isPending} onClick={onBack}>
        Open a new wallet instead
      </button>
    </form>
  );
}
