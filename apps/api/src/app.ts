import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Config } from "./config.js";
import type { Ink402Db } from "./db/client.js";
import type { Inbox } from "./inbox.js";
import { limitRequests } from "./lib/rate-limit.js";
import type { PushSender } from "./push.js";
import type { Relayer } from "./relayer.js";
import { createMessagesRouter } from "./routes/messages.js";
import { createWalletsRouter } from "./routes/wallets.js";
import { createWhisperRouter } from "./routes/whisper.js";
import type { Store } from "./store.js";
import type { WhisperService } from "./whisper.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface Services {
  db: Ink402Db;
  config: Config;
  store: Store;
  relayer: Relayer;
  whisper: WhisperService;
  push: PushSender;
  inbox: Inbox;
}

export function createApp({ db, config, store, relayer, whisper, push, inbox }: Services) {
  const app = new Hono();

  app.use(
    "*",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "That's too large" }, 413) }),
  );

  // Each of these costs network fees or space, so there is also a limit for everyone.
  const costly = (name: string, max: number, totalMax: number) =>
    limitRequests({ max, windowMs: HOUR, totalMax, saved: { db, name, key: config.adminKey } });
  app.on("POST", "/api/wallets", costly("wallets", 10, 300));
  app.on("POST", "/api/whisper/secrets", costly("secrets", 20, 500));
  app.on("POST", "/api/whisper/asks", costly("asks", 60, 1000));
  app.on(["POST", "DELETE"], "/api/whisper/pushes", costly("pushes", 60, 1000));
  app.on("POST", "/api/messages", costly("messages", 10, 300));
  app.on("POST", "/api/whisper/answers", limitRequests({ max: 60, windowMs: MINUTE }));
  app.on("DELETE", "/api/*", limitRequests({ max: 30, windowMs: MINUTE }));
  app.on("GET", "/api/messages", limitRequests({ max: 30, windowMs: MINUTE }));
  app.on("GET", "/api/wallets/*", limitRequests({ max: 60, windowMs: MINUTE }));
  app.on("GET", "/api/whisper/*", limitRequests({ max: 240, windowMs: MINUTE }));

  app.get("/health", (c) => c.json({ status: "ok" }));
  app.route("/api/messages", createMessagesRouter(inbox, config));
  app.route("/api/wallets", createWalletsRouter(store, relayer));
  app.route("/api/whisper", createWhisperRouter(whisper, push, config));

  app.onError((err, c) => {
    // Hono refuses a wrong admin key this way.
    if (err instanceof HTTPException) return err.getResponse();
    console.error("[ink402] Request failed:", err);
    // The real message can contain database or network details.
    return c.json({ error: "Something went wrong on our side. Please try again." }, 500);
  });

  return app;
}
