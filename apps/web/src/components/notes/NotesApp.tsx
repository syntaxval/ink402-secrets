import type { ListedSecret } from "@ink402/whisper";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAnswers } from "../../lib/use-answers.js";
import { fetchBalance } from "../../lib/wallet-api.js";
import { createPerson, forgetOldWallets, savedWallet } from "../../lib/whisper-wallet.js";
import { forgetPhotos } from "../../notes/photos.js";
import { AboutScreen } from "./about/AboutScreen.js";
import { FeedbackScreen } from "./FeedbackScreen.js";
import { FoldScreen } from "./FoldScreen.js";
import { InkMark } from "./InkMark.js";
import { NoteGrid } from "./NoteGrid.js";
import { NoteScreen } from "./NoteScreen.js";
import { OpenedScreen } from "./OpenedScreen.js";
import "./notes.css";
import { useStage } from "./stage.js";
import { useFees } from "./use-fees.js";
import { usePassOn } from "./use-pass-on.js";
import { WalletDialog } from "./WalletDialog.js";
import { EMPTY_DRAFT, WriteScreen } from "./WriteScreen.js";
import { add, markSeedOf, usd } from "./words.js";
import { YouScreen } from "./YouScreen.js";

interface Agreed {
  /** Where they agreed to it. It doesn't go on if they left. */
  route: string;
  fee: string;
}
interface Need {
  /** What they were about to do, such as "pay $0.29". */
  purpose: string | null;
  agreed: Agreed | null;
}

