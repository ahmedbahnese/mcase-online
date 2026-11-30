import { Router, type IRouter, type Request, type Response } from "express";
import { FounderLoginBody } from "@workspace/api-zod";
import { db, settingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logAction } from "./audit-logs";
import { hashPassword, verifyPassword } from "../lib/passwords";
import { SESSION_COOKIE, signSession, verifySession, sessionCookieOptions } from "../lib/session";
import { logger } from "../lib/logger";

const router: IRouter = Router();

// C4: no default password anywhere. If no password is configured (no settings
// row and no FOUNDER_PASSWORD env var) login fails with a clear "not
// configured" error — the server never falls back to a hard-coded password.
async function getFounderPassword(): Promise<string | null> {
  try {
    const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "login_password"));
    if (row?.value) return row.value;
  } catch {}
  return process.env.FOUNDER_PASSWORD ?? null;
}

/** Persist a re-hashed password after a legacy-plaintext login (C5). Best effort: login must not fail if the write fails. */
async function rehashStoredPassword(key: string, plaintext: string): Promise<void> {
  try {
    await db.update(settingsTable).set({ value: await hashPassword(plaintext), updatedAt: new Date() }).where(eq(settingsTable.key, key));
  } catch (err) {
    logger.warn({ err, key }, "Could not re-hash legacy password after login; plaintext value remains stored");
  }
}

type PageAccess = "none" | "view" | "edit";
interface PagePermission { href: string; access: PageAccess; }
interface NamedPasswordRecord {
  name: string; password: string;
  canEdit?: boolean; allowedPages?: string[];
  pagePermissions?: PagePermission[];
  startPage?: string;
  role?: string;
  outpatientRole?: "reception" | "doctor" | "nurse";
}

/** Returns named users from DB or [] */
async function getNamedPasswords(): Promise<NamedPasswordRecord[]> {
  try {
    const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "named_passwords"));
    if (row?.value) return JSON.parse(row.value);
  } catch {}
  return [];
}

/** Re-hash one named user's legacy plaintext password after a successful login (C5). */
async function rehashNamedPassword(name: string, plaintext: string): Promise<void> {
  try {
    const list = await getNamedPasswords();
    const entry = list.find(np => np.name === name);
    if (!entry) return;
    entry.password = await hashPassword(plaintext);
    await db.update(settingsTable).set({ value: JSON.stringify(list), updatedAt: new Date() }).where(eq(settingsTable.key, "named_passwords"));
  } catch (err) {
    logger.warn({ err, name }, "Could not re-hash legacy named password after login");
  }
}

function parseSession(raw: string | null): { isAuthenticated: boolean; isFounder: boolean; name: string | null } {
  // C1: raw is the verified payload returned by verifySession, or null.
  if (!raw) return { isAuthenticated: false, isFounder: false, name: null };
  if (raw === "founder") return { isAuthenticated: true, isFounder: true, name: "المؤسس" };
  if (raw.startsWith("user:")) {
    const name = raw.slice(5);
    return { isAuthenticated: true, isFounder: false, name };
  }
  return { isAuthenticated: false, isFounder: false, name: null };
}

function getSessionFromCookieHeader(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const [k, v] = pair.trim().split("=");
    if (k?.trim() === SESSION_COOKIE) return verifySession(decodeURIComponent(v?.trim() ?? ""));
  }
  return null;
}

// H2: in-memory rate limiter for login attempts (dependency-free).
// Max 10 FAILED attempts per IP per 15 minutes, then HTTP 429.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map<string, { count: number; resetAt: number }>();

function loginRateLimit(req: Request, res: Response): boolean {
  const ip = req.ip ?? req.socket?.remoteAddress ?? "unknown";
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (entry && entry.resetAt <= now) loginFailures.delete(ip);
  const current = loginFailures.get(ip);
  if (current && current.count >= LOGIN_MAX_FAILURES) {
    const retryAfter = Math.ceil((current.resetAt - now) / 1000);
    res.setHeader("Retry-After", String(retryAfter));
    res.status(429).json({ error: "محاولات تسجيل دخول كثيرة — حاول مرة أخرى لاحقًا" });
    return false;
  }
  return true;
}

