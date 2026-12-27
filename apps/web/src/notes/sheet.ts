import { getPaperTiles, inkMark, tint } from "./art.js";
import type { Fold, Hand, NoteDesign } from "./designs.js";
import {
  type Ctx,
  layered,
  type Noise,
  newCanvas,
  noise2,
  type Point,
  pixels,
  type Rng,
  rng,
  trace,
} from "./drawing.js";

/** Pixels for one unit of paper. Most notes are one unit wide. */
export const UNIT = 1300;
/** Height maps are drawn at half the size. */
const RELIEF_SCALE = 0.5;

const SIZES: Record<Fold, { width: number; height: number }> = {
  letter: { width: 1, height: 1.4 },
  half: { width: 1, height: 1.34 },
  book: { width: 1.56, height: 1.08 },
};

/** `scale` makes the fonts look equally large. */
const HANDS: Record<Hand, { font: string; scale: number; isEven?: true }> = {
  belle: { font: "La Belle Aurore", scale: 1.12 },
  homemade: { font: "Homemade Apple", scale: 0.72 },
  nothing: { font: "Nothing You Could Do", scale: 0.9 },
  cedarville: { font: "Cedarville Cursive", scale: 0.98 },
  typed: { font: "Courier Prime", scale: 0.74, isEven: true },
  print: { font: "EB Garamond", scale: 0.98, isEven: true },
};

/** Fonts have to be there before anything is drawn with them. */
export async function loadHands() {
  await Promise.all(
    Object.values(HANDS).map(({ font }) => document.fonts.load(fontOf(font, 40)).catch(() => [])),
  );
}

const fontOf = (font: string, size: number) =>
  `${font === "EB Garamond" ? "italic " : ""}${size}px "${font}"`;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One side of the paper. */
export interface Side {
  isBack: boolean;
  color: HTMLCanvasElement;
  g: Ctx;
  /** Darker is deeper. */
  relief: HTMLCanvasElement;
  reliefG: Ctx;
  /** Where the paper is metal, for notes with foil. Green is roughness, blue is metal. */
  foil: HTMLCanvasElement | null;
  foilG: Ctx | null;
}

const PLAIN = "rgb(0 240 0)";
export const shiny = (roughness: number) => `rgb(0 ${roughness} 255)`;

export interface StampOptions {
  isMetal?: boolean;
  isPressed?: boolean;
  alpha?: number;
}

export interface WriteOptions {
  /** The largest letters, for a short secret. */
  max: number;
  lineHeight?: number;
  isMetal?: boolean;
  /** How deep the letters are pressed in, from 0 to 1. */
  pressed?: number;
  /** The distance between two lines for this letter size. */
  spacing?: (size: number) => number;
  /** Where the first line stands, if not at the top of the box. */
  firstLine?: number;
  onLine?: (line: { text: string; x: number; y: number; size: number; width: number }) => void;
}

/** A sheet of paper while it is being drawn: both sides, and everything the designs share. */
export class Sheet {
  readonly width: number;
  readonly height: number;
  /** How much of the sheet folds over the front, and from the other end. */
  readonly topFlap: number;
  readonly bottomFlap: number;
  readonly random: Rng;
  readonly noise: Noise;
  readonly front: Side;
  readonly back: Side;
  /** The part of the back that is on top when the note is folded. */
  readonly cover: Box;
  private readonly mark: HTMLCanvasElement;

  constructor(
    readonly design: NoteDesign,
    readonly seed: number,
    markSeed: number,
    readonly text: string,
  ) {
    const size = SIZES[design.fold];
    this.width = size.width * UNIT;
    this.height = size.height * UNIT;
    this.random = rng(seed * 31 + 7);
    this.noise = noise2(seed);
    this.mark = inkMark(markSeed);
    this.topFlap = { letter: 0.335 + this.random() * 0.02, half: 0.505, book: 0.502 }[design.fold];
    this.bottomFlap = design.fold === "letter" ? 0.29 : 0;
    this.front = this.newSide(false);
    this.back = this.newSide(true);
    const crease = UNIT * 0.03;
    this.cover = this.isBook
      ? {
          x: this.width * (1 - this.topFlap) + crease,
          y: 0,
          w: this.width * this.topFlap - crease,
          h: this.height,
        }
      : {
          x: 0,
          y: this.height * (1 - this.topFlap) + crease,
          w: this.width,
          h: this.height * this.topFlap - crease,
        };
  }