function subscribeToHash(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

/** The part of the address after `#/`, such as `note/<id>`. */
function useRoute() {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash);
  const [name = "", id = ""] = hash.replace(/^#\/?/, "").split("/");
  return { name, id };
}

forgetOldWallets();

export default function NotesApp() {
  const queryClient = useQueryClient();
  const route = useRoute();
  const [wallet, setWallet] = useState(savedWallet);
  // Why someone needs a wallet. What they agreed to pay goes on by itself once they have one.
  const [need, setNeed] = useState<Need | null>(null);
  const [agreed, setAgreed] = useState<Agreed | null>(null);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [hasSold, setHasSold] = useState(false);
  const [home, setHome] = useState<"#/" | "#/opened">("#/");
  if (hasSold && route.name !== "fold") setHasSold(false);
  const from = route.name === "" ? "#/" : route.name === "opened" ? "#/opened" : home;
  if (from !== home) setHome(from);
  const person = useMemo(() => (wallet ? createPerson(wallet) : null), [wallet]);
  const { isStuck, goOn } = useAnswers(person);

  const list = useQuery({
    queryKey: ["whisper", "list"],
    queryFn: async (): Promise<ListedSecret[]> => {
      const response = await fetch("/api/whisper/secrets");
      if (!response.ok) throw new Error(`The server didn't answer (${response.status})`);
      return ((await response.json()) as { secrets: ListedSecret[] }).secrets;
    },
    refetchInterval: 30_000,
  });
  const own = useQuery({
    queryKey: ["whisper", "own", person?.wallet.address],
    queryFn: () => person?.own() ?? [],
    enabled: person !== null,
    refetchInterval: 30_000,
  });
  const balance = useQuery({
    queryKey: ["whisper", "balance", person?.wallet.address],
    queryFn: () => fetchBalance(person?.wallet.address ?? ""),
    enabled: person !== null,
    refetchInterval: 60_000,
  });
  // Ask early, so the fee is there when someone wants to buy or sell.
  const fees = useFees(person);
  const isMissingBuyers = usePassOn(person).state === "off";
  // Someone who brought their wallet back has no keys yet. Looking at a secret works its key out.
  useQueries({
    queries: (own.data ?? [])
      .filter(({ status }) => status !== "waiting")
      .map(({ id, contractId }) => ({
        queryKey: ["whisper", "key", id, person?.wallet.address],
        queryFn: async () => (await person?.progress(id, contractId)) ?? null,
        staleTime: Number.POSITIVE_INFINITY,
      })),
  });

  const known = new Set(own.data?.map(({ id }) => id));
  const everything: ListedSecret[] = [...(own.data ?? []), ...(list.data ?? [])];
  const opened = route.name === "note" ? everything.find(({ id }) => id === route.id) : undefined;
  const isFolding = route.name === "fold" && (draft.text !== "" || hasSold);
  const isLooking =
    route.name === "note" && !opened && (list.isPending || (person !== null && own.isPending));
  const isOnStage = opened !== undefined || isFolding;
  const stage = useStage(isOnStage);
  useScrollMemory(
    route.name === "" ? "wall" : route.name === "about" ? "about" : `${route.name}/${route.id}`,
  );
  useEscape(isOnStage);

  const dialog = need && (
    <WalletDialog
      purpose={need.purpose}
      onWallet={setWallet}
      onGoOn={() => {
        setAgreed(need.agreed);
        setNeed(null);
      }}
      onClose={() => setNeed(null)}
    />
  );
  const shared = {
    person,
    director: stage.director,
    onNeedWallet: (purpose: string, fee: string) =>
      setNeed({ purpose, agreed: { route: window.location.hash, fee } }),
    agreedFee: agreed?.route === window.location.hash ? agreed.fee : null,
    onWentOn: () => setAgreed(null),
  };

  let screen = null;
  if (opened) {
    screen = (
      <NoteScreen
        key={opened.id}
        secret={opened}
        hasNo3d={stage.hasFailed}
        home={home}
        {...shared}
      />
    );
  } else if (isFolding) {
    screen = (
      <FoldScreen
        draft={draft}
        onSold={() => {
          setHasSold(true);
          setDraft(EMPTY_DRAFT);
        }}
        {...shared}
      />
    );
  }

  return (
    <div className="notes" data-page={route.name || "sealed"}>
      {stage.layer}
      {screen}
      {!screen && !isLooking && (
        <>
          <nav>
            <a href="#/" aria-current={route.name === "" ? "page" : undefined}>
              Sealed
            </a>
            <a href="#/opened" aria-current={route.name === "opened" ? "page" : undefined}>
              Opened
            </a>
            <a
              href="#/you"
              className="account"
              aria-label={isMissingBuyers ? "You. Notifications are off." : "You"}
              aria-current={route.name === "you" ? "page" : undefined}
            >
              {wallet ? (
                <>
                  {balance.data && <span className="ease">${balance.data}</span>}
                  <span className="mark" data-is-missing={isMissingBuyers || undefined}>
                    <InkMark seed={markSeedOf(wallet.address)} />
                  </span>
                </>
              ) : (
                "You"
              )}
            </a>
            <a href="#/write" className="pill">
              Share a secret
            </a>
          </nav>
          {isStuck && (
            <div role="alert" className="stuck">
              <p>
                The server took your last answer, but it never arrived. Until it does, this page
                doesn’t pass on anything else. The server may be down, or it may be cheating.
              </p>
              <button type="button" className="link" onClick={goOn}>
                Go on anyway
              </button>
            </div>
          )}
          {route.name === "write" || route.name === "fold" ? (
            <WriteScreen
              draft={draft}
              onChange={setDraft}
              onDone={() => {
                window.location.hash = "#/fold";
              }}
            />
          ) : route.name === "opened" ? (
            <OpenedScreen
              person={person}
              secrets={own.data}
              error={own.error}
              onNeedWallet={() => setNeed({ purpose: null, agreed: null })}
            />
          ) : route.name === "about" ? (
            <AboutScreen part={route.id} />
          ) : route.name === "feedback" ? (
            <FeedbackScreen />
          ) : route.name === "you" ? (
            <YouScreen
              wallet={wallet}
              person={person}
              balance={balance.data}
              onNeedWallet={() => setNeed({ purpose: null, agreed: null })}
              onRemoved={() => {
                setWallet(null);
                forgetPhotos();
                queryClient.removeQueries({ queryKey: ["whisper"] });
              }}
            />
          ) : (
            <Wall
              secrets={
                // Wait for the own ones, or notes this person knows would show up for a moment.
                person && own.isPending ? undefined : list.data?.filter(({ id }) => !known.has(id))
              }
              error={list.error}
              fee={fees.data?.ask ?? (fees.error ? "0" : undefined)}
            />
          )}
          <footer>
            <p>
              Made by{" "}
              <a href="https://github.com/syntaxval" target="_blank" rel="noreferrer">
                syntaxval
              </a>
            </p>
            <a href="#/about" aria-current={route.name === "about" ? "page" : undefined}>
              What is this?
            </a>
            <a href="#/feedback" aria-current={route.name === "feedback" ? "page" : undefined}>
              Feedback
            </a>
          </footer>
        </>
      )}
      {dialog}
    </div>
  );
}

function Wall({
  secrets,
  error,
  fee,
}: {
  secrets: ListedSecret[] | undefined;
  error: Error | null;
  /** Part of every price here. Undefined until it's known. */
  fee: string | undefined;
}) {
  return (
    <main>
      <header className="head">
        <h1>Secrets, passed on by the people who know them.</h1>
        <p>
          Pay a little and someone who knows hands you the note. Nobody else can open it, not even
          the person who made this site. For now, all money here is test money.{" "}
          <a className="link" href="#/about">
            What is this?
          </a>
        </p>
        {error && <p role="alert">{error.message}</p>}
        {secrets?.length === 0 && <p>There is nothing new to read right now. Share one.</p>}
      </header>
      {secrets && fee !== undefined && (
        <NoteGrid
          secrets={secrets}
          describe={({ price, buyers }) =>
            `${usd(add(price, fee))}   ${buyers === 0 ? "1 already knows" : `${buyers + 1} already know`}`
          }
        />
      )}
    </main>
  );
}

/** Come back to the same place on the wall, and start other screens at the top. */
function useScrollMemory(screen: string) {
  const wall = useRef(0);
  const isWall = screen === "wall";
  useEffect(() => {
    if (!isWall) return;
    const remember = () => {
      wall.current = window.scrollY;
    };
    window.addEventListener("scroll", remember, { passive: true });
    return () => window.removeEventListener("scroll", remember);
  }, [isWall]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new screen is what moves the page.
  useLayoutEffect(() => {
    window.scrollTo(0, isWall ? wall.current : 0);
  }, [screen, isWall]);
}

function useEscape(isOnStage: boolean) {
  useEffect(() => {
    if (!isOnStage) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        document.querySelector<HTMLButtonElement>(".notes .back")?.click();
      }
    };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [isOnStage]);
}
