import type { ListedSecret, Person, Progress } from "@ink402/whisper";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { lookOf } from "../../notes/designs.js";
import type { Director } from "../../notes/director.js";
import { loadHands } from "../../notes/sheet.js";
import { InkMark } from "./InkMark.js";
import { ReportNote } from "./ReportNote.js";
import { StageScreen, useClearedTable } from "./stage.js";
import { useFees, useGoOn, type WalletNeed } from "./use-fees.js";
import { add, feeParts, howManyKnow, markSeedOf, place, usd } from "./words.js";

/** How long a buyer's money waits for an answer, in ledgers of about 5 seconds. */
const WAITING_TIMES = [
  { label: "3 minutes", ledgers: 36 },
  { label: "1 hour", ledgers: 720 },
  { label: "1 day", ledgers: 17_280 },
];

const MOST_MARKS = 8;
const LOOK_AT_TELLER_MS = 1_500;

type Scene = "sealed" | "waiting" | "open";

interface Knower {
  wallet: string;
  number: number;
}

export function NoteScreen({
  secret,
  person,
  director,
  hasNo3d,
  home,
  ...need
}: WalletNeed & {
  secret: ListedSecret;
  person: Person | null;
  director: Director | null;
  hasNo3d: boolean;
  /** The list this person came from. */
  home: "#/" | "#/opened";
}) {
  const queryClient = useQueryClient();
  const address = person?.wallet.address;
  const [wait, setWait] = useState(720);
  const [wasReturned, setWasReturned] = useState(false);
  const [hasWaited, setHasWaited] = useState(false);
  const [isPlain, setIsPlain] = useState(false);
  const progressKey = ["whisper", "progress", secret.id, address];
  const progress = useQuery({
    queryKey: progressKey,
    queryFn: () => (person as Person).progress(secret.id, secret.contractId),
    enabled: person !== null,
    refetchInterval: ({ state }) => (state.data?.state === "known" ? false : 4_000),
  });
  const state = person ? progress.data?.state : "new";
  const text = useQuery({
    queryKey: ["whisper", "text", secret.id, address],
    queryFn: () => (person as Person).read(secret.id),
    enabled: state === "known",
    staleTime: Number.POSITIVE_INFINITY,
  });
  const fees = useFees(person, state === "new");
  const buy = useMutation({
    mutationFn: async () => {
      if (!person || !fees.data) throw new Error("The fee isn't known yet");
      await person.buy(secret, wait, fees.data);
    },
    onSuccess: async () => {
      setWasReturned(false);
      const waiting: Progress = { state: "waiting", until: 0 };
      // An older answer from Stellar must not arrive after this.
      await queryClient.cancelQueries({ queryKey: progressKey });
      queryClient.setQueryData(progressKey, waiting);
      void queryClient.invalidateQueries({ queryKey: ["whisper", "own"] });
      void queryClient.invalidateQueries({ queryKey: ["whisper", "balance"] });
      void queryClient.invalidateQueries({ queryKey: ["whisper", "fees"] });
    },
  });
  useGoOn(need, person !== null && state === "new", fees.data, "ask", buy.mutate);
  if (state === "overdue" && !wasReturned) setWasReturned(true);
  const isWaiting = state === "waiting" || state === "overdue";
  if (isWaiting && !hasWaited) setHasWaited(true);

  const scene: Scene =
    text.data !== undefined
      ? "open"
      : isWaiting || (state === "known" && hasWaited)
        ? "waiting"
        : "sealed";
  const heardFrom = progress.data?.state === "known" ? progress.data.heardFrom : null;
  const { knowers, more } = useKnowers(secret, scene === "waiting", heardFrom);
  useClearedTable(director);
  const play = usePlay({ director, scene, secret, text: text.data ?? "", heardFrom });
  const goHome = () => {
    window.location.hash = home;
  };

  const plainText = text.data !== undefined && (isPlain || hasNo3d) && (
    <section className="plain" aria-label="The secret">
      <p>{text.data}</p>
    </section>
  );
  const { stage: color } = lookOf(secret).design;
  const shared = { director, color, onBack: goHome };
  const error = buy.error ?? progress.error ?? fees.error ?? text.error;

  if (play.isPassing && heardFrom !== null) {
    const who = heardFrom === 0 ? "The author" : `The ${place(heardFrom)}`;
    return (
      <StageScreen
        {...shared}
        title={`${who} is passing it to you`}
        middleView="marks"
        middle={
          <Knowers knowers={knowers} more={0} teller={heardFrom} isLeaving={play.isArriving} />
        }
      />
    );
  }

  if (scene === "waiting") {
    return (
      <StageScreen
        {...shared}
        title={state === "overdue" ? "Nobody answered in time" : "Waiting for someone who knows"}
        error={error}
        middleView={play.hasMarks ? "marks" : ""}
        middle={play.hasMarks && <Knowers knowers={knowers} more={more} />}
      >
        {state === "overdue"
          ? `Your ${usd(secret.price)} is on its way back.`
          : `If nobody answers in time, you get your ${usd(secret.price)} back. You can leave this page.`}
      </StageScreen>
    );
  }

  if (text.data !== undefined && progress.data?.state === "known") {
    const { number } = progress.data;
    return (
      <StageScreen
        {...shared}
        title={secret.title}
        corner={number > 0 && <ReportNote secret={secret} reader={person} />}
        middleView={plainText ? "plain" : ""}
        middle={plainText || <p className="only-read-aloud">{play.isOpen && text.data}</p>}
        onNoteClick={isPlain || hasNo3d ? undefined : play.turn}
        actions={
          <>
            {!hasNo3d && !isPlain && (
              <button type="button" className="quiet" onClick={play.turn}>
                {play.isOpen ? "Fold it" : "Open it"}
              </button>
            )}
            <button type="button" className="main" onClick={goHome}>
              {home === "#/opened" ? "Back to opened" : "Back to sealed"}
            </button>
          </>
        }
      >
        {number === 0
          ? `You wrote this. ${secret.buyers === 0 ? "Nobody else knows yet." : `${howManyKnow(secret.buyers)}.`} `
          : `You are the ${place(number)} to know. You heard it from ${
              progress.data.heardFrom === 0 ? "the author" : `the ${place(progress.data.heardFrom)}`
            }. `}
        {!hasNo3d && (
          <button type="button" className="link" onClick={() => setIsPlain(!isPlain)}>
            {isPlain ? "Show the note" : "Show plain text"}
          </button>
        )}
      </StageScreen>
    );
  }

  if (state === "elsewhere") {
    return (
      <StageScreen {...shared} title={secret.title} error={error}>
        This wallet knows this secret, but it was opened with other words.
      </StageScreen>
    );
  }
  const total = fees.data ? usd(add(secret.price, fees.data.ask)) : "";
  if (buy.isPending) {
    return (
      <StageScreen {...shared} title={`Paying ${total}`} isBusy>
        Your money is kept safe until you have the note. This takes about ten seconds.
      </StageScreen>
    );
  }
  const pay = () => {
    if (person) buy.mutate();
    else if (fees.data) need.onNeedWallet(`pay ${total}`, fees.data.ask);
  };
  return (
    <StageScreen
      {...shared}
      title={secret.title}
      corner={<ReportNote secret={secret} reader={null} />}
      error={error}
      isReady={error !== null || (state === "new" && fees.data !== undefined)}
      note={
        fees.data &&
        `All included: ${usd(secret.price)} for the note, ${feeParts(fees.data.ask, fees.data.opening, "delivery")}`
      }
      actions={
        state === "new" &&
        fees.data && (
          <button type="button" className="main" onClick={pay}>
            Pay {total}
          </button>
        )
      }
    >
      {wasReturned && "Nobody answered last time, so you got your money back. "}
      {howManyKnow(secret.buyers)}.
      {state === "new" && (
        <>
          {" If nobody answers within "}
          <select
            aria-label="How long to wait for an answer"
            value={wait}
            onChange={(event) => setWait(Number(event.target.value))}
          >
            {WAITING_TIMES.map(({ label, ledgers }) => (
              <option key={ledgers} value={ledgers}>
                {label}
              </option>
            ))}
          </select>
          {` you get ${usd(secret.price)} back.`}
        </>
      )}
    </StageScreen>
  );
}

