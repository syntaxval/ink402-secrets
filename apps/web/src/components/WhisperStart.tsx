import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { generateRecoveryPhrase } from "../lib/recovery-phrase.js";
import { createWallet, restoreWallet, type WhisperWallet } from "../lib/whisper-wallet.js";
import { button, field, Problem, quietButton } from "./whisper-ui.js";

type Step =
  | { name: "choose" }
  | { name: "create"; withPasskey: boolean; phrase: string }
  | { name: "restore" };

/** Open a wallet, or bring one back. */
export function WhisperStart({ onWallet }: { onWallet: (wallet: WhisperWallet) => void }) {
  const [step, setStep] = useState<Step>({ name: "choose" });
  const back = () => setStep({ name: "choose" });
  const create = (withPasskey: boolean) =>
    setStep({ name: "create", withPasskey, phrase: generateRecoveryPhrase() });

  if (step.name === "create") return <CreateWallet {...step} onBack={back} onWallet={onWallet} />;
  if (step.name === "restore") return <RestoreWallet onBack={back} onWallet={onWallet} />;
  return (
    <section className="flex flex-col items-start gap-3">
      <h2 className="text-lg font-semibold text-slate-100">Open a test wallet</h2>
      <button type="button" className={button} onClick={() => create(false)}>
        New wallet with 12 words
      </button>
      <button type="button" className={quietButton} onClick={() => create(true)}>
        New wallet with 12 words and a passkey
      </button>
      <button type="button" className={quietButton} onClick={() => setStep({ name: "restore" })}>
        I already have 12 words
      </button>
      <p className="text-sm">
        A passkey asks for Touch ID or your device's PIN before each payment. Without one, anyone
        who can use this browser can spend what is in the wallet.
      </p>
    </section>
  );
}

function CreateWallet({
  phrase,
  withPasskey,
  onBack,
  onWallet,
}: {
  phrase: string;
  withPasskey: boolean;
  onBack: () => void;
  onWallet: (wallet: WhisperWallet) => void;
}) {
  const [isSaved, setIsSaved] = useState(false);
  const copy = useMutation({ mutationFn: () => navigator.clipboard.writeText(phrase) });
  const create = useMutation({
    mutationFn: () => createWallet(phrase, withPasskey),
    onSuccess: onWallet,
  });
  return (
    <section className="flex flex-col items-start gap-4">
      <h2 className="text-lg font-semibold text-slate-100">Save these 12 words</h2>
      <p>
        They bring back your wallet, the secrets you wrote and the ones you bought. This is the only
        time you see them. Nobody can replace them, and whoever has them has all of it.
      </p>
      <p className="w-full select-all rounded-lg bg-slate-900 p-4 font-mono text-slate-100">
        {phrase}
      </p>
      <button type="button" className={quietButton} onClick={() => copy.mutate()}>
        {copy.isSuccess ? "Copied" : "Copy the words"}
      </button>
      {copy.isError && (
        <p role="alert" className="text-sm text-rose-400">
          Your browser didn't allow copying. Click the words to select them, then copy them.
        </p>
      )}
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={isSaved}
          disabled={create.isPending}
          onChange={(event) => setIsSaved(event.target.checked)}
        />
        I saved them
      </label>
      <div className="flex gap-3">
        <button
          type="button"
          className={button}
          disabled={!isSaved || create.isPending}
          onClick={() => create.mutate()}
        >
          {create.isPending ? "Opening your wallet" : "Open my wallet"}
        </button>
        <button type="button" className={quietButton} disabled={create.isPending} onClick={onBack}>
          Back
        </button>
      </div>
      <Problem error={create.error} />
    </section>
  );
}

function RestoreWallet({
  onBack,
  onWallet,
}: {
  onBack: () => void;
  onWallet: (wallet: WhisperWallet) => void;
}) {
  const [phrase, setPhrase] = useState("");
  const restore = useMutation({
    mutationFn: () => restoreWallet(phrase),
    onSuccess: onWallet,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    restore.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col items-start gap-4">
      <h2 className="text-lg font-semibold text-slate-100">Bring back your wallet</h2>
      <label className="flex w-full flex-col gap-1">
        Paste your 12 words
        <textarea
          className={field}
          required
          rows={3}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={phrase}
          onChange={(event) => setPhrase(event.target.value)}
        />
      </label>
      <p className="text-sm">The words stay in this browser. The server never gets them.</p>
      <div className="flex gap-3">
        <button type="submit" className={button} disabled={restore.isPending}>
          {restore.isPending ? "Looking for your wallet" : "Bring it back"}
        </button>
        <button type="button" className={quietButton} disabled={restore.isPending} onClick={onBack}>
          Back
        </button>
      </div>
      <Problem error={restore.error} />
    </form>
  );
}