  get isBook() {
    return this.design.fold === "book";
  }

  get coverCenter(): Point {
    const { x, y, w, h } = this.cover;
    return [x + w / 2, y + h / 2];
  }

  /** The shorter side of the cover. */
  get coverSize() {
    return Math.min(this.cover.w, this.cover.h);
  }

  /** Where the secret goes in a book. */
  get rightPage(): Box {
    const { width, height } = this;
    return { x: width * 0.565, y: height * 0.13, w: width * 0.365, h: height * 0.68 };
  }

  private newSide(isBack: boolean): Side {
    const [color, g] = newCanvas(this.width, this.height);
    const [relief, reliefG] = newCanvas(this.width * RELIEF_SCALE, this.height * RELIEF_SCALE);
    reliefG.scale(RELIEF_SCALE, RELIEF_SCALE);
    for (const context of [g, reliefG]) {
      context.lineJoin = "round";
      context.lineCap = "round";
    }
    const [foil, foilG] = this.design.hasFoil ? newCanvas(this.width, this.height) : [null, null];
    if (foilG) {
      foilG.fillStyle = PLAIN;
      foilG.fillRect(0, 0, this.width, this.height);
    }
    return { isBack, color, g, relief, reliefG, foil, foilG };
  }

  /** Bare paper, slightly uneven. */
  fill(side: Side, color = this.design.paper) {
    const { g, reliefG } = side;
    const { width, height, noise } = this;
    const { speck, fibre } = getPaperTiles();
    g.fillStyle = color;
    g.fillRect(0, 0, width, height);
    const clouds = pixels(96, 96, (x, y) => {
      const value = layered(noise, x / 14, y / 14);
      const shade = value > 0 ? 255 : 0;
      return [shade, shade, shade, Math.min(7, Math.abs(value) * 11)];
    });
    g.drawImage(clouds, 0, 0, width, height);
    cover(g, speck, 0.55, width, height);
    cover(reliefG, fibre, 1, width, height);
  }

  /** Draw the same shape as colour and as metal. */
  foil(side: Side, color: string, roughness: number, draw: (g: Ctx, color: string) => void) {
    for (const [g, paint] of [
      [side.g, color],
      [side.foilG, shiny(roughness)],
    ] as const) {
      if (!g) continue;
      g.save();
      draw(g, paint);
      g.restore();
    }
  }

  /** The author's ink mark. */
  stamp(side: Side, [x, y]: Point, size: number, color: string, options: StampOptions = {}) {
    const put = (g: Ctx, paint: string, alpha: number) => {
      g.save();
      g.globalAlpha = alpha;
      g.drawImage(tint(this.mark, paint), x - size / 2, y - size / 2, size, size);
      g.restore();
    };
    put(side.g, color, options.alpha ?? 1);
    if (side.foilG) put(side.foilG, options.isMetal ? shiny(72) : PLAIN, 1);
    if (options.isMetal) put(side.reliefG, "rgb(140 140 140)", 0.72);
    if (options.isPressed) {
      side.reliefG.save();
      side.reliefG.shadowBlur = 5;
      side.reliefG.shadowColor = "#fff";
      put(side.reliefG, "#fff", 0.95);
      side.reliefG.restore();
    }
  }

  stampCover(color: string, size: number, options?: StampOptions) {
    this.stamp(this.back, this.coverCenter, this.coverSize * size, color, options);
  }

  /** The mark in the lower right corner, next to the secret. */
  sign(color: string, options?: StampOptions) {
    const bottom = this.design.fold === "half" ? 0.205 : 0.16;
    const corner: Point = [this.width - UNIT * 0.17, this.height - UNIT * bottom];
    this.stamp(this.front, corner, UNIT * 0.19, color, options);
  }

