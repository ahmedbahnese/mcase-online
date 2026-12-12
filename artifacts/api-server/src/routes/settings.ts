import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, settingsTable } from "@workspace/db";
import { requireFounder, getCurrentUserAccess } from "../middleware/auth";
import { hashPassword, isHashedPassword, verifyPassword } from "../lib/passwords";
import { logger } from "../lib/logger";

const router: IRouter = Router();

// C5: the settings password is checked against the SETTINGS_PASSWORD env var
// (legacy plaintext, compared timing-safely) OR a hashed value stored in the
// DB under key "settings_password" (set via POST /settings — always hashed on
// write). There is no hard-coded fallback password.
async function verifySettingsPassword(supplied: string | undefined): Promise<boolean> {
  if (!supplied) return false;
  const envPassword = process.env.SETTINGS_PASSWORD;
  if (envPassword) {
    const check = await verifyPassword(supplied, envPassword);
    if (check !== "mismatch") return true;
  }
  try {
    const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "settings_password"));
    if (row?.value) {
      const check = await verifyPassword(supplied, row.value);
      if (check !== "mismatch") return true;
    }
  } catch {}
  return false;
}

/** True when a settings password exists anywhere (env var or hashed DB row). */
async function isSettingsPasswordConfigured(): Promise<boolean> {
  if (process.env.SETTINGS_PASSWORD) return true;
  try {
    const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "settings_password"));
    return Boolean(row?.value);
  } catch {
    return false;
  }
}

// Get all settings (public keys only - no passwords returned)
router.get("/settings", async (req, res): Promise<void> => {
  const rows = await db.select().from(settingsTable);
  const map: Record<string, string | null> = {};
  const publicKeys = new Set(["hospital_name", "logo_base64", "theme_color", "watermark_enabled", "supervisors", "incident_signatories"]);
  const founderIntegrationKeys = new Set(["whatsapp_enabled", "whatsapp_phone_number_id", "whatsapp_business_account_id", "whatsapp_group_id", "whatsapp_recipients", "telegram_enabled", "telegram_chat_id", "ai_assessment_template", "ai_assistant_enabled", "staff_whatsapp_numbers", "staff_telegram_ids"]);
  const isFounder = (await getCurrentUserAccess(req.headers.cookie)).isFounder;
  for (const row of rows) {
    // C5: named_passwords (password hashes / legacy plaintext) is NEVER returned
    // by GET /settings — not even to the founder. The Settings page's named-user
    // editor (artifacts/bsch/src/pages/settings.tsx) must be rewired to a
    // dedicated endpoint that returns names/permissions without passwords
    // before it can edit named users again; until then it will load an empty
    // list and MUST NOT save (see the empty-overwrite guard below).
    if (publicKeys.has(row.key) || (isFounder && founderIntegrationKeys.has(row.key))) {
      map[row.key] = row.value;
    }
  }
  res.json(map);
});

// Named users for the Settings editor (founder only). Passwords/hashes are
// NEVER returned — the editor sends an empty password for existing users and
// the POST /settings named_passwords merge below keeps the stored hash.
router.get("/settings/named-users", requireFounder, async (req, res): Promise<void> => {
  let list: Array<Record<string, unknown>> = [];
  try {
    const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "named_passwords"));
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch {}
  res.json(list.map((entry) => {
    const { password: _password, ...rest } = entry ?? {};
    return rest;
  }));
});

