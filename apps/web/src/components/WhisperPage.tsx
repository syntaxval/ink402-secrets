import { atomicUnitsToUsdc, SECRET_LIMITS, usdcToAtomicUnits } from "@ink402/shared";
import { buildWebAuthnSignatureScVal, PasskeySigner } from "@ink402/signers";
import { type ListedSecret, Person, type Progress } from "@ink402/whisper";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useMemo, useState } from "react";
import { hydrateWalletState, STORAGE_KEYS } from "../lib/wallet-storage.js";
import { type PasskeyWalletState, provisionPasskeyWallet } from "../lib/x402-client.js";

/** How long a buyer's money waits for an answer, in ledgers of about 5 seconds. */
const WAITING_TIMES = [
  { label: "3 minutes", ledgers: 36 },
  { label: "1 hour", ledgers: 720 },
  { label: "1 day", ledgers: 17_280 },
];

const field = "w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100";
const button =
  "rounded-lg bg-amber-400 px-4 py-2 font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50";

function createPerson(wallet: PasskeyWalletState): Person {
  const signer = new PasskeySigner(wallet.contractId, wallet.credentialId);
  return new Person(
    {
      address: wallet.contractId,
      sign: async (hashHex) =>
        buildWebAuthnSignatureScVal(await signer.signSorobanAuthHash(hashHex, wallet.rpId)),
    },
    window.localStorage,
  );
}

export default function WhisperPage() {
  const [wallet, setWallet] = useState(() => hydrateWalletState().passkeyWallet);
  const person = useMemo(() => (wallet ? createPerson(wallet) : null), [wallet]);
  const createWallet = useMutation({
    mutationFn: () => provisionPasskeyWallet(),
    onSuccess: (created) => {
      window.localStorage.setItem(STORAGE_KEYS.passkeyWallet, JSON.stringify(created));
      setWallet(created);
    },
  });

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-300">
      <div className="mx-auto flex max-w-2xl flex-col gap-8">
        <header className="flex flex-col gap-2">
          <h1 className="text-2xl font-bold text-slate-100">Whisper test page</h1>
          <p>
            Only people who know a secret can pass it on. This server can't read it. All money here
            is test money.
          </p>
        </header>
        {person ? (
          <Secrets person={person} />
        ) : (
          <section className="flex flex-col items-start gap-3">
            <button
              type="button"
              className={button}
              disabled={createWallet.isPending}
              onClick={() => createWallet.mutate()}
            >
              {createWallet.isPending ? "Creating your wallet" : "Create a test wallet"}
            </button>
            <Problem error={createWallet.error} />
          </section>
        )}
      </div>
    </main>
  );
}

function Secrets({ person }: { person: Person }) {
  const list = useQuery({
    queryKey: ["whisper", "list"],
    queryFn: () => person.list(),
    refetchInterval: 10_000,
  });
  const answers = useAnswers(person);

  return (
    <>
      <SealForm person={person} />
      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold text-slate-100">Secrets</h2>
        <p className="text-sm">
          Keep this page open to pass on the secrets you know. Passed on since you opened it:{" "}
          {answers}
        </p>
        <Problem error={list.error} />
        {list.data?.secrets.length === 0 && <p>Nobody has sealed a secret yet.</p>}
        {list.data?.secrets.map((secret) => (
          <SecretCard key={secret.id} person={person} secret={secret} />
        ))}
      </section>
    </>
  );
}

/** Answer buyers while this page is open. Only one tab does it at a time. */
function useAnswers(person: Person): number {
  const [count, setCount] = useState(0);
  useQuery({
    queryKey: ["whisper", "answer", person.wallet.address],
    refetchInterval: 5_000,
    refetchIntervalInBackground: true,
    queryFn: () =>
      navigator.locks.request("ink402-whisper-answer", { ifAvailable: true }, async (lock) => {
        const results = lock ? await person.answerWaiting() : [];
        for (const { error } of results) {
          if (error) console.warn(`[whisper] Didn't pass a secret on: ${error}`);
        }
        const told = results.filter((result) => result.txHash).length;
        if (told > 0) setCount((before) => before + told);
        return results;
      }),
  });
  return count;
}

