import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";

/** Stops memory from growing without bound when many addresses call us. */
const MAX_TRACKED_KEYS = 50_000;

/** Counts events per key, and starts again when the window is over. Kept in memory. */
export class RateLimiter {
  private readonly windows = new Map<string, { count: number; resetsAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Seconds to wait, or 0 if this event is allowed. */
  hit(key: string, now = Date.now()): number {
    const current = this.windows.get(key);
    if (!current || current.resetsAt <= now) {
      if (this.windows.size >= MAX_TRACKED_KEYS) this.dropFinished(now);
      this.windows.set(key, { count: 1, resetsAt: now + this.windowMs });
      return 0;
    }
    current.count += 1;
    return current.count > this.max ? Math.ceil((current.resetsAt - now) / 1000) : 0;
  }

  private dropFinished(now: number) {
    for (const [key, window] of this.windows) {
      if (window.resetsAt <= now) this.windows.delete(key);
    }
    if (this.windows.size >= MAX_TRACKED_KEYS) this.windows.clear();
  }
}

/**
 * The caller's network address. X-Forwarded-For can be faked, so it only counts when
 * INK402_TRUST_PROXY=1 says a proxy we control adds the last entry.
 */
export function clientAddress(c: Context): string {
  if (process.env.INK402_TRUST_PROXY === "1") {
    const last = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (last) return last;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown"; // Tests call the app directly, without a connection.
  }
}

export function tooManyRequests(c: Context, waitSeconds: number) {
  c.header("Retry-After", String(waitSeconds));
  return c.json({ error: `Too many requests. Try again in ${waitText(waitSeconds)}.` }, 429);
}

function waitText(seconds: number): string {
  if (seconds < 90) return `${seconds} seconds`;
  return `${Math.ceil(seconds / 60)} minutes`;
}

/** Limit requests per network address, and optionally in total. */
export function limitRequests(options: {
  max: number;
  windowMs: number;
  totalMax?: number;
}): MiddlewareHandler {
  const perAddress = new RateLimiter(options.max, options.windowMs);
  const total = options.totalMax ? new RateLimiter(options.totalMax, options.windowMs) : null;
  return async (c, next) => {
    const wait = perAddress.hit(clientAddress(c)) || (total?.hit("all") ?? 0);
    if (wait > 0) return tooManyRequests(c, wait);
    return next();
  };
}
