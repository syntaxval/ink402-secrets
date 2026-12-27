import {
  type Ctx,
  clamp,
  layered,
  lerp,
  line,
  newCanvas,
  noise2,
  type Point,
  pick,
  pixels,
  rng,
  smooth,
  trace,
} from "./drawing.js";

const TURN = 2 * Math.PI;
const TILE = 512;

interface PaperTiles {
  /** Fine colour speckle. */
  speck: HTMLCanvasElement;
  /** Fibres, as a height map. */
  fibre: HTMLCanvasElement;
}
let paperTiles: PaperTiles | undefined;

/** The texture of paper. Every note uses the same two tiles. */
export function getPaperTiles(): PaperTiles {
  paperTiles ??= makePaperTiles();
  return paperTiles;
}

function makePaperTiles(): PaperTiles {
  const random = rng(5);
  const speck = pixels(TILE, TILE, () => {
    const value = random();
    const shade = value > 0.5 ? 255 : 0;
    return [shade, shade, shade, Math.abs(value - 0.5) * 34];
  });
  const [fibre, g] = newCanvas(TILE, TILE);
  g.fillStyle = "rgb(128 128 128)";
  g.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < 9000; i++) {
    const x = random() * TILE;
    const y = random() * TILE;
    const angle = random() * TURN;
    const length = 5 + random() * 16;
    const bend = angle + (random() - 0.5) * 1.4;
    g.strokeStyle = random() > 0.5 ? "rgb(255 255 255 / .12)" : "rgb(0 0 0 / .12)";
    g.lineWidth = 0.7 + random() * 1.5;
    // Draw it again across the edges, so that the tile repeats without a seam.
    for (const left of [x - TILE, x, x + TILE]) {
      for (const top of [y - TILE, y, y + TILE]) {
        if (Math.min(left, top) < -30 || Math.max(left, top) > TILE + 30) continue;
        g.beginPath();
        g.moveTo(left, top);
        g.quadraticCurveTo(
          left + Math.cos(angle) * length,
          top + Math.sin(angle) * length,
          left + Math.cos(bend) * length * 2,
          top + Math.sin(bend) * length * 2,
        );
        g.stroke();
      }
    }
  }
  return { speck, fibre };
}

interface Drop {
  /** Distance from the centre, from 0 to 0.5. */
  x: number;
  y: number;
  size: number;
  strength: number;
}

function inkDrops(seed: number): Drop[] {
  const random = rng(seed * 7919 + 13);
  const drops: Drop[] = [];
  const add = (x: number, y: number, size: number, strength: number) =>
    drops.push({ x: Math.abs(x), y: Math.abs(y), size, strength });
  const hasHole = random() > 0.45;
  const core = 0.035 + random() * 0.035;
  if (!hasHole) add(0, 0, core, 1);
  const arms = 3 + ((random() * 3) | 0);
  const offset = random() > 0.5 ? 0 : 0.5;
  for (let i = 0; i < arms; i++) {
    const spread = ((i + offset) / (arms - 1 + offset * 2)) * (Math.PI / 2);
    let angle = clamp(spread + (random() - 0.5) * 0.24, 0, Math.PI / 2);
    const start = hasHole ? 0.07 + random() * 0.03 : 0.02;
    let x = Math.cos(angle) * start;
    let y = Math.sin(angle) * start;
    const length = 0.12 + random() * 0.2;
    const turn = (random() - 0.5) * 0.22;
    const width = 0.02 + random() * 0.021;
    const bulge = 0.3 + random() * 0.5;
    for (let step = 0; step <= 14; step++) {
      const along = step / 14;
      const thickness = 0.5 + 0.75 * Math.exp(-(((along - bulge) / 0.24) ** 2));
      add(x, y, width * thickness * (0.92 + random() * 0.16), 0.55);
      angle += turn * along;
      x += (Math.cos(angle) * length) / 14;
      y += (Math.sin(angle) * length) / 14;
    }
    add(x, y, width * (0.45 + random() * 0.4), 0.8);
    for (let k = 0, flown = 0.022; k < 3; k++) {
      flown += 0.018 + random() * 0.024;
      const size = (0.0095 - k * 0.0024) * (0.7 + random() * 0.5);
      add(x + Math.cos(angle) * flown, y + Math.sin(angle) * flown, size, 1.1);
    }
  }
  for (let i = 0; i < 6; i++) {
    const angle = (random() * Math.PI) / 2;
    const flown = 0.17 + random() * 0.24;
    const size = 0.003 + random() ** 3 * 0.008;
    add(Math.cos(angle) * flown, Math.sin(angle) * flown, size, 1.1);
  }
  return drops;
}