/** The first people who know a secret, always with the one who told this person. */
function useKnowers(secret: ListedSecret, isNeeded: boolean, teller: number | null) {
  const { data = [] } = useQuery({
    queryKey: ["whisper", "knowers", secret.id],
    queryFn: async (): Promise<Knower[]> => {
      const response = await fetch(`/api/whisper/secrets/${secret.id}/knowers`);
      if (!response.ok) return [];
      return ((await response.json()) as { knowers: Knower[] }).knowers;
    },
    enabled: isNeeded,
  });
  return useMemo(() => {
    const all = [{ wallet: secret.author, number: 0 }, ...data];
    const shown = all.slice(0, MOST_MARKS);
    const told = all.find(({ number }) => number === teller);
    if (told && !shown.includes(told)) shown[MOST_MARKS - 1] = told;
    return { knowers: shown, more: Math.max(0, secret.buyers + 1 - shown.length) };
  }, [data, secret.author, secret.buyers, teller]);
}

function Knowers({
  knowers,
  more,
  teller,
  isLeaving = false,
}: {
  knowers: Knower[];
  more: number;
  teller?: number;
  isLeaving?: boolean;
}) {
  const stateOf = (number: number) =>
    teller === undefined ? undefined : number === teller ? "teller" : "other";
  return (
    <div className="knowers" data-leaving={isLeaving || undefined}>
      <div>
        {knowers.map(({ wallet, number }, i) => (
          <figure
            key={wallet}
            data-state={stateOf(number)}
            style={{ animationDelay: `${0.1 + i * 0.09}s` }}
          >
            <InkMark seed={markSeedOf(wallet)} />
            <figcaption>{number === 0 ? "Author" : place(number)}</figcaption>
          </figure>
        ))}
      </div>
      {more > 0 && <p>and {more} more</p>}
    </div>
  );
}

