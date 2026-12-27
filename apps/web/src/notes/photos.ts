import type { NoteContent } from "./folded-note.js";
import { loadHands } from "./sheet.js";
import { Table } from "./table.js";

const TILE = { width: 640, height: 800 };
/** The longest side of a cut-out picture. */
const CUT_OUT = 1000;

const taken = new Map<string, Promise<string>>();
let tiles: Table | undefined;
let cutOuts: Table | undefined;
let queue: Promise<unknown> = Promise.resolve();

/** A folded note on its coloured table. */
export const photographSealed = (content: Omit<NoteContent, "text">) =>
  photograph("sealed", { ...content, text: "" }, takeTile);

/** Only the paper and its shadow, for a table that belongs to the page. It lies open if it has text. */
export const photographCutOut = (content: NoteContent) =>
  photograph("cut out", content, takeCutOut);

/** Opened notes can be read in their pictures, so they go when the wallet goes. */
export function forgetPhotos() {
  for (const photo of taken.values()) photo.then(URL.revokeObjectURL, () => {});
  taken.clear();
}

/** One after the other. The same note is only photographed once. */
function photograph(
  kind: string,
  content: NoteContent,
  take: (content: NoteContent) => Promise<string>,
): Promise<string> {
  const { design, seed, markSeed, text } = content;
  const key = [kind, design.id, seed, markSeed, text].join();
  let photo = taken.get(key);
  if (!photo) {
    photo = queue.then(async () => {
      await loadHands();
      // Let the page scroll and answer clicks in between.
      await new Promise((resolve) => setTimeout(resolve, 16));
      return take(content);
    });
    taken.set(key, photo);
    // A failure shouldn't stop the others, and this one may be tried again.
    queue = photo.catch(() => taken.delete(key));
  }
  return photo;
}

function takeTile(content: NoteContent): Promise<string> {
  if (!tiles) {
    tiles = new Table(document.createElement("canvas"), { keepsPicture: true });
    tiles.closest = 3.4;
    tiles.margins = { top: 0.06, bottom: 0.335, side: 0.13 };
    tiles.resize(TILE.width, TILE.height, 1);
  }
  tiles.color.set(content.design.stage);
  return shoot(tiles, content, 0);
}

function takeCutOut(content: NoteContent): Promise<string> {
  if (!cutOuts) {
    cutOuts = new Table(document.createElement("canvas"), { keepsPicture: true, isCutOut: true });
    cutOuts.closest = 0;
    cutOuts.margins = { top: 0.04, bottom: 0.17, side: 0.07 };
  }
  return shoot(cutOuts, content, content.text ? 1 : 0, true);
}

function shoot(table: Table, content: NoteContent, open: 0 | 1, isFitted = false): Promise<string> {
  const note = table.newNote(content);
  try {
    table.root.add(note.group);
    note.fold(open);
    note.group.rotation.z = note.tilt * (open ? 0.35 : 1);
    if (isFitted) {
      const [width, height] = note.size;
      const scale = CUT_OUT / Math.max(width, height);
      table.resize(Math.round(width * scale), Math.round(height * scale), 1);
    }
    table.render(note.size);
    return save(table.canvas);
  } finally {
    table.root.remove(note.group);
    note.dispose();
  }
}

/** The browser copies the picture at once, so the table is free again when this returns. */
function save(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("The picture is empty")),
      "image/webp",
      0.92,
    );
  });
}
