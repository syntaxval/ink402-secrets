import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { REPORT_REASONS, type ReportReason } from "@ink402/shared";
import { openText } from "@ink402/whisper";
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

async function describe({ message, secret }: Entry): Promise<string> {
  const { secretId, reason, key } = message;
  const lines = [`#${message.id}, ${new Date(message.createdAt).toLocaleString()}`];
  if (secretId) {
    lines.push(`  Report: ${REPORT_REASONS[reason as ReportReason]}`);
    lines.push(`  Note: ${secret ? safe(secret.title) : "deleted since"}`);
    if (secret?.withdrawn) lines.push("  It is already off the wall.");
    if (secret && key) {
      // Only the right key opens it, so nobody can make up what a note says.
      const text = await openText(secretId, key, secret.box).catch(() => null);
      lines.push(text === null ? "  The key they sent is wrong." : `  It says: ${safe(text)}`);
    }
    lines.push(`  Note ID: ${secretId}`);
  }
  if (message.text) lines.push(`  They wrote: ${safe(message.text)}`);
  if (message.replyTo) lines.push(`  Answer to: ${safe(message.replyTo)}`);
  return lines.join("\n");
}

if (!command) {
  const { messages } = await call<{ messages: Entry[] }>("GET", "/api/messages");
  if (messages.length === 0) console.log("Nothing new.");
  for (const entry of messages) console.log(`${await describe(entry)}\n`);
} else if (command === "delete" && /^\d+$/.test(id ?? "")) {
  const { deleted } = await call<{ deleted: boolean }>("DELETE", `/api/messages/${id}`);
  console.log(deleted ? "Deleted." : "There is no such message.");
} else if (command === "take-down" && /^[0-9a-f]{64}$/.test(id ?? "")) {
  const { withdrawn } = await call<{ withdrawn: boolean }>("DELETE", `/api/whisper/secrets/${id}`);
  console.log(withdrawn ? "It is off the wall." : "There is no such note.");
} else {
  throw new Error("Use `delete <number>` or `take-down <note id>`");
}