function recordLoginFailure(req: { ip?: string; socket?: { remoteAddress?: string } }): void {
  const ip = req.ip ?? req.socket?.remoteAddress ?? "unknown";
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginFailures.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
  logger.warn({ ip }, "Failed login attempt");
}

function clearLoginFailures(req: { ip?: string; socket?: { remoteAddress?: string } }): void {
  const ip = req.ip ?? req.socket?.remoteAddress ?? "unknown";
  loginFailures.delete(ip);
}

router.get("/auth/me", async (req, res): Promise<void> => {
  const session = getSessionFromCookieHeader(req.headers.cookie);
  const base = parseSession(session);
  if (!base.isAuthenticated || base.isFounder || !base.name) {
    res.json(base);
    return;
  }
  // Named user — attach their permissions (passwords are never returned here;
  // getNamedPasswords is only used server-side to match the entry by name).
  const named = await getNamedPasswords();
  const entry = named.find(np => np.name === base.name);
  if (entry?.pagePermissions?.length) {
    res.json({ ...base, pagePermissions: entry.pagePermissions, startPage: entry.startPage ?? "/dashboard", role: entry.role ?? "user", outpatientRole: entry.outpatientRole });
  } else {
    // legacy format fallback
    res.json({
      ...base,
      canEdit: entry?.canEdit !== false,
      allowedPages: entry?.allowedPages ?? [],
      startPage: entry?.startPage ?? "/dashboard",
      role: entry?.role ?? "user",
      outpatientRole: entry?.outpatientRole,
    });
  }
});

router.post("/auth/founder-login", async (req, res): Promise<void> => {
  if (!loginRateLimit(req, res)) return;
  const parsed = FounderLoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { password } = parsed.data;
  const founderPassword = await getFounderPassword();

  // C4: no password configured anywhere → explicit error, never a default login.
  if (founderPassword === null) {
    logger.warn("Login attempted but no founder password is configured (no login_password setting and no FOUNDER_PASSWORD env var)");
    res.status(503).json({ error: "كلمة مرور الدخول غير مضبّطة — اضبط FOUNDER_PASSWORD أو كلمة مرور الدخول من الإعدادات" });
    return;
  }

  // Check main (founder) password (C5: hashed or legacy plaintext, re-hash on legacy)
  const founderCheck = await verifyPassword(password, founderPassword);
  if (founderCheck !== "mismatch") {
    if (founderCheck === "legacy") {
      // Re-hash the stored DB value (env-var passwords are not persisted).
      try {
        const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "login_password"));
        if (row?.value) await rehashStoredPassword("login_password", password);
      } catch { /* best effort only — login already succeeded */ }
    }
    // C1+H5: rotate the session — set a fresh SIGNED cookie at login.
    res.cookie(SESSION_COOKIE, signSession("founder"), sessionCookieOptions(req));
    clearLoginFailures(req);
    await logAction("تسجيل دخول", "auth", null, "المؤسس", null, "المؤسس");
    res.json({ isAuthenticated: true, isFounder: true, name: "المؤسس" });
    return;
  }

  // Check named passwords (C5: hashed or legacy plaintext, re-hash on legacy)
  const namedPasswords = await getNamedPasswords();
  for (const np of namedPasswords) {
    const check = await verifyPassword(password, np.password);
    if (check === "mismatch") continue;
    if (check === "legacy") await rehashNamedPassword(np.name, password);
    // C1+H5: rotate the session — set a fresh SIGNED cookie at login.
    res.cookie(SESSION_COOKIE, signSession(`user:${np.name}`), sessionCookieOptions(req));
    clearLoginFailures(req);
    await logAction("تسجيل دخول", "auth", null, np.name, null, np.name);
    res.json({ isAuthenticated: true, isFounder: false, name: np.name, startPage: np.startPage ?? "/dashboard" });
    return;
  }

  recordLoginFailure(req);
  res.status(401).json({ error: "كلمة المرور غير صحيحة" });
});

router.post("/auth/logout", async (req, res): Promise<void> => {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ success: true });
});

export default router;
