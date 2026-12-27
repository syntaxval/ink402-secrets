import { StrKey } from "@stellar/stellar-sdk";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { limitRequests } from "./lib/rate-limit.js";
import type { PushSender } from "./push.js";
import type { Relayer } from "./relayer.js";
import { createPasskeyRouter } from "./routes/passkey.js";
import { createWhisperRouter } from "./routes/whisper.js";
import type { Store } from "./store.js";
import type { WhisperService } from "./whisper.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface Services {
  store: Store;
  relayer: Relayer;
  whisper: WhisperService;
  push: PushSender;
}

export function createApp({ store, relayer, whisper, push }: Services) {
  const app = new Hono();

  app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST"] }));
  app.use(
    "*",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "That's too large" }, 413) }),
  );

  // Each of these costs the relayer real network fees, so there is also a limit for everyone.
  const limitFaucet = limitRequests({ max: 5, windowMs: HOUR, totalMax: 200 });
  app.on("POST", "/api/demo/account", limitFaucet);
  app.on("POST", "/api/passkey/account", limitFaucet);
  app.on("GET", "/api/passkey/recovery/*", limitRequests({ max: 30, windowMs: MINUTE }));
  app.on("POST", "/api/whisper/secrets", limitRequests({ max: 20, windowMs: HOUR, totalMax: 500 }));
  app.on("POST", "/api/whisper/asks", limitRequests({ max: 60, windowMs: HOUR, totalMax: 1000 }));
  app.on("POST", "/api/whisper/answers", limitRequests({ max: 120, windowMs: MINUTE }));
  app.on(
    ["POST", "DELETE"],
    "/api/whisper/pushes",
    limitRequests({ max: 60, windowMs: HOUR, totalMax: 1000 }),
  );
  app.on("GET", "/api/whisper/*", limitRequests({ max: 240, windowMs: MINUTE }));

  app.get("/health", (c) => c.json({ status: "ok" }));
  app.route("/api/passkey", createPasskeyRouter(store, relayer));
  app.route("/api/whisper", createWhisperRouter(whisper, push));

  app.post("/api/demo/account", async (c) => c.json(await relayer.createTestAccount(), 201));

  app.get("/api/demo/account/:address", async (c) => {
    const address = c.req.param("address");
    if (!StrKey.isValidContract(address) && !StrKey.isValidEd25519PublicKey(address)) {
      return c.json({ error: "This isn't a Stellar address" }, 400);
    }
    return c.json({ address, balanceUsdc: await relayer.balance(address) });
  });

  app.onError((err, c) => {
    console.error("[ink402] Request failed:", err);
    // The real message can contain database or network details.
    return c.json({ error: "Something went wrong on our side. Please try again." }, 500);
  });

  return app;
}
