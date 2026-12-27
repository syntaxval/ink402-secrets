import * as THREE from "three";
import type { NoteDesign } from "./designs.js";
import { lerp, rng, smooth } from "./drawing.js";
import { paintNote } from "./paint.js";
import { type Side, UNIT } from "./sheet.js";

/** Rows of points along each flat part and each crease. */
const FLAT_ROWS = 14;
const CREASE_ROWS = 22;
const COLUMNS = 9;
/** Length of the creases. The upper flap bends in a wider curve, so it lies on top of the lower one. */
const TOP_CREASE = 0.05;
const BOTTOM_CREASE = 0.022;

export interface NoteContent {
  design: NoteDesign;
  seed: number;
  /** Draws the author's ink mark. */
  markSeed: number;
  /** Empty while the reader doesn't know the secret. */
  text: string;
}

/** A sheet of paper that folds in 3D. `isNarrow` shows only the written page of an open book. */
export class FoldedNote {
  readonly group = new THREE.Group();
  readonly design: NoteDesign;
  /** How crooked it lies when folded, in radians. */
  readonly tilt: number;
  /** From 0, folded, to 1, open. */
  open = 0;
  /** Width and height of what can be seen, for the camera. */
  size: [number, number] = [1, 1];

  private readonly body = new THREE.Group();
  private readonly garbage: Array<{ dispose(): void }> = [];
  private readonly isBook: boolean;
  /** Length along the fold direction, and the other way. */
  private readonly length: number;
  private readonly breadth: number;
  /** Where each row of points lies along the sheet. */
  private readonly rows: number[] = [0];
  /** The part that stays on the table: its first and last row, and where it starts and ends. */
  private readonly base: { from: number; to: number; start: number; end: number };
  private readonly positions: THREE.BufferAttribute;
  private readonly normals: THREE.BufferAttribute;
  private readonly curl: number;

  constructor(
    content: NoteContent,
    shared: { reflections: THREE.Texture; sharpness: number },
    private readonly isNarrow = false,
  ) {
    const { design, seed, markSeed, text } = content;
    this.design = design;
    const random = rng(seed);
    this.tilt = (random() - 0.5) * 0.17;
    this.curl = (random() - 0.5) * 0.02;

    const sheet = paintNote(design, seed, markSeed, text);
    this.isBook = sheet.isBook;
    const width = sheet.width / UNIT;
    const height = sheet.height / UNIT;
    this.length = this.isBook ? width : height;
    this.breadth = this.isBook ? height : width;

    const start = sheet.topFlap * this.length;
    const end = (1 - sheet.bottomFlap) * this.length;
    this.addRows(start - TOP_CREASE, FLAT_ROWS);
    this.addRows(start, CREASE_ROWS);
    const from = this.rows.length - 1;
    this.addRows(end, FLAT_ROWS);
    const to = this.rows.length - 1;
    if (sheet.bottomFlap) {
      this.addRows(end + BOTTOM_CREASE, CREASE_ROWS);
      this.addRows(this.length, FLAT_ROWS);
    }
    this.base = { from, to, start, end };

    const points = this.rows.length * COLUMNS;
    this.positions = new THREE.BufferAttribute(new Float32Array(points * 3), 3);
    this.normals = new THREE.BufferAttribute(new Float32Array(points * 3), 3);
    this.group.add(this.body);
    for (const side of [sheet.front, sheet.back]) this.addSide(side, shared);
    this.fold(0);
  }

  private addRows(to: number, count: number) {
    const from = this.rows[this.rows.length - 1] as number;
    for (let i = 1; i <= count; i++) this.rows.push(lerp(from, to, i / count));
  }