/** Where a drop of ink ends. */
export const INK_EDGE = 0.485;

/** Small enough that no mark is cut off at the edge of its picture. */
export const INK_FIT = 0.84;

/**
 * A person's ink mark, white on transparent. The paper was folded twice, so it mirrors both ways.
 * Marks that mirror only once look like insects and people.
 */
export function inkMark(seed: number, size = 640, fit = 1): HTMLCanvasElement {
  const noise = noise2(seed + 99);
  const amounts = inkAmounts(seed, size, fit);
  return pixels(size, size, (px, py) => {
    const amount = amounts[py * size + px] as number;
    const edge = smooth(INK_EDGE, INK_EDGE + 0.04, amount);
    if (!edge) return null;
    // Ink dries darker at the edge.
    const pooled = 0.15 * (1 - smooth(0.52, 0.74, amount));
    const wash = 0.12 * layered(noise, (px / size) * 7 + 20, (py / size) * 7, 3);
    return [255, 255, 255, 255 * edge * clamp(0.85 + pooled + wash, 0.6, 1)];
  });
}

/**
 * How much ink there is in each pixel. The paper stays clean below `INK_EDGE`. Some marks are wider
 * than the picture. A smaller `fit` leaves room for them.
 */
export function inkAmounts(seed: number, size: number, fit = 1): Float32Array {
  const unit = size * fit;
  const noise = noise2(seed + 99);
  const half = size / 2;
  // How much ink there is in one quarter.
  const ink = new Float32Array(half * half);
  for (const drop of inkDrops(seed)) {
    const reach = drop.size * 3.2 * unit;
    const sharpness = 1 / (2 * (drop.size * unit) ** 2);
    const add = (cx: number, cy: number) => {
      const right = Math.min(half, cx + reach);
      const bottom = Math.min(half, cy + reach);
      for (let y = Math.max(0, cy - reach) | 0; y < bottom; y++) {
        for (let x = Math.max(0, cx - reach) | 0; x < right; x++) {
          const distance = (x - cx) ** 2 + (y - cy) ** 2;
          const i = y * half + x;
          ink[i] = (ink[i] as number) + drop.strength * Math.exp(-distance * sharpness);
        }
      }
    };
    // Ink near a fold also comes through from the other side.
    for (const x of drop.x ? [drop.x, -drop.x] : [0]) {
      for (const y of drop.y ? [drop.y, -drop.y] : [0]) add(x * unit, y * unit);
    }
  }
  const inkAt = (x: number, y: number) => {
    const cx = clamp(Math.abs(x), 0, half - 1.01);
    const cy = clamp(Math.abs(y), 0, half - 1.01);
    const i = (cy | 0) * half + (cx | 0);
    const top = lerp(ink[i] as number, ink[i + 1] as number, cx % 1);
    const bottom = lerp(ink[i + half] as number, ink[i + half + 1] as number, cx % 1);
    return lerp(top, bottom, cy % 1);
  };
  return Float32Array.from({ length: size * size }, (_, i) => {
    const px = i % size;
    const py = Math.floor(i / size);
    const x = Math.abs(px - half + 0.5);
    const y = Math.abs(py - half + 0.5);
    const mx = (x / unit) * 9;
    const my = (y / unit) * 9;
    // Fine differences between the quarters, because no fold is perfect.
    const rx = (px / unit) * 42;
    const ry = (py / unit) * 42;
    return inkAt(
      x + (noise(mx, my) * 0.013 + noise(rx, ry) * 0.0022) * unit,
      y + (noise(mx + 50, my) * 0.013 + noise(rx, ry + 90) * 0.0022) * unit,
    );
  });
}