// Update a setting (requires settings password)
router.post("/settings", requireFounder, async (req, res): Promise<void> => {
  const { password, key, value } = req.body as { password?: string; key?: string; value?: string };

  if (!key || value === undefined) {
    res.status(400).json({ error: "key و value مطلوبان" });
    return;
  }

  // Verify password for sensitive operations
  // C5: named_passwords is sensitive — changing it requires the settings password.
  const sensitiveKeys = ["hospital_name", "logo_base64", "theme", "login_password", "settings_password", "admin_users", "named_passwords", "whatsapp_verify_token", "whatsapp_access_token", "whatsapp_app_secret", "telegram_bot_token", "telegram_webhook_secret", "gemini_api_key"];
  if (sensitiveKeys.includes(key)) {
    // Bootstrap exception: if NO settings password is configured anywhere
    // (no env var, no stored row), there is nothing to verify against — the
    // founder session (requireFounder) is the only gate, and the write is
    // allowed so a first settings password can be set at all. Once one is
    // configured, every sensitive write requires it. This is logged loudly.
    if (await isSettingsPasswordConfigured()) {
      if (!(await verifySettingsPassword(password))) {
        res.status(401).json({ error: "كلمة مرور الإعدادات غير صحيحة" });
        return;
      }
    } else {
      logger.warn({ key }, "Sensitive setting changed with NO settings password configured — set SETTINGS_PASSWORD / settings_password now");
    }
  }

  let storedValue = value;

  // Tokens/secrets pasted from provider dashboards often carry stray
  // whitespace/newlines that silently break signature checks — trim them.
  if (["whatsapp_verify_token", "whatsapp_access_token", "whatsapp_app_secret", "telegram_bot_token", "telegram_webhook_secret", "gemini_api_key"].includes(key)) {
    storedValue = value.trim();
  }

  // C5: passwords are stored HASHED (scrypt), never plaintext.
  if (key === "login_password" || key === "settings_password") {
    storedValue = isHashedPassword(value) ? value : await hashPassword(value);
  } else if (key === "named_passwords") {
    let list: Array<{ name: string; password: string; [k: string]: unknown }>;
    try {
      list = JSON.parse(value);
      if (!Array.isArray(list)) throw new Error("not an array");
    } catch {
      res.status(400).json({ error: "named_passwords يجب أن تكون مصفوفة JSON" });
      return;
    }
    // Guard against the old Settings UI wiping all named users: it now loads
    // an empty list (passwords are no longer returned by GET /settings), so an
    // empty-array save over a non-empty stored list is rejected unless the
    // caller explicitly confirms with confirmEmpty=true.
    const [existing] = await db.select().from(settingsTable).where(eq(settingsTable.key, key));
    let existingList: Array<{ name?: string; password?: string }> = [];
    try {
      const parsedExisting = existing?.value ? JSON.parse(existing.value) : [];
      if (Array.isArray(parsedExisting)) existingList = parsedExisting;
    } catch { existingList = []; }
    if (list.length === 0 && existingList.length > 0 && (req.body as { confirmEmpty?: boolean }).confirmEmpty !== true) {
      res.status(400).json({ error: "رفض مسح كل المستخدمين المسمّين دفعة واحدة — أعد المحاولة مع confirmEmpty=true للتأكيد" });
      return;
    }
    // Merge: the editor no longer receives passwords, so an entry with an
    // empty/missing password keeps the stored password/hash for the same
    // name. A brand-new (or renamed) user must arrive with a password.
    const existingByName = new Map(existingList.map(e => [e?.name, e?.password]));
    for (const entry of list) {
      if (typeof entry?.password === "string" && entry.password) {
        if (!isHashedPassword(entry.password)) {
          entry.password = await hashPassword(entry.password);
        }
      } else if (existingByName.has(entry?.name)) {
        entry.password = existingByName.get(entry.name) ?? "";
      } else {
        res.status(400).json({ error: `كلمة المرور مطلوبة للمستخدم الجديد "${entry?.name ?? ""}"` });
        return;
      }
    }
    storedValue = JSON.stringify(list);
  }

  const existing = await db.select().from(settingsTable).where(eq(settingsTable.key, key));
  if (existing.length > 0) {
    await db.update(settingsTable).set({ value: storedValue, updatedAt: new Date() }).where(eq(settingsTable.key, key));
  } else {
    await db.insert(settingsTable).values({ key, value: storedValue });
  }

  logger.info({ key }, "Setting updated");
  res.json({ success: true });
});

// Verify settings password. On failure, `configured` tells the UI whether a
// settings password exists at all: false → offer first-time setup (the
// bootstrap exception in POST /settings) instead of a dead-end lockout.
router.post("/settings/verify-password", requireFounder, async (req, res): Promise<void> => {
  const { password } = req.body as { password?: string };
  if (await verifySettingsPassword(password)) {
    res.json({ valid: true, configured: true });
  } else {
    res.status(401).json({ valid: false, configured: await isSettingsPasswordConfigured(), error: "كلمة المرور غير صحيحة" });
  }
});

export default router;
