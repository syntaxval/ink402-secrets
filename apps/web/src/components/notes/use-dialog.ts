import { useEffect, useRef, useState } from "react";

const CLOSE_MS = 260;

/** Opens a dialog as soon as it's there, and lets it fade out before it goes. */
export function useDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  const [isClosing, setIsClosing] = useState(false);
  useEffect(() => ref.current?.showModal(), []);
  const close = (then: () => void) => {
    setIsClosing(true);
    setTimeout(then, CLOSE_MS);
  };
  return { ref, close, "data-closing": isClosing || undefined };
}