export function tint(mask: HTMLCanvasElement, color: string): HTMLCanvasElement {
  const [canvas, g] = newCanvas(mask.width, mask.height);
  g.drawImage(mask, 0, 0);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Height lines of an invented landscape. */
export function drawContours(
  g: Ctx,
  width: number,
  height: number,
  seed: number,
  colors: { thin: string; bold: string },
) {
  const noise = noise2(seed);
  const columns = 200;
  const rows = Math.round((columns * height) / width);
  const cell = width / columns;
  const zoom = (2.6 * width) / 1300 / columns;
  const heights: number[][] = [];
  for (let y = 0; y <= rows; y++) {
    heights.push(
      Array.from({ length: columns + 1 }, (_, x) => layered(noise, x * zoom + 3, y * zoom + 9, 3)),
    );
  }
  const heightAt = (x: number, y: number) => heights[y]?.[x] ?? 0;
  g.lineCap = "round";
  for (let level = -12; level <= 12; level++) {
    const value = level * 0.085 + 0.013;
    const path = new Path2D();
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const a = heightAt(x, y) - value;
        const b = heightAt(x + 1, y) - value;
        const c = heightAt(x + 1, y + 1) - value;
        const d = heightAt(x, y + 1) - value;
        // Where the line crosses the sides of this cell.
        const crossings: Point[] = [];
        if (a * b < 0) crossings.push([x + a / (a - b), y]);
        if (b * c < 0) crossings.push([x + 1, y + b / (b - c)]);
        if (d * c < 0) crossings.push([x + d / (d - c), y + 1]);
        if (a * d < 0) crossings.push([x, y + a / (a - d)]);
        crossings.forEach(([cx, cy], i) => {
          if (i % 2) path.lineTo(cx * cell, cy * cell);
          else path.moveTo(cx * cell, cy * cell);
        });
      }
    }
    const isBold = level % 4 === 0;
    g.strokeStyle = isBold ? colors.bold : colors.thin;
    g.lineWidth = isBold ? 2.55 : 1.5;
    g.stroke(path);
  }
}

/** Marbled paper: bands of colour pulled through with a comb. The first colour is used most. */
export function marbledPaper(
  width: number,
  height: number,
  seed: number,
  palette: readonly string[],
): HTMLCanvasElement {
  const noise = noise2(seed);
  const random = rng(seed);
  const colors = palette.map((hex) =>
    [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)),
  );
  const anyOther = () => pick(colors, 1 + ((random() * (colors.length - 1)) | 0));
  const bands = Array.from({ length: 64 }, (_, i) =>
    i % 2 || random() <= 0.45 ? anyOther() : pick(colors, 0),
  );
  const ends: number[] = [];
  let total = 0;
  for (const _ of bands) {
    total += 0.35 + random() * 1.1;
    ends.push(total);
  }
  // Looking up a band here is quicker than searching for it at every pixel.
  const lookup: number[] = [];
  for (let i = 0, band = 0; i < 4096; i++) {
    while ((ends[band] ?? total) < (i / 4096) * total) band++;
    lookup.push(band);
  }
  const unit = 650;
  return pixels(width / 2, height / 2, (px, py) => {
    const x = px / unit;
    const y = py / unit;
    const wx = x + noise(x * 2.2, y * 2.2) * 0.035;
    const wy = y + noise(x * 2.2 + 40, y * 2.2) * 0.05;
    const comb = Math.abs(Math.sin(wx * 26)) ** 0.55 * 3.1 - Math.abs(Math.cos(wx * 26)) ** 5 * 1.1;
    const waves = noise(wx * 7, wy * 7 + 80) * 1.3 + noise(wx * 24, wy * 9) * 0.22;
    const position = (wy * 19 + comb + waves) / total;
    const i = ((position - Math.floor(position)) * 4096) | 0;
    const band = pick(lookup, i);
    const next = pick(lookup, i + 5);
    const shade = 1 + noise(x * 60, y * 60) * 0.035;
    // Mix the two colours where bands touch, for a soft edge.
    const mix = (c: number) =>
      ((pick(pick(bands, band), c) + pick(pick(bands, next), c)) / 2) * shade;
    return [mix(0), mix(1), mix(2), 255];
  });
}

