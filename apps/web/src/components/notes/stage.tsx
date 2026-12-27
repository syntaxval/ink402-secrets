import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isLight } from "../../notes/designs.js";
import { Director, NARROW } from "../../notes/director.js";
import { clamp } from "../../notes/drawing.js";
import { Ease } from "./Ease.js";
import { LiveInk } from "./LiveInk.js";

/**
 * The full screen that shows one note in 3D. It's made once and then kept, because starting the
 * graphics takes a moment. `director` stays null if the browser has no 3D graphics.
 */
export function useStage(isShown: boolean) {
  const host = useRef<HTMLDivElement>(null);
  const [director, setDirector] = useState<Director | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const [isNeeded, setIsNeeded] = useState(isShown);
  if (isShown && !isNeeded) setIsNeeded(true);

  useEffect(() => {
    if (!isNeeded || !host.current) return;
    const canvas = document.createElement("canvas");
    host.current.append(canvas);
    let made: Director;
    try {
      made = new Director(canvas);
    } catch (err) {
      console.error("[notes] No 3D graphics:", err);
      canvas.remove();
      setHasFailed(true);
      return;
    }
    setDirector(made);
    return () => {
      setDirector(null);
      made.dispose();
      canvas.remove();
    };
  }, [isNeeded]);

  const layer = (
    <div ref={host} className="stage" data-hidden={!isShown || undefined} aria-hidden="true" />
  );
  return { director, hasFailed, layer };
}

/** Take the note off the table when a screen closes. */
export function useClearedTable(director: Director | null) {
  useEffect(() => () => director?.empty(), [director]);
}

/** Keep the note clear of the text below it. */
function useMargins(director: Director | null, bar: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = bar.current;
    if (!director || !element) return;
    const fit = () => {
      const { innerWidth: width, innerHeight: height } = window;
      const isNarrow = width < NARROW;
      director.resize(width, height, {
        top: isNarrow ? 0.11 : 0.1,
        bottom: clamp((element.offsetHeight + 18) / height, 0.12, 0.5),
        side: isNarrow ? 0.07 : 0.1,
      });
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    window.addEventListener("resize", fit);
    fit();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [director, bar]);
}

interface StageScreenProps {
  director: Director | null;
  /** The colour of the table. The text over a dark one is white. */
  color: string;
  title: string;
  /** The line under the title. */
  children?: ReactNode;
  /** Buttons, the most important one last. */
  actions?: ReactNode;
  /** A short line under the buttons, such as a fee. */
  note?: string | undefined;
  error?: Error | null;
  /** Something is on its way. The note drifts and the ink moves. */
  isBusy?: boolean;
  /** False while it isn't known yet what to show below the note. */
  isReady?: boolean;
  /** Shown over the middle of the table. */
  middle?: ReactNode;
  /** Another name fades the middle out and in. */
  middleView?: string;
  /** Something small in the corner opposite the way back. */
  corner?: ReactNode;
  onBack: () => void;
  onNoteClick?: (() => void) | undefined;
}

export function StageScreen(props: StageScreenProps) {
  const { director, color, title, children, actions, note, error, middle, onBack, onNoteClick } =
    props;
  const { isBusy = false, isReady = true, middleView = "" } = props;
  const bar = useRef<HTMLDivElement>(null);
  useMargins(director, bar);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--table", color);
  }, [color]);
  useEffect(() => {
    if (!isBusy) return;
    director?.float(true);
    return () => director?.float(false);
  }, [director, isBusy]);
  return (
    <main
      className={isLight(color) ? "stage-screen" : "stage-screen on-dark"}
      onPointerMove={(event) => {
        if (event.pointerType !== "mouse") return;
        const x = (event.clientX / window.innerWidth) * 2 - 1;
        director?.lean(x, (event.clientY / window.innerHeight) * 2 - 1);
      }}
    >
      {onNoteClick && (
        // The buttons below do the same, so this one is only for pointers.
        <button
          type="button"
          className="note-area"
          tabIndex={-1}
          aria-hidden="true"
          onClick={onNoteClick}
        />
      )}
      <button type="button" className="back" aria-label="Back" onClick={onBack}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M11.5 3.5 6 9l5.5 5.5" />
        </svg>
      </button>
      {props.corner}
      <Ease view={middleView} className="middle">
        {middle}
      </Ease>
      <p className="only-read-aloud" aria-live="polite">
        {title}
      </p>
      <div className="bar" ref={bar}>
        <Ease view={isReady ? title : ""} className="bar-row">
          {isReady && (
            <>
              <div>
                {isBusy && <LiveInk />}
                <h1>{title}</h1>
                {children && <p>{children}</p>}
                {error && <p role="alert">{error.message}</p>}
              </div>
              {actions && (
                <div className="actions">
                  <div>{actions}</div>
                  {note && <small>{note}</small>}
                </div>
              )}
            </>
          )}
        </Ease>
      </div>
    </main>
  );
}
