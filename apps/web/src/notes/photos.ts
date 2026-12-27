import type { NoteContent } from "./folded-note.js";
import { loadHands } from "./sheet.js";
import { Table } from "./table.js";

export const PHOTO = { width: 640, height: 800 };

/** Pictures of a folded note: lying there, and with its flap lifted. */
export interface NotePhotos {
  resting: string;
  lifted: string;
}

const taken = new Map<string, Promise<NotePhotos>>();
let table: Table | undefined;
let queue: Promise<unknown> = Promise.resolve();

/** Photograph a folded note, one after the other. The same note is only photographed once. */
export function photograph(content: Omit<NoteContent, "text">): Promise<NotePhotos> {
  const key = [content.design.id, content.seed, content.markSeed].join();
  let photos = taken.get(key);
  if (!photos) {
    photos = queue.then(() => take(content));
    taken.set(key, photos);
    // A failure shouldn't stop the others, and this one may be tried again.
    queue = photos.catch(() => taken.delete(key));
  }
  return photos;
}

async function take(content: Omit<NoteContent, "text">): Promise<NotePhotos> {
  await loadHands();
  // Let the page scroll and answer clicks in between.
  await new Promise((resolve) => setTimeout(resolve, 16));
  if (!table) {
    table = new Table(document.createElement("canvas"), { keepsPicture: true });
    table.closest = 3.4;
    table.margins = { top: 0.06, bottom: 0.335, side: 0.13 };
    table.resize(PHOTO.width, PHOTO.height, 1);
  }
  const note = table.newNote({ ...content, text: "" });
  try {
    table.root.add(note.group);
    table.color.set(content.design.stage);
    const size = note.size;
    note.group.rotation.z = note.tilt;
    table.render(size);
    const resting = await save(table.canvas);
    note.fold(0.17);
    note.group.rotation.z = note.tilt * 0.6;
    table.render(size);
    return { resting, lifted: await save(table.canvas) };
  } finally {
    table.root.remove(note.group);
    note.dispose();
  }
}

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
