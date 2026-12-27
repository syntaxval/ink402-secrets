import type { Context } from "hono";

/**
 * Derive the WebAuthn Relying Party ID (rpId) for the current HTTP request so passkeys
 * work seamlessly on localhost, Cloudflare Quick Tunnels (*.trycloudflare.com), ngrok,
 * and production HTTPS domains without manual config changes.
 */
export function resolveRequestRpId(c: Context): string {
  const envOverride = process.env.WEBAUTHN_RP_ID?.trim();
  if (envOverride) return envOverride;

  const origin = c.req.header("origin");
  if (origin) {
    try {
      const hostname = new URL(origin).hostname;
      if (hostname) return hostname;
    } catch {
      // Ignore malformed Origin header
    }
  }

  const forwardedHost = c.req.header("x-forwarded-host")?.split(",")[0]?.trim();
  if (forwardedHost) {
    const clean = forwardedHost.replace(/:\d+$/, "");
    if (clean) return clean;
  }

  const hostHeader = c.req.header("host")?.trim();
  if (hostHeader) {
    const clean = hostHeader.replace(/:\d+$/, "");
    if (clean && clean !== "127.0.0.1") return clean;
  }

  return "localhost";
}
