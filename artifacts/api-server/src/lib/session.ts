// Signed session cookies (audit 2026-11-30, C1 + H5).
// The old cookie value was a bare `founder` / `user:<name>` string anyone could
// forge. Cookie value is now `<payload>.<hex-hmac>` where payload is `founder`
// or `user:<name>` and the HMAC is HMAC-SHA256(payload, SESSION_SECRET).
// Any cookie without a valid signature is rejected by every guard.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { logger } from "./logger";

export const SESSION_COOKIE = "bsch_session";
export const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

let cachedSecret: string | null = null;
let warnedEphemeral = false;

/**
 * Resolve SESSION_SECRET. In production it is REQUIRED — fail fast with a clear
 * error. In development an ephemeral random secret is generated per boot (with
 * a warning) so local installs still work; it is never a hard-coded value.
 * Call once at server startup (index.ts) so a missing production secret fails
 * before the server starts listening.
 */
export function getSessionSecret(): string {
  if (cachedSecret) return cachedSecret;
  const configured = process.env.SESSION_SECRET;
  if (configured) {
    cachedSecret = configured;
    return cachedSecret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "SESSION_SECRET is required in production but is not set. " +
        "Set SESSION_SECRET (at least 32 random characters) in the environment / Vercel dashboard and restart.",
    );
  }
  cachedSecret = randomBytes(32).toString("hex");
  if (!warnedEphemeral) {
    warnedEphemeral = true;
    logger.warn(
      "SESSION_SECRET is not set — using an ephemeral random secret for this boot only. " +
        "All sessions will be invalidated on restart. Set SESSION_SECRET for persistent logins.",
    );
  }
  return cachedSecret;
}

export function signSession(payload: string): string {
  const hmac = createHmac("sha256", getSessionSecret()).update(payload).digest("hex");
  return `${payload}.${hmac}`;
}

/** Return the verified payload (`founder` or `user:<name>`), or null if missing/tampered. */
export function verifySession(cookieValue: string | null | undefined): string | null {
  if (!cookieValue) return null;
  const sep = cookieValue.lastIndexOf(".");
  if (sep <= 0) return null; // no signature separator → unsigned legacy cookie
  const payload = cookieValue.slice(0, sep);
  const signature = cookieValue.slice(sep + 1);
  if (!payload || !/^[0-9a-f]{64}$/.test(signature)) return null;
  const expected = createHmac("sha256", getSessionSecret()).update(payload).digest("hex");
  const a = Buffer.from(signature, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  if (payload !== "founder" && !payload.startsWith("user:")) return null;
  return payload;
}

/** Cookie options for login (fresh cookie = session rotation, C1). `secure` on HTTPS/production (H5). */
export function sessionCookieOptions(req: { secure?: boolean; headers: Record<string, string | string[] | undefined> }) {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const isHttps =
    req.secure === true ||
    process.env.NODE_ENV === "production" ||
    forwardedProto === "https" ||
    (Array.isArray(forwardedProto) && forwardedProto.includes("https"));
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_MAX_AGE_MS,
    ...(isHttps ? { secure: true } : {}),
  };
}
