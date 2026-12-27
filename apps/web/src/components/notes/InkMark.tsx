import { useEffect, useRef } from "react";
import { INK_FIT, inkMark, tint } from "../../notes/art.js";

const SIZE = 220;

/** Someone's ink mark, in the text colour around it. */
export function InkMark({ seed }: { seed: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const g = element?.getContext("2d");
    if (!element || !g) return;
    g.clearRect(0, 0, SIZE, SIZE);
    g.drawImage(tint(inkMark(seed, SIZE, INK_FIT), getComputedStyle(element).color), 0, 0);
  }, [seed]);
  return <canvas ref={canvas} width={SIZE} height={SIZE} />;
}