function SealForm({ person }: { person: Person }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [price, setPrice] = useState("0.10");
  const seal = useMutation({
    mutationFn: () => {
      if (!/^\d{1,5}(\.\d{1,7})?$/.test(price)) throw new Error("Enter a price like 0.10");
      return person.seal(title.trim(), text.trim(), BigInt(usdcToAtomicUnits(price)));
    },
    onSuccess: () => {
      setTitle("");
      setText("");
      return queryClient.invalidateQueries({ queryKey: ["whisper"] });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    seal.mutate();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold text-slate-100">Seal a secret</h2>
      <label className="flex flex-col gap-1">
        Title, visible to everyone
        <input
          className={field}
          required
          maxLength={SECRET_LIMITS.titleChars}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        The secret
        <textarea
          className={field}
          required
          rows={3}
          maxLength={SECRET_LIMITS.secretChars}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        Price in USDC
        <input
          className={field}
          required
          inputMode="decimal"
          value={price}
          onChange={(event) => setPrice(event.target.value)}
        />
      </label>
      <div>
        <button type="submit" className={button} disabled={seal.isPending}>
          {seal.isPending ? "Sealing" : "Seal for $0.02"}
        </button>
      </div>
      <Problem error={seal.error} />
    </form>
  );
}

function SecretCard({ person, secret }: { person: Person; secret: ListedSecret }) {
  const queryClient = useQueryClient();
  const queryKey = ["whisper", "progress", secret.id, person.wallet.address];
  const [wait, setWait] = useState(720);
  const progress = useQuery({
    queryKey,
    queryFn: () => person.progress(secret.id, secret.contractId),
    refetchInterval: (query) => (query.state.data?.state === "known" ? false : 5_000),
  });
  const text = useQuery({
    queryKey: ["whisper", "text", secret.id, person.wallet.address],
    queryFn: () => person.read(secret.id),
    enabled: progress.data?.state === "known",
    staleTime: Number.POSITIVE_INFINITY,
  });
  const buy = useMutation({
    mutationFn: () => person.buy(secret, wait),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  const state = progress.data?.state;

  return (
    <article className="flex flex-col gap-3 rounded-xl border border-slate-800 p-4">
      <h3 className="font-semibold text-slate-100">{secret.title}</h3>
      {progress.data && <p className="text-sm">{describe(progress.data)}</p>}
      {text.data !== undefined && (
        <p className="whitespace-pre-wrap rounded-lg bg-slate-900 p-3 text-slate-100">
          {text.data}
        </p>
      )}
      {state === "new" && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={button}
            disabled={buy.isPending}
            onClick={() => buy.mutate()}
          >
            {buy.isPending ? "Paying" : `Ask for $${atomicUnitsToUsdc(BigInt(secret.price))}`}
          </button>
          <label className="flex items-center gap-2 text-sm">
            Money back after
            <select
              className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1"
              value={wait}
              onChange={(event) => setWait(Number(event.target.value))}
            >
              {WAITING_TIMES.map(({ label, ledgers }) => (
                <option key={ledgers} value={ledgers}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <Problem error={buy.error ?? progress.error ?? text.error} />
    </article>
  );
}

function describe(progress: Progress): string {
  switch (progress.state) {
    case "new":
      return "You don't know this one.";
    case "waiting":
      return "Your money is waiting in the contract. Someone who knows the secret has to pass it on. If nobody does in time, you get it back.";
    case "overdue":
      return "Nobody answered in time. Your money is on its way back.";
    case "elsewhere":
      return "You know this secret, but its key is on another device.";
    case "known":
      if (progress.number === 0) return "You wrote this.";
      return `You are the ${ordinal(progress.number)} person to know. You heard it from ${
        progress.heardFrom === 0 ? "the author" : `the ${ordinal(progress.heardFrom)}`
      }.`;
  }
}

function ordinal(value: number): string {
  const ending = { one: "st", two: "nd", few: "rd" } as Record<string, string>;
  const rule = new Intl.PluralRules("en", { type: "ordinal" }).select(value);
  return `${value}${ending[rule] ?? "th"}`;
}

function Problem({ error }: { error: Error | null }) {
  return error ? (
    <p role="alert" className="text-sm text-rose-400">
      {error.message}
    </p>
  ) : null;
}
