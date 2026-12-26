import { serve } from "@hono/node-server";
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 4120);
const app = createApp();

if (process.env.INK402_MODE !== "simulated" && !process.env.WEBAUTHN_RP_ID) {
  console.warn(
    "[ink402] WEBAUTHN_RP_ID is not set, so sign-in messages name whatever host the request claims. Set it to your domain before going public.",
  );
}

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`ink402 API listening on http://localhost:${info.port}`);
});
