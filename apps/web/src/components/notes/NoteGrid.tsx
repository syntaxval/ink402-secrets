import type { ListedSecret } from "@ink402/whisper";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { isLight, lookOf } from "../../notes/designs.js";
import { type NotePhotos, photograph } from "../../notes/photos.js";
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
  const tile = useRef<HTMLAnchorElement>(null);
  const [photos, setPhotos] = useState<NotePhotos | null>(null);
  const { id, author, design: designId, seed: savedSeed } = secret;
  const { design } = lookOf(secret);

  useEffect(() => {
    if (!tile.current) return;
    let isGone = false;
    const look = lookOf({ id, design: designId, seed: savedSeed });
    // Each picture takes a moment, so only make the ones someone is about to see.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        photograph({ ...look, markSeed: markSeedOf(author) }).then(
          (taken) => !isGone && setPhotos(taken),
          (err) => console.warn("[notes] Couldn't draw a note:", err),
        );
      },
      { rootMargin: "50% 0px" },
    );
    observer.observe(tile.current);
    return () => {
      isGone = true;
      observer.disconnect();
    };
  }, [id, author, designId, savedSeed]);

  return (
    <a
      ref={tile}
      href={`#/note/${id}`}
      className={isLight(design.stage) ? "tile" : "tile on-dark"}
      style={{ background: design.stage }}
    >
      {photos && (
        <>
          <img src={photos.resting} alt="" />
          <img src={photos.lifted} alt="" className="lifted" />
        </>
      )}
      <span>
        <b>{secret.title}</b>
        <i>{children}</i>
      </span>
    </a>
  );
}
