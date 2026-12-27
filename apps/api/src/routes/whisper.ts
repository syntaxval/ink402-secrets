import { NOTE_DESIGNS, SECRET_LIMITS } from "@ink402/shared";
import { type Context, Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import type { Config } from "../config.js";
import { isPushAddress, type PushSender } from "../push.js";
import { WhisperRequestError, type WhisperService } from "../whisper.js";

const ADDRESS = /^[CG][A-Z2-7]{55}$/;
const SECRET_ID = /^[0-9a-f]{64}$/;
const POINT = /^[0-9a-f]{192}$/;
const MAX_AUTHORIZATION_CHARS = 16 * 1024;
const MAX_SEED = 2 ** 31 - 1;

/**
 * Line breaks, and characters that hide or turn around the text next to them. The one that joins
 * emojis is fine.
 */
const HIDDEN_CHARACTERS =
  /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u;

async function readFields<K extends string>(c: Context, names: K[]): Promise<Record<K, string>> {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const fields = {} as Record<K, string>;
  for (const name of names) {
    const value = body?.[name];
    if (typeof value !== "string" || !value.trim()) {
      throw new WhisperRequestError(`${name} is missing`);
    }
    fields[name] = value.trim();
  }
  return fields;
}

/** How the author's note looks. Scripts don't send one. */
async function readLook(c: Context): Promise<{ design: string; seed: number } | null> {
  const { design, seed } = (await c.req.json()) as { design?: unknown; seed?: unknown };
  if (design === undefined && seed === undefined) return null;
  const known = NOTE_DESIGNS.find((id) => id === design);
  if (!known || !Number.isInteger(seed) || Number(seed) < 0 || Number(seed) > MAX_SEED) {
    throw new WhisperRequestError("This note's design doesn't exist");
  }
  return { design: known, seed: Number(seed) };
}

function requireAddress(value: string) {
  if (!ADDRESS.test(value)) throw new WhisperRequestError("This isn't an account");
}

export function createWhisperRouter(
  service: WhisperService,
  push: PushSender,
  { adminKey }: Pick<Config, "adminKey">,
) {
  const router = new Hono();

  router.get("/secrets", async (c) => c.json(await service.list()));

  router.get("/secrets/:id", async (c) => {
    const secret = await service.find(c.req.param("id"));
    return secret ? c.json({ box: secret.box }) : c.json({ error: "There is no such secret" }, 404);
  });

  /** For the operator, when a title or a secret breaks the law. */
  router.delete("/secrets/:id", bearerAuth({ token: adminKey }), async (c) =>
    c.json({ withdrawn: await service.withdraw(c.req.param("id")) }),
  );

  router.get("/secrets/:id/knowers", async (c) =>
    c.json({ knowers: await service.knowers(c.req.param("id")) }),
  );

  router.get("/own/:wallet", async (c) => {
    const wallet = c.req.param("wallet");
    requireAddress(wallet);
    c.header("Cache-Control", "no-store");
    return c.json({ secrets: await service.own(wallet) });
  });

  /** Buyers who wait for a secret that this wallet knows. */
  router.get("/waiting/:wallet", async (c) => {
    const wallet = c.req.param("wallet");
    requireAddress(wallet);
    return c.json({ waiting: await service.waitingFor(wallet) });
  });

  router.get("/fees/new", async (c) => c.json(await service.fees(null)));

  router.get("/fees/:wallet", async (c) => {
    const wallet = c.req.param("wallet");
    requireAddress(wallet);
    c.header("Cache-Control", "no-store");
    return c.json(await service.fees(wallet));
  });

  router.get("/push-key", async (c) => c.json({ publicKey: push.publicKey }));

  router.post("/pushes", async (c) => {
    const { wallet, signature, ...address } = await readFields(c, [
      ...(["wallet", "endpoint", "p256dh", "auth", "signature"] as const),
    ]);
    requireAddress(wallet);
    if (!isPushAddress(address)) {
      throw new WhisperRequestError("This browser's push service isn't supported");
    }
    if (!(await push.save(wallet, address, signature))) {
      throw new WhisperRequestError("Only the owner of an account can turn on its notifications");
    }
    return c.json({ saved: true }, 201);
  });

  router.delete("/pushes", async (c) => {
    const { endpoint } = await readFields(c, ["endpoint"]);
    await push.forget([endpoint]);
    return c.json({ saved: false });
  });

  router.post("/answers", async (c) => {
    const body = await readFields(c, ["id", "buyer", "teller", "key", "hint"]);
    requireAddress(body.buyer);
    requireAddress(body.teller);
    if (!SECRET_ID.test(body.id) || !POINT.test(body.key) || !POINT.test(body.hint)) {
      throw new WhisperRequestError("This answer can't be read");
    }
    return c.json(await service.answer(body), 201);
  });

  router.post("/secrets", async (c) => {
    const body = await readFields(c, ["author", "title", "box", "authorization"]);
    requireAddress(body.author);
    // Counts an emoji as one character, like a person would.
    const titleLength = Array.from(body.title).length;
    if (titleLength === 0 || titleLength > SECRET_LIMITS.titleChars) {
      throw new WhisperRequestError(
        `The title must have 1 to ${SECRET_LIMITS.titleChars} characters`,
      );
    }
    if (HIDDEN_CHARACTERS.test(body.title)) {
      throw new WhisperRequestError("The title has invisible characters. Type it again.");
    }
    if (body.authorization.length > MAX_AUTHORIZATION_CHARS) {
      throw new WhisperRequestError("This authorization is too long");
    }
    return c.json(await service.seal(body, await readLook(c)), 201);
  });

  router.post("/asks", async (c) => {
    const body = await readFields(c, ["buyer", "authorization"]);
    requireAddress(body.buyer);
    if (body.authorization.length > MAX_AUTHORIZATION_CHARS) {
      throw new WhisperRequestError("This authorization is too long");
    }
    return c.json(await service.ask(body), 201);
  });

  router.onError((err, c) => {
    if (err instanceof WhisperRequestError) return c.json({ error: err.message }, 400);
    throw err;
  });

  return router;
}
