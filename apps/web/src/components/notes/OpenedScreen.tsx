import type { OwnSecret, Person } from "@ink402/whisper";
import { useQuery } from "@tanstack/react-query";
import { lookOf } from "../../notes/designs.js";
import { photographCutOut } from "../../notes/photos.js";
import { usePhoto } from "./NoteGrid.js";
import { markSeedOf, place } from "./words.js";

/** The secrets this person knows. They lie open on one table, so they can't be mistaken for others. */
export function OpenedScreen({
  person,
  secrets,
  error,
  onNeedWallet,
}: {
  person: Person | null;
  secrets: OwnSecret[] | undefined;
  error: Error | null;
  onNeedWallet: () => void;
}) {
  const written = secrets?.filter(({ status }) => status === "wrote") ?? [];
  const heard = secrets?.filter(({ status }) => status !== "wrote") ?? [];
  return (
    <main>
      <header className="head">
        <h1>Secrets you know.</h1>
        <p>
          You wrote them, or someone passed them on to you. When your browser passes on one that you
          bought, you keep 10% of its price.
        </p>
        {error && <p role="alert">{error.message}</p>}
        {(!person || secrets?.length === 0) && (
          <p>None yet. Open a sealed one, or share your own.</p>
        )}
        {!person && (
          <button type="button" className="pill" onClick={onNeedWallet}>
            Create account
          </button>
        )}
      </header>
      {person && heard.length > 0 && (
        <Pile title="Passed on to you" secrets={heard} person={person} />
      )}
      {person && written.length > 0 && (
        <Pile title="Written by you" secrets={written} person={person} />
      )}
    </main>
  );
}

function Pile({ title, secrets, person }: { title: string; secrets: OwnSecret[]; person: Person }) {
  return (
    <section className="pile">
      <h2>{title}</h2>
      <div>
        {secrets.map((secret) => (
          <OpenedNote key={secret.id} secret={secret} person={person} />
        ))}
      </div>
    </section>
  );
}

function OpenedNote({ secret, person }: { secret: OwnSecret; person: Person }) {
  const { id, contractId, author, status, title } = secret;
  const { address } = person.wallet;
  const isWaiting = status === "waiting";
  // The app asks for this too. It works out the key if this browser doesn't have it yet.
  const progress = useQuery({
    queryKey: ["whisper", "key", id, address],
    queryFn: () => person.progress(id, contractId),
    enabled: !isWaiting,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const text = useQuery({
    queryKey: ["whisper", "text", id, address],
    queryFn: () => person.read(id),
    enabled: progress.data?.state === "known",
    staleTime: Number.POSITIVE_INFINITY,
  });
  const look = lookOf(secret);
  // It stays folded if it can't be read here.
  const isUnreadable =
    isWaiting || progress.isError || text.isError || (progress.data?.state ?? "known") !== "known";
  const shownText = isUnreadable ? "" : text.data;
  const { ref, photo } = usePhoto<HTMLAnchorElement>(
    shownText === undefined ? null : `${id} ${shownText}`,
    () => photographCutOut({ ...look, markSeed: markSeedOf(author), text: shownText ?? "" }),
  );
  return (
    <a
      ref={ref}
      href={`#/note/${id}`}
      data-wide={look.design.fold === "book" || undefined}
      data-waiting={isWaiting || undefined}
    >
      <span>{photo && <img src={photo} alt="" />}</span>
      <b>{title}</b>
      <i>{describe(secret)}</i>
    </a>
  );
}

function describe({ status, buyers, number }: OwnSecret) {
  if (status === "waiting") return "Waiting for someone who knows";
  if (status === "wrote") {
    return buyers === 0 ? "Nobody else knows yet" : `${buyers} bought it`;
  }
  return number === null ? "You know this" : `You were the ${place(number)} to know`;
}
