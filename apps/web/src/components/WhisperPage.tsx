import { atomicUnitsToUsdc, SECRET_LIMITS, usdcToAtomicUnits } from "@ink402/shared";
import type { Fees, ListedSecret, Person, Progress } from "@ink402/whisper";
import {
  type UseQueryResult,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type FormEvent, useMemo, useState } from "react";
import { canReceivePushes, isPushOn, turnPushOff, turnPushOn } from "../lib/whisper-push.js";
import { ANSWER_LOCK } from "../lib/whisper-storage.js";
import {
  createPerson,
  removeWallet,
  savedWallet,
  type WhisperWallet,
} from "../lib/whisper-wallet.js";
import { WhisperStart } from "./WhisperStart.js";
import { button, field, Problem, quietButton } from "./whisper-ui.js";

/** How long a buyer's money waits for an answer, in ledgers of about 5 seconds. */
const WAITING_TIMES = [
  { label: "3 minutes", ledgers: 36 },
  { label: "1 hour", ledgers: 720 },
  { label: "1 day", ledgers: 17_280 },
];

export default function WhisperPage() {
  const queryClient = useQueryClient();
  const [wallet, setWallet] = useState(savedWallet);
  const person = useMemo(() => (wallet ? createPerson(wallet) : null), [wallet]);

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
        {wallet && person ? (
          <>
            <Secrets person={person} />
            <RemoveWallet
              wallet={wallet}
              onRemoved={() => {
                setWallet(null);
                queryClient.removeQueries({ queryKey: ["whisper"] });
              }}
            />
          </>
        ) : (
          <WhisperStart onWallet={setWallet} />
        )}
      </div>
    </main>
  );
}

function RemoveWallet({ wallet, onRemoved }: { wallet: WhisperWallet; onRemoved: () => void }) {
  const [isAsking, setIsAsking] = useState(false);
  const remove = useMutation({ mutationFn: () => removeWallet(wallet), onSuccess: onRemoved });
  if (!isAsking) {
    return (
      <button type="button" className="self-start underline" onClick={() => setIsAsking(true)}>
        Remove this wallet from this browser
      </button>
    );
  }
  return (
    <section className="flex flex-col items-start gap-3">
      <p>
        Do you have your 12 words? Without them, you lose this wallet, its money and its secrets.
      </p>
      <div className="flex gap-3">
        <button
          type="button"
          className={button}
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          I have them, remove it
        </button>
        <button type="button" className={quietButton} onClick={() => setIsAsking(false)}>
          Keep it
        </button>
      </div>
      <Problem error={remove.error} />
    </section>
  );
}

