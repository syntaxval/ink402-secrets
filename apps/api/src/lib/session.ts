import { createHash, randomBytes } from "node:crypto";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Ink402Store, UserSessionRecord } from "../store.js";

const SESSION_COOKIE_NAME = "ink402_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function isHttps(c: Context): boolean {
  const forwarded = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  return (forwarded ?? new URL(c.req.url).protocol.replace(":", "")) === "https";
}

/** Only call this after the wallet has signed a one-time challenge. */
export async function issueSession(
  c: Context,
  store: Ink402Store,
  walletAddress: string,
  credentialId: string | null,
): Promise<void> {
  const rawToken = randomBytes(32).toString("base64url");
  const expiresAtIso = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  await store.createSession({
    tokenHash: hashToken(rawToken),
    walletAddress,
    credentialId,
    expiresAtIso,
  });
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttps(c),
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

/** The wallet this request has proven it controls, or null. */
export async function readSession(
  c: Context,
  store: Ink402Store,
): Promise<UserSessionRecord | null> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  return rawToken ? store.getSession(hashToken(rawToken)) : null;
}

export async function endSession(c: Context, store: Ink402Store): Promise<void> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (rawToken) await store.deleteSession(hashToken(rawToken));
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
}
