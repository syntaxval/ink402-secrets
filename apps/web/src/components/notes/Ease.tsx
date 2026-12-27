import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

const LEAVE_MS = 240;
const GROW_MS = 460;

/**
 * Swaps its content softly. When `view` changes, the old content fades out before the new content
 * fades in. Changes within the same view show at once.
 */
export function Ease({
  view,
  className,
  hasMovingHeight = false,
  children,
}: {
  view: string;
  className?: string;
  /** Also let the height grow or shrink softly, for content that others stand below. */
  hasMovingHeight?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(view);
  const old = useRef(children);
  const before = useRef<{ height: number; focused: string | null } | null>(null);
  const isLeaving = view !== shown;

  useEffect(() => {
    if (!isLeaving) old.current = children;
  });
  useEffect(() => {
    if (view === shown) return;
    const timer = setTimeout(() => {
      const element = box.current;
      const active = document.activeElement;
      before.current = element && {
        height: element.offsetHeight,
        focused: element.contains(active) ? (active?.textContent ?? null) : null,
      };
      setShown(view);
    }, LEAVE_MS);
    return () => clearTimeout(timer);
  }, [view, shown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: this runs when the content was swapped.
  useLayoutEffect(() => {
    const element = box.current;
    const last = before.current;
    before.current = null;
    if (!element || !last) return;
    if (last.focused) {
      // Someone who uses the keyboard keeps their place.
      const buttons = [...element.querySelectorAll("button")];
      buttons.find((one) => one.textContent === last.focused)?.focus({ preventScroll: true });
    }
    const isCalm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!hasMovingHeight || isCalm || last.height === element.offsetHeight) return;
    element.animate(
      [last.height, element.offsetHeight].map((height) => ({
        height: `${height}px`,
        overflow: "hidden",
      })),
      { duration: GROW_MS, easing: "cubic-bezier(0.45, 0, 0.2, 1)" },
    );
  }, [shown]);

  return (
    <div ref={box}>
      <div
        key={shown}
        className={className ? `ease ${className}` : "ease"}
        data-leaving={isLeaving || undefined}
      >
        {isLeaving ? old.current : children}
      </div>
    </div>
  );
}
