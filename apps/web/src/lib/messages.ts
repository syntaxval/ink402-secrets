import type { ReportReason } from "@ink402/shared";
import { call } from "./wallet-api.js";

interface Report {
  secretId: string;
  reason: ReportReason;
  /** Opens the note, if the reader wants to show it. */
  key: string | null;
}

/** Write to the people who run this site. */
export async function sendMessage(message: { text: string; replyTo: string } & Partial<Report>) {
  await call("/api/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(message),
  });
}