/** Moves the note when something happened to it. */
function usePlay({
  director,
  scene,
  secret,
  text,
  heardFrom,
}: {
  director: Director | null;
  scene: Scene;
  secret: ListedSecret;
  text: string;
  heardFrom: number | null;
}) {
  const before = useRef<Scene | null>(null);
  const [hasMarks, setHasMarks] = useState(false);
  const [passing, setPassing] = useState<"no" | "chosen" | "arriving">("no");
  const [isOpen, setIsOpen] = useState(false);
  const { id, author, design, seed } = secret;

  useEffect(() => {
    let isOver = false;
    const content = {
      ...lookOf({ id, design, seed }),
      markSeed: markSeedOf(author),
      text: scene === "open" ? text : "",
    };
    const play = async () => {
      await loadHands();
      if (isOver) return;
      const last = before.current;
      before.current = scene;
      if (!director) {
        setHasMarks(scene === "waiting");
        return;
      }
      if (scene === "sealed") {
        if (last === "waiting") void director.comeBack(content);
        else director.put(content);
      } else if (scene === "waiting") {
        if (last === "sealed") await director.leave();
        else director.hide(content);
        if (!isOver) setHasMarks(true);
      } else if (last === "waiting" && heardFrom !== null) {
        setPassing("chosen");
        await sleep(LOOK_AT_TELLER_MS);
        if (isOver) return;
        const mark = document.querySelector('.knowers [data-state="teller"] canvas');
        const box = mark?.getBoundingClientRect();
        const x = box ? (box.left + box.width / 2) / window.innerWidth : 0.5;
        const y = box ? (box.top + box.height / 2) / window.innerHeight : 0.5;
        setPassing("arriving");
        await director.arrive(content, x, y);
        if (isOver) return;
        await director.turn(1);
        if (isOver) return;
        setPassing("no");
        setIsOpen(true);
      } else {
        director.put(content);
        await sleep(350);
        if (isOver) return;
        await director.turn(1);
        if (!isOver) setIsOpen(true);
      }
    };
    void play();
    return () => {
      isOver = true;
    };
  }, [director, scene, id, author, design, seed, text, heardFrom]);

  return {
    hasMarks,
    isPassing: passing !== "no",
    isArriving: passing === "arriving",
    isOpen,
    turn: () => {
      if (!director) return;
      setIsOpen(!director.isOpen);
      void director.turn(director.isOpen ? 0 : 1);
    },
  };
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
