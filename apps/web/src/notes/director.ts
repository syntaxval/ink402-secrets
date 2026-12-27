import * as THREE from "three";
import { clamp, lerp } from "./drawing.js";
import type { FoldedNote, NoteContent } from "./folded-note.js";
import { type Margins, Table } from "./table.js";

const easeBoth = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t: number) => 1 - (1 - t) ** 4;

export const NARROW = 700;

/** Shows one note over the whole screen and moves it. A new movement ends the one before it. */
export class Director {
  private readonly table: Table;
  private note: FoldedNote | null = null;
  private movement: { step: (now: number) => void; finish: () => void } | null = null;
  private frame = 0;
  private isDirty = true;
  /** What the camera frames while two notes change places. */
  private framed: [number, number] | null = null;
  private readonly pointer = { x: 0, y: 0, toX: 0, toY: 0 };
  /** Where the note has to fit in the end. It gets there softly when the text below changes. */
  private margins: Margins | null = null;
  private size = "";
  /** How far the note drifts, from 0 to 1. */
  private drift = 0;
  private isDrifting = false;
  private readonly isCalm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(canvas: HTMLCanvasElement) {
    this.table = new Table(canvas);
    canvas.dataset.empty = "";
    const loop = (now: number) => {
      this.frame = requestAnimationFrame(loop);
      this.movement?.step(now);
      this.moveTable(now);
      this.moveMargins();
      if (!this.isDirty || !this.note) return;
      this.table.render(this.framed ?? this.note.size);
      delete this.table.canvas.dataset.empty;
      this.isDirty = false;
    };
    this.frame = requestAnimationFrame(loop);
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.movement?.finish();
    this.clear();
    this.table.dispose();
  }

  /** Take the note away, so that the next screen doesn't start with it. */
  empty() {
    this.movement?.finish();
    this.clear();
    this.table.canvas.dataset.empty = "";
  }

  resize(width: number, height: number, margins: Margins) {
    this.table.closest = width < NARROW ? 2.1 : 4;
    this.margins = margins;
    const pixelRatio = Math.min(window.devicePixelRatio, 2);
    const size = `${width} ${height} ${pixelRatio}`;
    if (size === this.size) return;
    this.size = size;
    this.table.margins = { ...margins };
    this.table.resize(width, height, pixelRatio);
    this.isDirty = true;
  }

  /** The note leans a little towards the pointer. Both values go from -1 to 1. */
  lean(x: number, y: number) {
    if (this.isCalm) return;
    this.pointer.toX = x;
    this.pointer.toY = y;
  }

  /** Let the note drift like something on water, while the person waits. */
  float(isDrifting: boolean) {
    this.isDrifting = isDrifting && !this.isCalm;
  }

  get isOpen() {
    return (this.note?.open ?? 0) > 0.5;
  }

  /** Lay down a note without any movement. */
  put(content: NoteContent, open = 0) {
    this.movement?.finish();
    this.clear();
    const note = this.newNote(content, open);
    this.note = note;
    this.table.color.set(note.design.stage);
    note.group.rotation.z = restingTilt(note, open);
    this.isDirty = true;
  }

  /** Open or fold the note. */
  async turn(open: 0 | 1) {
    const { note } = this;
    if (!note || note.open === open) return;
    const from = note.open;
    await this.move(1250, (t) => {
      const now = lerp(from, open, easeBoth(t));
      note.fold(now);
      note.group.rotation.z = restingTilt(note, now);
    });
  }

  /** Swap the open note for another open one. */
  async deal(content: NoteContent) {
    this.movement?.finish();
    const old = this.note;
    const note = this.newNote(content, 1);
    this.note = note;
    const away = this.offScreen;
    const from = old ? this.table.color.clone() : new THREE.Color(note.design.stage);
    const to = new THREE.Color(note.design.stage);
    const oldSize = old ? old.size : note.size;
    const tilt = restingTilt(note, 1);
    await this.move(1000, (t) => {
      const leaving = easeBoth(clamp(t * 1.35));
      const coming = 1 - easeOut(clamp((t - 0.12) / 0.88));
      if (old) {
        old.group.position.x = -away * leaving;
        old.group.rotation.z = 0.35 * leaving;
      }
      note.group.position.x = away * coming;
      note.group.rotation.z = tilt - 0.45 * coming;
      this.table.color.copy(from).lerp(to, easeBoth(clamp(t * 1.2)));
      const size = easeBoth(t);
      this.framed = [lerp(oldSize[0], note.size[0], size), lerp(oldSize[1], note.size[1], size)];
      if (t < 1) return;
      this.framed = null;
      if (old) this.remove(old);
    });
  }

