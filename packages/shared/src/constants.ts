/** Checked by the server, and used by the website as input limits. */
export const SECRET_LIMITS = {
  titleChars: 80,
  minPriceUsdc: 0.01,
  maxPriceUsdc: 10_000,
} as const;

/** The app hands out one of these for each secret. `apps/web/src/notes/designs.ts` draws them. */
export const NOTE_DESIGNS = [
  "school",
  "graph",
  "song",
  "cotton",
  "airmail",
  "washi",
  "map",
  "bank",
  "night",
  "fern",
  "marble",
  "gold",
] as const;
export type NoteDesignId = (typeof NOTE_DESIGNS)[number];

/** What fits on a note and next to it. */
export const NOTE_LIMITS = { titleChars: 60, secretChars: 650, lines: 14 } as const;

/** Why someone reports a note. The page and the operator's inbox show the texts. */
export const REPORT_REASONS = {
  person: "It gives away who a real person is",
  illegal: "It’s against the law, or someone is in danger",
  hate: "It’s hateful or threatening",
  fake: "It isn’t what it says it is",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

export const MESSAGE_LIMITS = { textChars: 1000, replyToChars: 200, keptDays: 90 } as const;
