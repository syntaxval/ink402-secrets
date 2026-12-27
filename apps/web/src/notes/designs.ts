import { NOTE_DESIGNS, type NoteDesignId } from "@ink402/shared";
import { pick, seedFrom } from "./drawing.js";

/** How the paper folds: in three, in half, or like a book. */
export type Fold = "letter" | "half" | "book";
export type Hand = "belle" | "homemade" | "nothing" | "cedarville" | "typed" | "print";

export interface NoteDesign {
  id: NoteDesignId;
  name: string;
  line: string;
  /** The colour behind the note. */
  stage: string;
  fold: Fold;
  paper: string;
  ink: string;
  hand: Hand;
  /** Torn edges instead of cut ones. */
  isTorn?: true;
  /** Has parts that shine like metal. */
  hasFoil?: true;
  isRare?: true;
}

const DESIGNS: Record<NoteDesignId, Omit<NoteDesign, "id">> = {
  school: {
    name: "School page",
    line: "Blue ruled, with a red margin.",
    stage: "#5268a8",
    fold: "letter",
    paper: "#fbf9f1",
    ink: "#1b2a6b",
    hand: "belle",
  },
  graph: {
    name: "Graph paper",
    line: "Fine grid, soft pencil.",
    stage: "#d5dad9",
    fold: "half",
    paper: "#f7f8f4",
    ink: "#3b3d42",
    hand: "nothing",
  },
  song: {
    name: "Song sheet",
    line: "Your words, set under a melody.",
    stage: "#8c544c",
    fold: "book",
    paper: "#f5ecd9",
    ink: "#241a16",
    hand: "cedarville",
  },
  cotton: {
    name: "White cotton",
    line: "Pressed deep into thick, torn-edge paper.",
    stage: "#e6e3de",
    fold: "letter",
    paper: "#fdfcfa",
    ink: "#4a4744",
    hand: "print",
    isTorn: true,
  },
  airmail: {
    name: "Airmail",
    line: "Thin blue paper, typed.",
    stage: "#b9654f",
    fold: "letter",
    paper: "#dbe8f0",
    ink: "#20304f",
    hand: "typed",
  },
  washi: {
    name: "Washi",
    line: "Long fibres and flecks of gold.",
    stage: "#667063",
    fold: "half",
    paper: "#f4ecdc",
    ink: "#231f1c",
    hand: "homemade",
    isTorn: true,
    hasFoil: true,
  },
  map: {
    name: "Survey map",
    line: "Contours of a place that does not exist.",
    stage: "#cdb07a",
    fold: "book",
    paper: "#eef0e2",
    ink: "#33402f",
    hand: "nothing",
  },
  bank: {
    name: "Banknote",
    line: "Engraved line by line.",
    stage: "#4c6f62",
    fold: "letter",
    paper: "#eaf1e6",
    ink: "#17392f",
    hand: "homemade",
  },
  night: {
    name: "Night",
    line: "Silver on deep blue.",
    stage: "#b4bfd2",
    fold: "half",
    paper: "#141d3a",
    ink: "#dfe5ee",
    hand: "belle",
    hasFoil: true,
  },
  fern: {
    name: "Sun print",
    line: "A fern, left on blue paper in the sun.",
    stage: "#dadfe0",
    fold: "book",
    paper: "#f3f3ec",
    ink: "#174a7c",
    hand: "cedarville",
    isTorn: true,
    isRare: true,
  },
  marble: {
    name: "Marbled",
    line: "Combed by hand, never twice the same.",
    stage: "#e2d3bd",
    fold: "book",
    paper: "#f8f1e2",
    ink: "#5a1f22",
    hand: "belle",
    isRare: true,
  },
  gold: {
    name: "Gold leaf",
    line: "Black paper, real shine.",
    stage: "#b5a07c",
    fold: "letter",
    paper: "#151413",
    ink: "#ecc67c",
    hand: "cedarville",
    hasFoil: true,
    isRare: true,
  },
};

const ALL: NoteDesign[] = NOTE_DESIGNS.map((id) => ({ id, ...DESIGNS[id] }));
const RARE = ALL.filter((design) => design.isRare);
const COMMON = ALL.filter((design) => !design.isRare);

const RARE_CHANCE = 0.05;

/** What the note of a listed secret looks like. Secrets from before there were notes get one too. */
export function lookOf(secret: { id: string; design: string | null; seed: number | null }) {
  const fallback = seedFrom(secret.id);
  return {
    design: ALL.find(({ id }) => id === secret.design) ?? pick(COMMON, fallback),
    seed: secret.seed ?? fallback,
  };
}

/** Hands out designs. Every common one comes up once before any of them comes again. */
export function createDealer() {
  let deck: NoteDesign[] = [];
  let last: NoteDesign | undefined;
  return (): { design: NoteDesign; seed: number } => {
    const seed = Math.floor(Math.random() * 2 ** 31);
    let design = pick(RARE, seed);
    if (Math.random() >= RARE_CHANCE) {
      if (deck.length === 0) {
        deck = COMMON.filter((one) => one !== last)
          .map((one) => ({ one, order: Math.random() }))
          .sort((a, b) => a.order - b.order)
          .map(({ one }) => one);
      }
      design = deck.pop() ?? design;
    }
    last = design;
    return { design, seed };
  };
}

/** True if dark text is easier to read on this colour than white text. */
export function isLight(color: string): boolean {
  const channel = (from: number) => Number.parseInt(color.slice(from, from + 2), 16);
  return channel(1) * 0.3 + channel(3) * 0.59 + channel(5) * 0.11 > 140;
}
