import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { createDbClient } from "./db/client.js";
import { PushSender } from "./push.js";
import { Relayer } from "./relayer.js";
import { Store } from "./store.js";
import { WhisperService } from "./whisper.js";

const CHECK_EVERY_MS = 15_000;

if (!process.env.WEBAUTHN_RP_ID) {
  console.warn(
    "[ink402] WEBAUTHN_RP_ID is not set, so new passkeys belong to whatever host the request names. Set it to your domain before going public.",
  );
}

const { db } = createDbClient();
const store = new Store(db);
const relayer = new Relayer(store);
const push = new PushSender(db, store);
const whisper = new WhisperService(db, store, relayer, push);

setInterval(() => {
  whisper.check().catch((err) => console.error("[ink402] Could not check the secrets:", err));
}, CHECK_EVERY_MS).unref();

const port = Number(process.env.PORT ?? 4120);
const app = createApp({ store, relayer, whisper, push });
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`ink402 API listening on http://localhost:${info.port}`);
});