  /** Write the secret with the largest letters that fit the box. */
  write(box: Box, options: WriteOptions) {
    const { lineHeight = 1.42, isMetal, pressed = 0 } = options;
    const { random, front, design } = this;
    const { font, scale, isEven } = HANDS[design.hand];
    const { g } = front;
    const spacing = options.spacing ?? ((size: number) => size * lineHeight);
    let size = options.max;
    let lines: string[] = [];
    for (; size >= 14; size -= 2) {
      g.font = fontOf(font, size * scale);
      lines = wrap(g, this.text, box.w);
      if (lines.length * spacing(size) <= box.h) break;
    }
    const step = spacing(size);
    const space = g.measureText(" ").width;
    const first = options.firstLine ?? box.y + step * 0.72;
    lines.forEach((text, i) => {
      const y = first + i * step;
      const start = box.x + (isEven ? 0 : (random() - 0.35) * size * 0.16);
      const drift = isEven ? 0 : (random() - 0.5) * 0.012;
      options.onLine?.({ text, x: start, y, size, width: g.measureText(text).width });
      let x = start;
      for (const word of text.split(" ")) {
        const wobble = isEven ? 0 : (random() - 0.5) * size * 0.035;
        const put = (target: Ctx, color: string, alpha: number) => {
          target.save();
          target.font = g.font;
          target.fillStyle = color;
          target.globalAlpha = alpha;
          target.fillText(word, x, y + (x - start) * drift + wobble);
          target.restore();
        };
        put(g, design.ink, isEven ? 0.92 : 0.86 + random() * 0.14);
        if (isMetal && front.foilG) put(front.foilG, shiny(95), 1);
        if (pressed) put(front.reliefG, "#000", pressed);
        x += g.measureText(word).width + space;
      }
    });
  }

  /** Cut the paper out, with small round corners or a torn edge. */
  cut() {
    const { width, height, noise } = this;
    const [shape, g] = newCanvas(width, height);
    g.fillStyle = "#fff";
    if (this.design.isTorn) {
      trace(g, tornEdge(width, height, noise));
    } else {
      g.beginPath();
      g.roundRect(1, 1, width - 2, height - 2, 9);
    }
    g.fill();
    for (const side of [this.front, this.back]) {
      side.g.save();
      side.g.globalCompositeOperation = "destination-in";
      if (side.isBack) {
        // The back is drawn the way it reads once folded, so it's flipped along the fold.
        side.g.translate(this.isBook ? width : 0, this.isBook ? 0 : height);
        side.g.scale(this.isBook ? -1 : 1, this.isBook ? 1 : -1);
      }
      side.g.drawImage(shape, 0, 0);
      side.g.restore();
    }
  }
}

function cover(g: Ctx, tile: HTMLCanvasElement, alpha: number, width: number, height: number) {
  const pattern = g.createPattern(tile, "repeat");
  if (!pattern) return;
  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = pattern;
  g.fillRect(0, 0, width, height);
  g.restore();
}

function wrap(g: Ctx, text: string, width: number): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let current = "";
    for (const word of paragraph.split(" ").flatMap((part) => breakUp(g, part, width))) {
      const longer = current ? `${current} ${word}` : word;
      if (current && g.measureText(longer).width > width) {
        lines.push(current);
        current = word;
      } else {
        current = longer;
      }
    }
    return [...lines, current];
  });
}

/** Cut a word that is wider than the page, such as a web address. */
function breakUp(g: Ctx, word: string, width: number): string[] {
  if (g.measureText(word).width <= width) return [word];
  const parts: string[] = [""];
  for (const letter of word) {
    const longer = parts[parts.length - 1] + letter;
    if (g.measureText(longer).width > width) parts.push(letter);
    else parts[parts.length - 1] = longer;
  }
  return parts;
}

function tornEdge(width: number, height: number, noise: Noise): Point[] {
  const points: Point[] = [];
  const side = (length: number, place: (along: number, depth: number) => Point) => {
    for (let i = 0; i < length; i += 5) {
      const rough = noise(i / 75, length) * 6 + noise(i / 17, length + 5) * 4;
      points.push(place(i, 9 + rough + noise(i / 6, length + 9) * 1.6));
    }
  };
  side(width, (i, depth) => [i, depth]);
  side(height, (i, depth) => [width - depth, i]);
  side(width, (i, depth) => [width - i, height - depth]);
  side(height, (i, depth) => [depth, height - i]);
  return points;
}
