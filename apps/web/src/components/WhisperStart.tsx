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
  const [isWritten, setIsWritten] = useState(false);
  const create = useMutation({
    mutationFn: () => createWallet(phrase, withPasskey),
    onSuccess: onWallet,
  });
  return (
    <section className="flex flex-col items-start gap-4">
      <h2 className="text-lg font-semibold text-slate-100">Write down these 12 words</h2>
      <p>
        They bring back your wallet, the secrets you wrote and the ones you bought. This is the only
        time you see them. Nobody can replace them, and whoever has them has all of it.
      </p>
      <ol className="grid w-full list-inside list-decimal grid-cols-2 gap-2 rounded-lg bg-slate-900 p-4 font-mono text-slate-100 sm:grid-cols-3">
        {phrase.split(" ").map((word, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a word can appear twice, and the order never changes
          <li key={index}>{word}</li>
        ))}
      </ol>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={isWritten}
          disabled={create.isPending}
          onChange={(event) => setIsWritten(event.target.checked)}
        />
        I wrote them down
      </label>
      <div className="flex gap-3">
        <button
          type="button"
          className={button}
          disabled={!isWritten || create.isPending}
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
        Your 12 words, in order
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
