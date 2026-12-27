import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Inbox } from "../inbox.js";

/**
 * Read what visitors wrote, and take notes down.
 *
 *   pnpm --filter @ink402/api inbox production
 *   pnpm --filter @ink402/api inbox production delete 3
 *   pnpm --filter @ink402/api inbox production take-down <note id>
 */
const [name, command, id] = process.argv.slice(2);
if (!name || !/^[a-z-]+$/.test(name)) throw new Error("Name the server, for example: production");
const folder = process.env.INK402_KEYS_FOLDER ?? join(homedir(), ".ink402-secrets");
const file = readFileSync(join(folder, `${name}.env`), "utf8");
const read = (setting: string) => new RegExp(`^${setting}=(.+)$`, "m").exec(file)?.[1] ?? "";
const site =
  process.env.INK402_API_URL ??
  (name === "local" ? "http://localhost:4120" : read("INK402_PUSH_CONTACT"));

async function call<T>(method: "GET" | "DELETE", path: string): Promise<T> {
  const headers = { authorization: `Bearer ${read("INK402_ADMIN_KEY")}` };
  const response = await fetch(site + path, { method, headers });
  if (!response.ok) throw new Error(`The server said no (${response.status})`);
  return (await response.json()) as T;
}

/** Strangers wrote this, and some characters can change what a terminal shows. */
const safe = (text: string) =>
  stripVTControlCharacters(text)
    .replace(/[^\P{C}\n]/gu, "")
    .replaceAll("\n", "\n    ");

type Entry = ReturnType<Inbox["list"]>[number];

function describe({ id, text, replyTo, createdAt }: Entry): string {
  const lines = [`#${id}, ${new Date(createdAt).toLocaleString()}`, `    ${safe(text)}`];
  if (replyTo) lines.push(`  Answer to: ${safe(replyTo)}`);
  return lines.join("\n");
}

if (!command) {
  const { messages } = await call<{ messages: Entry[] }>("GET", "/api/messages");
  if (messages.length === 0) console.log("Nothing new.");
  for (const entry of messages) console.log(`${describe(entry)}\n`);
} else if (command === "delete" && /^\d+$/.test(id ?? "")) {
  const { deleted } = await call<{ deleted: boolean }>("DELETE", `/api/messages/${id}`);
  console.log(deleted ? "Deleted." : "There is no such message.");
} else if (command === "take-down" && /^[0-9a-f]{64}$/.test(id ?? "")) {
  const { withdrawn } = await call<{ withdrawn: boolean }>("DELETE", `/api/whisper/secrets/${id}`);
  console.log(withdrawn ? "It is off the wall." : "There is no such note.");
} else {
  throw new Error("Use `delete <number>` or `take-down <note id>`");
}
