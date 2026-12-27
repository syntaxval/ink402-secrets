import { useEffect, useRef } from "react";
import { INK_EDGE, INK_FIT, inkAmounts } from "../../notes/art.js";
import { lerp, smooth } from "../../notes/drawing.js";

const SIZE = 300;
const FLOW_MS = 1_500;
const REST_MS = 900;

/**
 * Ink that splashes on and flows from one mark into the next, while something is on its way. With a
 * `seed` it flows into that mark and stays there.
 */
export function LiveInk({ seed }: { seed?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef(seed);
  last.current = seed;
  useEffect(() => {
    const element = canvas.current;
    const g = element?.getContext("2d");
    if (!element || !g) return;
    const isCalm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const image = g.createImageData(SIZE, SIZE);
    const [red = 0, green = 0, blue = 0] = (
      getComputedStyle(element).color.match(/[\d.]+/g) ?? []
    ).map(Number);
    let from: Float32Array = new Float32Array(SIZE * SIZE);
    let shownSeed = last.current ?? randomSeed();
    let to = inkAmounts(shownSeed, SIZE, INK_FIT);
    let start: number | undefined;
    let frame = 0;

    const draw = (flowed: number, time: number) => {
      // The edge breathes a little, so the ink never looks dry.
      const edge = INK_EDGE + 0.012 * Math.sin(time / 420);
      const { data } = image;
      for (let i = 0; i < to.length; i++) {
        const amount = lerp(from[i] as number, to[i] as number, flowed);
        const cover = amount <= edge ? 0 : smooth(edge, edge + 0.04, amount);
        const j = i * 4;
        data[j] = red;
        data[j + 1] = green;
        data[j + 2] = blue;
        data[j + 3] = 255 * cover * (1 - 0.1 * smooth(0.52, 0.74, amount));
      }
      g.putImageData(image, 0, 0);
    };
    if (isCalm) {
      draw(1, 0);
      return;
    }
    const step = (now: number) => {
      frame = requestAnimationFrame(step);
      start ??= now;
      const gone = now - start;
      const isWanted = last.current === undefined || last.current === shownSeed;
      if (gone > FLOW_MS + (isWanted ? REST_MS : 0) && last.current !== shownSeed) {
        from = to;
        shownSeed = last.current ?? randomSeed();
        to = inkAmounts(shownSeed, SIZE, INK_FIT);
        start = undefined;
        return;
      }
      draw(1 - (1 - Math.min(1, gone / FLOW_MS)) ** 3, now);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <canvas ref={canvas} className="live-ink" width={SIZE} height={SIZE} />;
}

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);
