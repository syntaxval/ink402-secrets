import { DurableObject } from "cloudflare:workers";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import type { Hono } from "hono";
import { createApp } from "./app.js";
import { readConfig } from "./config.js";
import { openDatabase } from "./db/client.js";
import migrations from "./db/migrations/migrations.js";
import { Inbox } from "./inbox.js";
import { dropFinishedCounts } from "./lib/rate-limit.js";
import { PushSender } from "./push.js";
import { Relayer } from "./relayer.js";
import { Store } from "./store.js";
import { WhisperService } from "./whisper.js";

const CHECK_SOON_MS = 15_000;
const CHECK_LATER_MS = 6 * 60 * 60_000;

interface Env {
  SERVER: DurableObjectNamespace<Ink402Server>;
}

/**
 * The whole server. There is only one of it, so it can keep its own database and send one
 * transaction per account at a time. It sleeps when nobody needs it.
 */
export class Ink402Server extends DurableObject<Env> {
  private readonly app: Hono;
  private readonly whisper: WhisperService;
  private readonly relayer: Relayer;
  private readonly db;
  private readonly inbox: Inbox;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const config = readConfig(env as unknown as Record<string, unknown>);
    this.db = openDatabase(ctx.storage);
    const store = new Store(this.db);
    this.relayer = new Relayer(config.relayer);
    const push = new PushSender(this.db, store, config);
    this.whisper = new WhisperService(this.db, this.relayer, push, config);
    this.inbox = new Inbox(this.db);
    this.app = createApp({
      db: this.db,
      store,
      relayer: this.relayer,
      whisper: this.whisper,
      push,
      inbox: this.inbox,
      config,
    });
    ctx.blockConcurrencyWhile(() => migrate(this.db, migrations));
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET") await this.checkSoon();
    return this.app.fetch(request);
  }

  /** Something may have changed, so look at it soon. Also starts the first check ever. */
  private async checkSoon() {
    const next = await this.ctx.storage.getAlarm();
    const soon = Date.now() + CHECK_SOON_MS;
    if (next === null || next > soon) await this.ctx.storage.setAlarm(soon);
  }

  override async alarm() {
    // Plan the next one first, so that a failure can't end the checks.
    await this.ctx.storage.setAlarm(Date.now() + CHECK_SOON_MS);
    try {
      dropFinishedCounts(this.db);
      this.inbox.dropOld();
      const next = await this.whisper.check();
      const soon = Date.now() + CHECK_SOON_MS;
      const later = Date.now() + CHECK_LATER_MS;
      // Not in a busy run, because each run may only send a few requests.
      if (next === null || next > soon) await this.relayer.keepCode(this.whisper.contractId);
      await this.ctx.storage.setAlarm(Math.min(later, Math.max(soon, next ?? later)));
    } catch (err) {
      console.error("[ink402] The check failed:", err);
    }
  }
}

export default {
  /** The website sends requests to the server itself. This is for running it alone. */
  fetch: (request: Request, env: Env) =>
    env.SERVER.get(env.SERVER.idFromName("main")).fetch(request),
};