function Secrets({ person }: { person: Person }) {
  const list = useQuery({
    queryKey: ["whisper", "list"],
    queryFn: () => person.list(),
    refetchInterval: 10_000,
  });
  const fees = useQuery({
    queryKey: ["whisper", "fees", person.wallet.address],
    queryFn: () => person.fees(),
    refetchInterval: 60_000,
  });
  const secrets = list.data?.secrets ?? [];
  const progresses = useQueries({
    queries: secrets.map((secret) => ({
      queryKey: ["whisper", "progress", secret.id, person.wallet.address],
      queryFn: () => person.progress(secret.id, secret.contractId),
      refetchInterval: (query: { state: { data?: Progress } }) =>
        query.state.data?.state === "known" ? (false as const) : 5_000,
    })),
  });
  const cards = secrets.flatMap((secret, index) => {
    const progress = progresses[index];
    return progress && !progress.isPending ? [{ secret, progress }] : [];
  });
  const isMine = ({ progress }: (typeof cards)[number]) =>
    progress.data !== undefined && progress.data.state !== "new";
  const mine = cards.filter(isMine);
  const forSale = cards.filter((card) => !isMine(card));
  const isChecking = list.isPending || cards.length < secrets.length;
  const { isStuck, goOn } = useAnswers(person);

  return (
    <>
      <SealForm person={person} fees={fees.data} />
      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold text-slate-100">Your secrets</h2>
        <PassOnWhileClosed person={person} />
        {isStuck && (
          <div role="alert" className="flex flex-col items-start gap-2 text-sm text-rose-400">
            <p>
              The server took your last answer, but it isn't on Stellar. Until it is, this page
              doesn't pass on anything else. The server may be down, or it may be cheating.
            </p>
            <button type="button" className="underline" onClick={goOn}>
              Go on anyway
            </button>
          </div>
        )}
        {mine.length === 0 && !isChecking && <p>You haven't written or bought any yet.</p>}
        {mine.map((card) => (
          <SecretCard key={card.secret.id} person={person} fees={fees.data} {...card} />
        ))}
      </section>
      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold text-slate-100">For sale</h2>
        <Problem error={list.error ?? fees.error} />
        {isChecking && !list.error && <p>Looking for secrets</p>}
        {forSale.length === 0 && !isChecking && !list.error && (
          <p>Nobody else is selling a secret right now.</p>
        )}
        {forSale.map((card) => (
          <SecretCard key={card.secret.id} person={person} fees={fees.data} {...card} />
        ))}
      </section>
    </>
  );
}

/** Let a push wake this browser when someone pays. */
function PassOnWhileClosed({ person }: { person: Person }) {
  const queryClient = useQueryClient();
  const { address } = person.wallet;
  const queryKey = ["whisper", "push", address];
  const isOn = useQuery({ queryKey, queryFn: () => isPushOn(address), retry: 1 });
  const change = useMutation({
    mutationFn: () => (isOn.data ? turnPushOff() : turnPushOn(person.wallet)),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  if (!canReceivePushes()) {
    return (
      <p className="text-sm">
        Keep this page open to pass on your secrets. This browser can't do it while the page is
        closed.
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      <p>
        {isOn.data
          ? "You can close this page. When someone pays, this browser passes the secret on and tells you."
          : "When someone pays, this page passes the secret on. It has to be open for that, unless you allow notifications."}
      </p>
      <button
        type="button"
        className={isOn.data ? "underline" : quietButton}
        disabled={isOn.isPending || change.isPending}
        onClick={() => change.mutate()}
      >
        {isOn.data ? "Stop doing this while the page is closed" : "Pass on secrets while closed"}
      </button>
      <Problem error={change.error ?? isOn.error} />
    </div>
  );
}

/** Answer buyers while this page is open. Only one tab does it at a time. */
function useAnswers(person: Person) {
  const queryClient = useQueryClient();
  const queryKey = ["whisper", "answer", person.wallet.address];
  const { data } = useQuery({
    queryKey,
    refetchInterval: 5_000,
    refetchIntervalInBackground: true,
    queryFn: async () =>
      await navigator.locks.request(ANSWER_LOCK, { ifAvailable: true }, async (lock) => {
        if (!lock) return { isStuck: false };
        const results = await person.answerWaiting();
        for (const { error } of results) {
          if (error) console.warn(`[whisper] Didn't pass a secret on: ${error}`);
        }
        return { isStuck: (await person.undelivered()) !== null };
      }),
  });
  const goOn = async () => {
    await person.forgetUndelivered();
    await queryClient.invalidateQueries({ queryKey });
  };
  return { isStuck: data?.isStuck ?? false, goOn };
}

function SealForm({ person, fees }: { person: Person; fees: Fees | undefined }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [price, setPrice] = useState("0.10");
  const seal = useMutation({
    mutationFn: () => {
      if (!/^\d{1,5}(\.\d{1,7})?$/.test(price)) throw new Error("Enter a price like 0.10");
      if (!fees) throw new Error("The fee isn't known yet");
      return person.seal(title.trim(), text.trim(), BigInt(usdcToAtomicUnits(price)), fees);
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
        <button type="submit" className={button} disabled={seal.isPending || !fees}>
          {seal.isPending ? "Sealing" : fees ? `Seal for ${usd(fees.seal)}` : "Seal"}
        </button>
      </div>
      {fees && fees.opening !== "0" && (
        <p className="text-sm">
          Your first payment includes {usd(fees.opening)} for opening your wallet, once.
        </p>
      )}
      <Problem error={seal.error} />
    </form>
  );
}

function SecretCard({
  person,
  secret,
  progress,
  fees,
}: {
  person: Person;
  secret: ListedSecret;
  progress: UseQueryResult<Progress>;
  fees: Fees | undefined;
}) {
  const queryClient = useQueryClient();
  const [wait, setWait] = useState(720);
  const text = useQuery({
    queryKey: ["whisper", "text", secret.id, person.wallet.address],
    queryFn: () => person.read(secret.id),
    enabled: progress.data?.state === "known",
    staleTime: Number.POSITIVE_INFINITY,
  });
  const buy = useMutation({
    mutationFn: async () => {
      if (fees) await person.buy(secret, wait, fees);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["whisper"] }),
  });
  const state = progress.data?.state;

  return (
    <article className="flex flex-col gap-3 rounded-xl border border-slate-800 p-4">
      <h3 className="font-semibold text-slate-100">{secret.title}</h3>
      {progress.data && progress.data.state !== "new" && (
        <p className="text-sm">{describe(progress.data)}</p>
      )}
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
            disabled={buy.isPending || !fees}
            onClick={() => buy.mutate()}
          >
            {buy.isPending ? "Paying" : `Ask for ${usd(secret.price)}`}
          </button>
          {fees && <span className="text-sm">+ {usd(fees.ask)} network fee, not returned</span>}
          <label className="flex items-center gap-2 text-sm">
            Price back after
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

function describe(progress: Exclude<Progress, { state: "new" }>): string {
  switch (progress.state) {
    case "waiting":
      return "Your money is waiting in the contract. Someone who knows the secret has to pass it on. If nobody does in time, you get the price back.";
    case "overdue":
      return "Nobody answered in time. Your money is on its way back.";
    case "elsewhere":
      return "This wallet knows this secret, but it was opened with other words.";
    case "known":
      if (progress.number === 0) return "You wrote this.";
      return `You are the ${ordinal(progress.number)} person to know. You heard it from ${
        progress.heardFrom === 0 ? "the author" : `the ${ordinal(progress.heardFrom)}`
      }.`;
  }
}

/** From units of 0.0000001 USDC. */
function usd(units: string): string {
  return `$${atomicUnitsToUsdc(units)}`;
}

function ordinal(value: number): string {
  const ending = { one: "st", two: "nd", few: "rd" } as Record<string, string>;
  const rule = new Intl.PluralRules("en", { type: "ordinal" }).select(value);
  return `${value}${ending[rule] ?? "th"}`;
}