  /** The note jumps up and lands, because something is done. */
  async land() {
    const { note } = this;
    if (!note) return;
    await this.move(700, (t) => {
      const height = Math.sin(Math.PI * Math.min(1, t * 1.25));
      note.group.scale.setScalar(1 + 0.09 * height);
      note.group.rotation.z = restingTilt(note, note.open) + 0.05 * height;
    });
  }

  /** The note slides away, to someone who knows the secret. */
  async leave() {
    const { note } = this;
    if (!note) return;
    const away = this.offScreen;
    await this.move(850, (t) => {
      note.group.position.x = away * easeBoth(t);
      note.group.rotation.z = note.tilt - 0.4 * easeBoth(t);
    });
  }

  /** The note slides back in, because nobody could pass it on. */
  async comeBack(content: NoteContent) {
    this.hide(content);
    const { note } = this;
    if (!note) return;
    const away = this.offScreen;
    await this.move(1000, (t) => {
      const far = 1 - easeBoth(t);
      note.group.position.x = away * far;
      note.group.rotation.z = note.tilt - 0.4 * far;
    });
  }

  /** Only the table, in the colour of this note. */
  hide(content: NoteContent) {
    this.put(content);
    if (this.note) this.note.group.position.x = this.offScreen;
  }

  /** A note grows out of a point on the screen, given in parts of its size. */
  async arrive(content: NoteContent, x: number, y: number) {
    this.put(content);
    const { note } = this;
    if (!note) return;
    const height = this.table.visibleHeight;
    const startX = (x - 0.5) * height * this.table.aspect;
    const startY = (0.5 - y) * height;
    await this.move(1150, (t) => {
      const near = easeBoth(t);
      note.group.scale.setScalar(lerp(0.02, 1, near));
      note.group.position.set(
        startX * (1 - near),
        startY * (1 - near),
        0.16 * Math.sin(Math.PI * t),
      );
      note.group.rotation.z = note.tilt + 0.7 * (1 - near);
    });
  }

  private newNote(content: NoteContent, open: number): FoldedNote {
    const note = this.table.newNote(content, window.innerWidth < NARROW);
    note.fold(open);
    this.table.root.add(note.group);
    return note;
  }

  private get offScreen() {
    return 2.8 * Math.max(1, this.table.aspect);
  }

  private clear() {
    if (this.note) this.remove(this.note);
    this.note = null;
    this.framed = null;
  }

  private remove(note: FoldedNote) {
    this.table.root.remove(note.group);
    note.dispose();
  }

  private move(duration: number, draw: (t: number) => void): Promise<void> {
    this.movement?.finish();
    return new Promise((resolve) => {
      const finish = () => {
        this.movement = null;
        draw(1);
        this.isDirty = true;
        resolve();
      };
      if (this.isCalm) {
        finish();
        return;
      }
      let start: number | undefined;
      const step = (now: number) => {
        // The clock starts with the first frame, because drawing a new note takes a moment.
        start ??= now;
        const t = (now - start) / duration;
        if (t >= 1) finish();
        else draw(t);
        this.isDirty = true;
      };
      draw(0);
      this.movement = { step, finish };
    });
  }

  private moveMargins() {
    if (!this.margins) return;
    const now = this.table.margins;
    for (const side of ["top", "bottom", "side"] as const) {
      const left = this.margins[side] - now[side];
      if (left === 0) continue;
      now[side] =
        Math.abs(left) < 0.0005 || this.isCalm ? this.margins[side] : now[side] + left * 0.09;
      this.isDirty = true;
    }
  }

  private moveTable(now: number) {
    const { pointer, table } = this;
    const dx = pointer.toX - pointer.x;
    const dy = pointer.toY - pointer.y;
    this.drift = lerp(this.drift, this.isDrifting ? 1 : 0, 0.04);
    if (!this.isDrifting && this.drift < 0.002) this.drift = 0;
    const isStill = Math.abs(dx) + Math.abs(dy) < 0.0015;
    if (isStill && this.drift === 0 && table.root.rotation.z === 0) return;
    pointer.x += dx * 0.07;
    pointer.y += dy * 0.07;
    const time = now / 1000;
    table.root.rotation.set(
      pointer.y * 0.09 + 0.11 * this.drift * Math.sin(time * 1.3),
      pointer.x * 0.11 + 0.15 * this.drift * Math.sin(time * 0.9),
      0.035 * this.drift * Math.sin(time * 1.1),
    );
    table.root.position.y = 0.025 * this.drift * Math.sin(time * 1.7);
    table.root.position.z = 0.075 * (Math.abs(pointer.x) + Math.abs(pointer.y)) + 0.07 * this.drift;
    this.isDirty = true;
  }
}

function restingTilt(note: FoldedNote, open: number) {
  return note.tilt * lerp(1, 0.12, open);
}
