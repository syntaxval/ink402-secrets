export type Rng = () => number;
export type Ctx = CanvasRenderingContext2D;
export type Point = readonly [x: number, y: number];
export type Noise = (x: number, y: number) => number;

/** Random numbers from 0 to 1 that are the same everywhere for the same seed. */
export function rng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed from any text, such as a wallet's address. */
export function seedFrom(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0) % 2 ** 31;
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (x: number, low = 0, high = 1) => Math.min(high, Math.max(low, x));
export function smooth(from: number, to: number, x: number) {
  const t = clamp((x - from) / (to - from));
  return t * t * (3 - 2 * t);
}

export function pick<T>(list: readonly T[], index: number): T {
  return list[((index % list.length) + list.length) % list.length] as T;
}

export function newCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width);
  canvas.height = Math.round(height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser can't draw");
  return [canvas, context];
}

/** Calculate a picture pixel by pixel. `color` returns red, green, blue and alpha from 0 to 255. */
export function pixels(
  width: number,
  height: number,
  color: (x: number, y: number) => readonly [number, number, number, number] | null,
): HTMLCanvasElement {
  const [canvas, g] = newCanvas(width, height);
  const image = g.createImageData(canvas.width, canvas.height);
  for (let y = 0, i = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++, i += 4) {
      const rgba = color(x, y);
      if (rgba) image.data.set(rgba, i);
    }
  }
  g.putImageData(image, 0, 0);
  return canvas;
}

export function line(g: Ctx, x1: number, y1: number, x2: number, y2: number) {
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
}

export function trace(g: Ctx, points: readonly Point[]) {
  g.beginPath();
  for (const [x, y] of points) g.lineTo(x, y);
}

/** Smooth noise, about -1 to 1. */
export function noise2(seed: number): Noise {
  const random = rng(seed);
  const order = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) {
    const j = (random() * (i + 1)) | 0;
    const swap = order[i] as number;
    order[i] = order[j] as number;
    order[j] = swap;
  }
  const table = Uint8Array.from({ length: 512 }, (_, i) => order[i & 255] as number);
  const angles = Array.from({ length: 256 }, () => random() * 2 * Math.PI);
  const gx = Float32Array.from(angles, Math.cos);
  const gy = Float32Array.from(angles, Math.sin);
  const corner = (a: number, b: number, dx: number, dy: number) => {
    const hash = table[(table[a & 255] as number) + (b & 255)] as number;
    return (gx[hash] as number) * dx + (gy[hash] as number) * dy;
  };
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y) => {
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const dx = x - cx;
    const dy = y - cy;
    const u = fade(dx);
    const top = lerp(corner(cx, cy, dx, dy), corner(cx + 1, cy, dx - 1, dy), u);
    const bottom = lerp(corner(cx, cy + 1, dx, dy - 1), corner(cx + 1, cy + 1, dx - 1, dy - 1), u);
    return 1.5 * lerp(top, bottom, fade(dy));
  };
}

/** Noise with finer noise on top. */
export function layered(noise: Noise, x: number, y: number, layers = 4): number {
  let sum = 0;
  for (let i = 0, strength = 0.5; i < layers; i++, strength /= 2) {
    sum += strength * noise(x, y);
    x = x * 2.03 + 7.1;
    y = y * 2.03 + 3.7;
  }
  return sum;
}