function drawLeaf(g: Ctx, x: number, y: number, angle: number, length: number) {
  const width = length * 0.27;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const at = (along: number, across: number): Point => [
    x + cos * length * along - sin * width * across,
    y + sin * length * along + cos * width * across,
  ];
  g.beginPath();
  g.moveTo(x, y);
  g.bezierCurveTo(...at(0.3, 1), ...at(0.75, 0.6), ...at(1, 0));
  g.bezierCurveTo(...at(0.75, -0.6), ...at(0.3, -1), x, y);
  g.fill();
}

/** A pressed fern that grows up from this point. */
export function drawFern(
  g: Ctx,
  start: Point,
  length: number,
  { seed, color, lean }: { seed: number; color: string; lean: number },
) {
  const random = rng(seed);
  const steps = 23;
  let [x, y] = start;
  let angle = -Math.PI / 2 - lean;
  g.save();
  g.fillStyle = color;
  g.strokeStyle = color;
  g.lineCap = "round";
  for (let i = 0; i < steps; i++) {
    const height = i / steps;
    const step = (length / steps) * lerp(1.45, 0.6, height);
    const nextX = x + Math.cos(angle) * step;
    const nextY = y + Math.sin(angle) * step;
    g.lineWidth = lerp(length * 0.009, length * 0.002, height);
    line(g, x, y, nextX, nextY);
    x = nextX;
    y = nextY;
    angle += lean * 0.085 + 0.012 * height;
    if (height < 0.1) continue;
    const up = (height - 0.1) / 0.9;
    const reach = length * (0.35 * smooth(-0.16, 0.2, up) * (1 - up) ** 0.8 + 0.012);
    const leaves = Math.max(4, Math.round(reach / (length * 0.0148)));
    for (const side of [-1, 1]) {
      let bx = x;
      let by = y;
      let branch = angle + side * lerp(1.32, 0.72, height) + (random() - 0.5) * 0.09;
      for (let k = 0; k < leaves; k++) {
        const out = k / leaves;
        const tipX = bx + (Math.cos(branch) * reach) / leaves;
        const tipY = by + (Math.sin(branch) * reach) / leaves;
        g.lineWidth = Math.max(0.8, length * 0.0028 * (1 - out));
        line(g, bx, by, tipX, tipY);
        bx = tipX;
        by = tipY;
        branch -= side * 0.02;
        const leaf = Math.min(reach * 0.3, step * 0.6) * (1 - out * 0.82);
        drawLeaf(g, bx, by, branch - 1.05, leaf);
        drawLeaf(g, bx, by, branch + 1.05, leaf);
      }
    }
  }
  g.restore();
}

/** An engraved rosette of fine lines, like the ones on banknotes. */
export function drawRosette(
  g: Ctx,
  [x, y]: Point,
  radius: number,
  { seed, outer, middle, inside }: { seed: number; outer: string; middle: string; inside: number },
) {
  const petals = 8 + 2 * ((rng(seed)() * 5) | 0);
  const ring = (from: number, to: number, depth: number, waves: number, lines: number) => {
    for (let k = 0; k < lines; k++) {
      const points = Array.from({ length: 900 }, (_, i): Point => {
        const angle = (i / 900) * TURN;
        const wave = Math.sin(waves * angle + (k / lines) * TURN);
        const swell = 1 - depth + depth * Math.cos(petals * angle);
        const distance = radius * ((from + to) / 2 + ((to - from) / 2) * wave * swell);
        return [x + Math.cos(angle) * distance, y + Math.sin(angle) * distance];
      });
      trace(g, points);
      g.closePath();
      g.stroke();
    }
  };
  g.lineWidth = 1.2;
  g.strokeStyle = outer;
  ring(0.72, 1, 0.5, petals * 3, 12);
  g.strokeStyle = middle;
  ring(0.5, 0.8, 0.35, petals * 2 + 3, 14);
  g.strokeStyle = outer;
  ring(inside, 0.56, 0.4, petals * 2, 12);
}
