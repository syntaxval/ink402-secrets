import { useMutation } from "@tanstack/react-query";
import { type FormEvent, Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { generateRecoveryPhrase } from "../../lib/recovery-phrase.js";
import {
  createWallet,
  type OpeningStep,
  restoreWallet,
  type WhisperWallet,
} from "../../lib/whisper-wallet.js";
import { Ease } from "./Ease.js";
import { LiveInk } from "./LiveInk.js";
import { markSeedOf } from "./words.js";

/** Long enough to see your own ink mark, before what you wanted to do goes on. */
const SHOW_MARK_MS = 2_800;
const CLOSE_MS = 260;

const STEPS: Record<OpeningStep, string> = {
  passkey: "Your device is making a key. Confirm it there.",
  opening: "This takes about 15 seconds.",
  checking: "Almost there. Checking that only you can use it.",
};

/** Opens a wallet the first time someone pays or sells, or brings one back. */
export function WalletDialog({
  purpose,
  onWallet,
  onGoOn,
  onClose,
}: {
  /** What happens right after a new wallet opens, such as "pay $0.29". */
  purpose: string | null;
  onWallet: (wallet: WhisperWallet) => void;
  onGoOn: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [opened, setOpened] = useState<WhisperWallet | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  const close = (then: () => void) => {
    setIsClosing(true);
    setTimeout(then, CLOSE_MS);
  };
  const goOn = useRef(() => {});
  goOn.current = () => close(onGoOn);
  useEffect(() => {
    if (!opened || purpose === null) return;
    const timer = setTimeout(() => goOn.current(), SHOW_MARK_MS);
    return () => clearTimeout(timer);
  }, [opened, purpose]);

  const finish = (wallet: WhisperWallet) => {
    onWallet(wallet);
    if (isRestoring) close(onClose);
    else setOpened(wallet);
  };
  return (
    <dialog
      ref={dialog}
      aria-labelledby="wallet-title"
      onCancel={(event) => {
        event.preventDefault();
        // A wallet that is being opened can't be stopped any more.
        if (!isBusy) close(onClose);
      }}
      onClose={onClose}
      data-closing={isClosing || undefined}
    >
      <Ease view={isRestoring ? "restore" : "create"} hasMovingHeight className="step">
        {isRestoring ? (
          <Restore
            onWallet={finish}
            onBusy={setIsBusy}
            onBack={() => setIsRestoring(false)}
            onClose={() => close(onClose)}
          />
        ) : (
          <Create
            purpose={purpose}
            opened={opened}
            onWallet={finish}
            onBusy={setIsBusy}
            onRestore={() => setIsRestoring(true)}
            onClose={() => close(onClose)}
          />
        )}
      </Ease>
    </dialog>
  );
}

interface StepProps {
  onWallet: (wallet: WhisperWallet) => void;
  onBusy: (isBusy: boolean) => void;
  onClose: () => void;
}

function Create({
  purpose,
  opened,
  onWallet,
  onBusy,
  onRestore,
  onClose,
}: StepProps & {
  purpose: string | null;
  opened: WhisperWallet | null;
  onRestore: () => void;
}) {
  const [phrase] = useState(generateRecoveryPhrase);
  const [isSaved, setIsSaved] = useState(false);
  const [withPasskey, setWithPasskey] = useState(false);
  const [step, setStep] = useState<OpeningStep>("opening");
  const copy = useMutation({ mutationFn: () => navigator.clipboard.writeText(phrase) });
  const create = useMutation({
    mutationFn: () => createWallet(phrase, withPasskey, setStep),
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: onWallet,
  });
  const form = (
    <>
      <h2 id="wallet-title">Your wallet is these 12 words</h2>
      <p>
        They bring back your money and your notes on any device. You only see them now, and nobody
        can replace them. Whoever has them has everything.
      </p>
      <p className="words">
        {phrase.split(" ").map((word, i) => (
          // The space keeps the words apart when someone copies them by hand.
          // biome-ignore lint/suspicious/noArrayIndexKey: a word can be there twice.
          <Fragment key={i}>
            <span>{word}</span>{" "}
          </Fragment>
        ))}
      </p>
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
          onChange={(event) => setIsSaved(event.target.checked)}
        />
        I saved them
      </label>
      <label>
        <input
          type="checkbox"
          checked={withPasskey}
          onChange={(event) => setWithPasskey(event.target.checked)}
        />
        Also ask for Touch ID or my PIN before each payment
      </label>
      <button type="button" className="pill" disabled={!isSaved} onClick={() => create.mutate()}>
        {purpose ? `Open my wallet and ${purpose}` : "Open my wallet"}
      </button>
      {create.error && <p role="alert">{create.error.message}</p>}
      <button type="button" className="link" onClick={onRestore}>
        I already have 12 words
      </button>
      <button type="button" className="link" onClick={onClose}>
        Not now
      </button>
    </>
  );
  return (
    <Ease view={opened || create.isPending ? "ink" : "form"} hasMovingHeight className="step">
      {opened ? (
        <Inky
          title="Your wallet is open"
          text={`This ink mark is yours. People see it when you pass a note on.${
            purpose ? ` Next, you ${purpose}.` : ""
          }`}
          seed={markSeedOf(opened.address)}
        >
          {purpose ? (
            <button type="button" className="link" onClick={onClose}>
              Not now
            </button>
          ) : (
            <button type="button" className="pill" onClick={onClose}>
              Done
            </button>
          )}
        </Inky>
      ) : create.isPending ? (
        <Inky title="Opening your wallet" text={STEPS[step]} />
      ) : (
        form
      )}
    </Ease>
  );
}

function Restore({ onWallet, onBusy, onBack, onClose }: StepProps & { onBack: () => void }) {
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
  const form = (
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
      <button type="submit" className="pill">
        Bring it back
      </button>
      {restore.error && <p role="alert">{restore.error.message}</p>}
      <button type="button" className="link" onClick={onBack}>
        Open a new wallet instead
      </button>
      <button type="button" className="link" onClick={onClose}>
        Not now
      </button>
    </form>
  );
  return (
    <Ease view={restore.isPending ? "ink" : "form"} hasMovingHeight className="step">
      {restore.isPending ? (
        <Inky title="Looking for your wallet" text="This takes a few seconds." />
      ) : (
        form
      )}
    </Ease>
  );
}

function Inky({
  title,
  text,
  seed,
  children,
}: {
  title: string;
  text: string;
  seed?: number;
  children?: ReactNode;
}) {
  return (
    <div className="inky" aria-live="polite">
      <LiveInk {...(seed === undefined ? {} : { seed })} />
      <Ease view={title + text} hasMovingHeight className="step">
        <h2 id="wallet-title">{title}</h2>
        <p>{text}</p>
        {children}
      </Ease>
    </div>
  );
}
