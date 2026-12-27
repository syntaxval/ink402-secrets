import type { ListedSecret } from "@ink402/whisper";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { isLight, lookOf } from "../../notes/designs.js";
import { photographSealed } from "../../notes/photos.js";
import { markSeedOf } from "./words.js";

/** Folded notes next to each other. `describe` is the line under each title. */
export function NoteGrid<T extends ListedSecret>({
  secrets,
  describe,
}: {
  secrets: T[];
  describe: (secret: T) => ReactNode;
}) {
  return (
    <div className="grid">
      {secrets.map((secret) => (
        <Tile key={secret.id} secret={secret}>
          {describe(secret)}
        </Tile>
      ))}
    </div>
  );
}

function Tile({ secret, children }: { secret: ListedSecret; children: ReactNode }) {
  const { id, author } = secret;
  const look = lookOf(secret);
  const { ref, photo } = usePhoto<HTMLAnchorElement>(id, () =>
    photographSealed({ ...look, markSeed: markSeedOf(author) }),
  );
  return (
    <a
      ref={ref}
      href={`#/note/${id}`}
      className={isLight(look.design.stage) ? "tile" : "tile on-dark"}
      style={{ background: look.design.stage }}
    >
      {photo && <img src={photo} alt="" />}
      <span>
        <b>{secret.title}</b>
        <i>{children}</i>
      </span>
    </a>
  );
}

/**
 * A picture of a note. Each one takes a moment, so it's only taken when someone is about to see it.
 * A new `key` takes a new one, and null waits.
 */
export function usePhoto<T extends HTMLElement>(key: string | null, take: () => Promise<string>) {
  const ref = useRef<T>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    if (!ref.current || key === null) return;
    let isGone = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
        observer.disconnect();
        latest.current().then(
          (taken) => !isGone && setPhoto(taken),
          (err) => console.warn("[notes] Couldn't draw a note:", err),
        );
      },
      { rootMargin: "50% 0px" },
    );
    observer.observe(ref.current);
    return () => {
      isGone = true;
      observer.disconnect();
    };
  }, [key]);
  return { ref, photo };
}
