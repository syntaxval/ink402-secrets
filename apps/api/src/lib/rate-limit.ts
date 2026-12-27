import { createHmac } from "node:crypto";
import { eq, lte } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import type { Ink402Db } from "../db/client.js";
import { requestCounts } from "../db/schema.js";

/** Stops memory from growing without bound when many addresses call us. */
const MAX_TRACKED_KEYS = 50_000;

interface Window {
  count: number;
  resetsAt: number;
}
interface Windows {
  get(key: string): Window | undefined;
  set(key: string, window: Window): void;
}

/** For limits that only keep the server responsive. A restart forgets them. */
class MemoryWindows implements Windows {
  private readonly windows = new Map<string, Window>();

  get = (key: string) => this.windows.get(key);

  set(key: string, window: Window) {
    if (this.windows.size >= MAX_TRACKED_KEYS && !this.windows.has(key)) this.dropFinished();
    this.windows.set(key, window);
  }

  private dropFinished() {
    for (const [key, { resetsAt }] of this.windows) {
      if (resetsAt <= Date.now()) this.windows.delete(key);
    }
    if (this.windows.size >= MAX_TRACKED_KEYS) this.windows.clear();
  }
}

/** For limits on things that cost money. The server often restarts, and these must survive that. */
class SavedWindows implements Windows {
  constructor(
    private readonly db: Ink402Db,
    private readonly name: string,
  ) {}

  get(key: string) {
    const here = eq(requestCounts.key, `${this.name}|${key}`);
    return this.db.select().from(requestCounts).where(here).get();
  }

  set(key: string, window: Window) {
    this.db
      .insert(requestCounts)
      .values({ key: `${this.name}|${key}`, ...window })
      .onConflictDoUpdate({ target: requestCounts.key, set: window })
      .run();
  }
}

export function dropFinishedCounts(db: Ink402Db) {
  db.delete(requestCounts).where(lte(requestCounts.resetsAt, Date.now())).run();
}

/** Counts events per key, and starts again when the window is over. */
export class RateLimiter {
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly windows: Windows = new MemoryWindows(),
  ) {}

  /** Seconds until the next event is allowed, or 0. */
  wait(key: string, now = Date.now()): number {
    const current = this.windows.get(key);
    if (!current || current.resetsAt <= now || current.count < this.max) return 0;
    return Math.ceil((current.resetsAt - now) / 1000);
  }

  /** Count an event, unless it isn't allowed. Returns the seconds to wait, or 0. */
  hit(key: string, now = Date.now()): number {
    const wait = this.wait(key, now);
    if (wait > 0) return wait;
    const current = this.windows.get(key);
    const isNew = !current || current.resetsAt <= now;
    this.windows.set(
      key,
      isNew
        ? { count: 1, resetsAt: now + this.windowMs }
        : { count: current.count + 1, resetsAt: current.resetsAt },
    );
    return 0;
  }
}

/**
 * Who is calling. Cloudflare sets this header, and callers can't change it. One home or server
 * usually has 2^64 IPv6 addresses, so all of them count as one.
 */
export function callerOf(c: Context): string {
  const address = c.req.header("cf-connecting-ip") ?? "unknown";
  return address.includes(":") ? networkOf(address) : address;
}

function networkOf(ipv6: string): string {
  const [start = "", end] = ipv6.toLowerCase().split("::");
  const left = start ? start.split(":") : [];
  const right = end ? end.split(":") : [];
  const zeros = end === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(zeros).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}

function tooManyRequests(c: Context, waitSeconds: number) {
  c.header("Retry-After", String(waitSeconds));
  return c.json({ error: `Too many requests. Try again in ${waitText(waitSeconds)}.` }, 429);
}

function waitText(seconds: number): string {
  if (seconds < 90) return `${seconds} seconds`;
  return `${Math.ceil(seconds / 60)} minutes`;
}

/** Limit requests per caller, and optionally in total. */
export function limitRequests(options: {
  max: number;
  windowMs: number;
  totalMax?: number;
  /** Where to save the counts. The addresses are scrambled with the key first. */
  saved?: { db: Ink402Db; name: string; key: string };
}): MiddlewareHandler {
  const { max, windowMs, totalMax, saved } = options;
  const create = (most: number) =>
    new RateLimiter(most, windowMs, saved && new SavedWindows(saved.db, saved.name));
  const perCaller = create(max);
  const total = totalMax ? create(totalMax) : null;
  return async (c, next) => {
    const caller = callerOf(c);
    const key = saved ? createHmac("sha256", saved.key).update(caller).digest("hex") : caller;
    const wait = perCaller.hit(key) || (total?.wait("all") ?? 0);
    if (wait > 0) return tooManyRequests(c, wait);
    await next();
    // Nonsense from one caller must not use up what everyone shares.
    if (c.res.ok) total?.hit("all");
  };
}