  private addSide(side: Side, shared: { reflections: THREE.Texture; sharpness: number }) {
    const texture = (canvas: HTMLCanvasElement) => {
      const made = new THREE.CanvasTexture(canvas);
      made.anisotropy = shared.sharpness;
      this.garbage.push(made);
      return made;
    };
    const map = texture(side.color);
    map.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.MeshStandardMaterial({
      map,
      bumpMap: texture(side.relief),
      bumpScale: this.design.id === "cotton" ? 3.2 : 1.5,
      roughness: 1,
      side: side.isBack ? THREE.BackSide : THREE.FrontSide,
      shadowSide: THREE.DoubleSide,
      alphaTest: 0.5,
      alphaToCoverage: true,
    });
    if (side.foil) {
      material.metalnessMap = texture(side.foil);
      material.roughnessMap = material.metalnessMap;
      material.metalness = 1;
      material.envMap = shared.reflections;
      // Only the metal reflects the room. Otherwise the paper around it gets too bright.
      material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <lights_fragment_maps>",
          "vec3 plain = irradiance;\n#include <lights_fragment_maps>\nirradiance = plain; radiance *= metalnessFactor;",
        );
      };
    }
    const geometry = this.newGeometry(side.isBack);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = !side.isBack;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.body.add(mesh);
    this.garbage.push(geometry, material);
  }

  private newGeometry(isBack: boolean): THREE.BufferGeometry {
    const places: number[] = [];
    const triangles: number[] = [];
    this.rows.forEach((row, i) => {
      const along = row / this.length;
      for (let j = 0; j < COLUMNS; j++) {
        const across = j / (COLUMNS - 1);
        // The back is drawn the way it reads once folded.
        if (this.isBook) places.push(isBack ? 1 - along : along, 1 - across);
        else places.push(across, isBack ? along : 1 - along);
        if (i === this.rows.length - 1 || j === COLUMNS - 1) continue;
        const a = i * COLUMNS + j;
        const [b, c, d] = [a + 1, a + COLUMNS, a + COLUMNS + 1];
        triangles.push(...(this.isBook ? [a, b, c, b, d, c] : [a, c, b, b, c, d]));
      }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", this.positions);
    geometry.setAttribute("normal", this.normals);
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(places, 2));
    geometry.setIndex(triangles);
    return geometry;
  }

  /** Bend the sheet at its creases. Paper bends but never stretches, so the rows keep their distance. */
  fold(open: number) {
    this.open = open;
    const { from, to, start, end } = this.base;
    const middle = (start + end) / 2;
    const row = (i: number) => this.rows[i] as number;
    const flap = (first: number, direction: 1 | -1, crease: number, angle: number) => {
      const edge = row(first);
      let along = edge - middle;
      let height = 0;
      let before = 0;
      let turned = 0;
      for (let i = first + direction; i >= 0 && i < this.rows.length; i += direction) {
        const distance = Math.abs(row(i) - edge);
        // A folded flap bows down a little after the crease.
        const bow = Math.max(0, distance - crease) * 0.05 * (1 - open);
        const turn = Math.min(1, distance / crease) * angle - bow;
        const mean = (turned + turn) / 2;
        along += direction * Math.cos(mean) * (distance - before);
        height += Math.sin(mean) * (distance - before);
        this.place(i, along, height, -direction * Math.sin(turn), Math.cos(turn));
        turned = turn;
        before = distance;
      }
    };
    for (let i = from; i <= to; i++) this.place(i, row(i) - middle, 0, 0, 1);
    const hasBottom = end < this.length;
    const closed = hasBottom ? 3.1 : 3.11;
    flap(from, -1, TOP_CREASE, lerp(closed, 0.2, smooth(0, 0.78, open)));
    if (hasBottom) flap(to, 1, BOTTOM_CREASE, lerp(3.12, 0.26, smooth(0.28, 1, open)));
    this.positions.needsUpdate = true;
    this.normals.needsUpdate = true;

    // Keep what can be seen in the middle.
    const staysOnPage = this.isNarrow && this.isBook;
    const shift = staysOnPage ? 0 : (middle - this.length / 2) * smooth(0, 1, open);
    const nudge = -0.012 * (1 - open);
    this.body.position.set(this.isBook ? shift + nudge : 0, this.isBook ? 0 : nudge - shift, 0);
    const folded = end - start + 0.03;
    const span = staysOnPage ? folded : lerp(folded, this.length, smooth(0, 0.85, open));
    this.size = this.isBook ? [span, this.breadth] : [this.breadth, span];
  }

  private place(row: number, along: number, height: number, slope: number, up: number) {
    for (let j = 0; j < COLUMNS; j++) {
      const across = (j / (COLUMNS - 1) - 0.5) * this.breadth;
      const i = row * COLUMNS + j;
      const x = this.isBook ? along : across;
      const y = this.isBook ? -across : -along;
      // No sheet lies perfectly flat.
      const lift = 0.008 + x * x * 0.03 + this.curl * x * y;
      this.positions.setXYZ(i, x, y, height + lift);
      this.normals.setXYZ(i, this.isBook ? slope : 0, this.isBook ? 0 : -slope, up);
    }
  }

  dispose() {
    for (const item of this.garbage) item.dispose();
  }
}
