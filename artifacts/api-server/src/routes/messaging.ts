import { Router } from "express";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { logger } from "../lib/logger";
import { db, inboundMessagesTable, outpatientBookingRequestsTable, outpatientClinicsTable, settingsTable, waitingCasesTable } from "@workspace/db";
import { requireFounder, requirePageAccess } from "../middleware/auth";

// C3: messaging ACTIONS live on this router, mounted behind requireAuth in
// routes/index.ts. Webhook endpoints live on webhookRouter below, which stays
// public but verifies its own secrets (C7).
const router = Router();
const webhookRouter = Router();
export { router as messagingRouter, webhookRouter };
const setting = async (key: string) => (await db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, key)).limit(1))[0]?.value ?? "";
const clean = (value: unknown) => String(value ?? "—").trim() || "—";
const careLabel: Record<string, string> = { intensive_care_high: "عناية", intensive_care_medium: "عناية", picu: "عناية", incubator: "حضانة", internal: "داخلي" };

async function assessmentText(caseItem: any) {
  const template = await setting("ai_assessment_template");
  const values: Record<string, string> = {
    hospitalName: await setting("hospital_name") || "مستشفي الاطفال التخصصي بدمسنا",
    patientName: clean(caseItem.patientName), age: clean(caseItem.age), address: clean(caseItem.address), diagnosis: clean(caseItem.diagnosis), phone: clean(caseItem.parentPhone), nationalId: clean(caseItem.nationalId), careType: careLabel[caseItem.careType] ?? clean(caseItem.careType), transferSource: "عن طريق الأهل",
  };
  const fallback = `حالة تحت التقييم بمستشفي ${values.hospitalName}\n\nالاسم: ${values.patientName}\nالسن: ${values.age}\nالعنوان: ${values.address}\nالتشخيص: ${values.diagnosis}\nجهة التحويل: ${values.transferSource}\nرقم الهاتف: ${values.phone}\nالرقم القومي: ${values.nationalId}\nالعرض: ${values.careType}\n\nفي انتظار تقييم الأطباء وسنوافيكم\nولسيادتكم جزيل الشكر`;
  return Object.entries(values).reduce((text, [key, value]) => text.replaceAll(`{{${key}}}`, value), template || fallback);
}

// WhatsApp Cloud API cannot send to groups; messages go to individual
// numbers the founder lists in Settings (whatsapp_recipients, one per line
// or comma-separated). Meta's test number only delivers to up to 5 verified
// recipients; production numbers have tier-based daily unique-user limits.
// We cap the list at 10 numbers and send sequentially, succeeding if at
// least one delivery succeeds.
const WHATSAPP_MAX_RECIPIENTS = 10;

function normalizeWhatsAppNumber(raw: string): string | null {
  let digits = raw.replace(/[^\d]/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  // Egyptian local format 01xxxxxxxxx -> international 201xxxxxxxxx
  if (/^01\d{9}$/.test(digits)) digits = `20${digits.slice(1)}`;
  return /^\d{10,15}$/.test(digits) ? digits : null;
}

async function sendWhatsApp(text: string) {
  const enabled = await setting("whatsapp_enabled");
  const token = await setting("whatsapp_access_token");
  const phoneNumberId = await setting("whatsapp_phone_number_id");
  const recipientsRaw = await setting("whatsapp_recipients");
  const recipients = [...new Set(recipientsRaw.split(/[\n,;]+/).map(normalizeWhatsAppNumber).filter((n): n is string => Boolean(n)))].slice(0, WHATSAPP_MAX_RECIPIENTS);
  if (enabled !== "true" || !token || !phoneNumberId || recipients.length === 0) throw new Error("إعدادات WhatsApp غير مكتملة");
  const version = await setting("whatsapp_graph_version") || "v23.0";
  const sent: string[] = [];
  const failed: string[] = [];
  for (const to of recipients) {
    try {
      const response = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body: text } }) });
      if (!response.ok) throw new Error(`WhatsApp: ${await response.text()}`);
      await response.json().catch(() => ({}));
      sent.push(to);
    } catch (error: any) {
      failed.push(`${to}: ${String(error?.message ?? error).slice(0, 200)}`);
    }
  }
  if (sent.length === 0) throw new Error(failed[0] ?? "WhatsApp: فشل الإرسال");
  return { sent, failed };
}

async function sendTelegram(text: string) {
  const enabled = await setting("telegram_enabled");
  const token = await setting("telegram_bot_token");
  const chatId = await setting("telegram_chat_id");
  if (enabled !== "true" || !token || !chatId) throw new Error("إعدادات Telegram غير مكتملة");
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chatId, text }) });
  if (!response.ok) throw new Error(`Telegram: ${await response.text()}`);
  return response.json();
}

function extractBookingRequest(text: string, clinics: any[]) {
  const lower = text.toLocaleLowerCase();
  const clinic = clinics.find(c => lower.includes(String(c.name).toLocaleLowerCase()) || (c.specialty && lower.includes(String(c.specialty).toLocaleLowerCase())));
  const phone = text.match(/(?:01|\+?20\s?1)\d[\s-]?\d{8,}/)?.[0]?.replace(/[\s-]/g, "") ?? null;
  const age = text.match(/(?:العمر|السن)\s*[:：]?\s*(\d+)/)?.[1] ?? null;
  const name = text.match(/(?:الاسم|اسمي)\s*[:：]?\s*([^،,\n]+)/)?.[1]?.trim() ?? null;
  const extracted = { patientName: name, age, phone, clinicId: clinic?.id ?? null, clinicName: clinic?.name ?? null, serviceType: null, requestedDay: text.match(/(الأحد|الاثنين|الثلاثاء|الأربعاء|الخميس|الجمعة|السبت)/)?.[1] ?? null };
  const missingFields = Object.entries(extracted).filter(([key, value]) => ["patientName", "phone", "clinicId"].includes(key) && !value).map(([key]) => key);
  return { extracted, missingFields };
}

export async function sendAssessmentToConfiguredChannels(caseItem: any) {
  const text = await assessmentText(caseItem);
  const results: Record<string, unknown> = { text };
  try { results.whatsapp = await sendWhatsApp(text); } catch (error: any) { results.whatsappError = error.message; }
  try { results.telegram = await sendTelegram(text); } catch (error: any) { results.telegramError = error.message; }
  return results;
}

router.post("/waiting-cases/:id/assessment/send", requirePageAccess("/waiting-cases", "edit"), async (req, res) => {
  const id = Number(req.params.id);
  const [caseItem] = await db.select().from(waitingCasesTable).where(eq(waitingCasesTable.id, id));
  if (!caseItem) { res.status(404).json({ error: "الحالة غير موجودة" }); return; }
  const results = await sendAssessmentToConfiguredChannels(caseItem);
  if (!results.whatsapp && !results.telegram) { res.status(502).json({ error: "فشل الإرسال إلى القنوات", details: results }); return; }
  res.json(results);
});

const TELEGRAM_WEBHOOK_URL = "https://mcase-online.vercel.app/api/webhooks/telegram";

async function setSetting(key: string, value: string): Promise<void> {
  const existing = await db.select({ key: settingsTable.key }).from(settingsTable).where(eq(settingsTable.key, key)).limit(1);
  if (existing.length > 0) {
    await db.update(settingsTable).set({ value, updatedAt: new Date() }).where(eq(settingsTable.key, key));
  } else {
    await db.insert(settingsTable).values({ key, value });
  }
}

// Founder-only: register the Telegram webhook with one click. The bot token
// is read from settings and never returned; the webhook secret is generated
// and stored server-side when absent, and likewise never returned — it only
// travels to Telegram as secret_token so verifyTelegramSecret can check the
// X-Telegram-Bot-Api-Secret-Token header on incoming updates.
router.post("/messaging/telegram/register-webhook", requireFounder, async (req, res) => {
  const token = await setting("telegram_bot_token");
  if (!token) { res.status(400).json({ error: "أدخل Telegram Bot Token في الإعدادات أولًا ثم سجّل الويبهوك" }); return; }
  let secret = await setting("telegram_webhook_secret");
  if (!secret) {
    secret = randomBytes(32).toString("hex");
    await setSetting("telegram_webhook_secret", secret);
  }
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: TELEGRAM_WEBHOOK_URL, secret_token: secret }),
    });
    const data: any = await response.json().catch(() => ({}));
    // 200 even when Telegram rejects (ok:false + description) — the proxy call
    // itself succeeded and the UI shows Telegram's reason in a toast.
    res.json({ ok: Boolean(data?.ok), description: typeof data?.description === "string" ? data.description : "" });
  } catch (err) {
    // Never echo the raw error: it may embed the request URL (and the token).
    logger.warn({ err }, "Telegram setWebhook request failed");
    res.status(502).json({ ok: false, error: "تعذر الاتصال بتيليجرام لتسجيل الويبهوك — حاول مرة أخرى" });
  }
});

// Founder-only: current Telegram webhook status (no token/secret in response).
router.get("/messaging/telegram/webhook-info", requireFounder, async (req, res) => {
  const token = await setting("telegram_bot_token");
  if (!token) { res.status(400).json({ error: "Telegram Bot Token غير مضبوط بعد" }); return; }
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok || !data?.ok) {
      res.status(502).json({ error: "تعذر جلب حالة ويبهوك تيليجرام" });
      return;
    }
    const info = data.result ?? {};
    res.json({
      url: typeof info.url === "string" ? info.url : "",
      pending_update_count: typeof info.pending_update_count === "number" ? info.pending_update_count : 0,
      last_error_message: typeof info.last_error_message === "string" ? info.last_error_message : null,
    });
  } catch (err) {
    logger.warn({ err }, "Telegram getWebhookInfo request failed");
    res.status(502).json({ error: "تعذر الاتصال بتيليجرام — حاول مرة أخرى" });
  }
});

// Founder-only: send a test message to one configured channel so the founder
// can verify outbound delivery from Settings without sending a real case.
// Errors from Telegram/Graph are surfaced (they carry no token); network
// failures are reported generically because the Telegram request URL embeds
// the bot token.
// Inbound messages + extracted booking requests, founder (manager) only.
router.get("/messaging/inbound", requireFounder, async (_req, res) => {
  const messages = await db
    .select({
      id: inboundMessagesTable.id,
      channel: inboundMessagesTable.channel,
      senderId: inboundMessagesTable.senderId,
      senderName: inboundMessagesTable.senderName,
      body: inboundMessagesTable.body,
      status: inboundMessagesTable.status,
      createdAt: inboundMessagesTable.createdAt,
    })
    .from(inboundMessagesTable)
    .orderBy(desc(inboundMessagesTable.createdAt), desc(inboundMessagesTable.id))
    .limit(100);
  const bookingRequests = await db
    .select()
    .from(outpatientBookingRequestsTable)
    .orderBy(desc(outpatientBookingRequestsTable.createdAt), desc(outpatientBookingRequestsTable.id))
    .limit(100);
  res.json({ messages, bookingRequests });
});

// Meta does not deliver webhooks until the WhatsApp Business Account is
// subscribed to the app (POST /{waba}/subscribed_apps) — the dashboard UI
// does not do this for test numbers.
router.post("/messaging/whatsapp/subscribe-waba", requireFounder, async (_req, res) => {
  const token = (await setting("whatsapp_access_token")).trim();
  const wabaId = (await setting("whatsapp_business_account_id")).trim();
  if (!token || !wabaId) {
    res.status(400).json({ error: "أدخل WhatsApp Access Token وBusiness Account ID في الإعدادات واحفظ أولاً" });
    return;
  }
  const version = (await setting("whatsapp_graph_version")).trim() || "v23.0";
  try {
    const r = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(wabaId)}/subscribed_apps`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await r.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string } };
    if (!r.ok || data.success !== true) {
      res.status(502).json({ error: data.error?.message ?? "رفضت Meta ربط الحساب بالتطبيق" });
      return;
    }
    res.json({ ok: true });
  } catch {
    res.status(502).json({ error: "تعذر الاتصال بـ Meta" });
  }
});

router.post("/messaging/test-send", requireFounder, async (req, res) => {
  const channel = String(req.body?.channel ?? "");
  if (channel !== "telegram" && channel !== "whatsapp") {
    res.status(400).json({ error: "قناة غير معروفة — اختر telegram أو whatsapp" });
    return;
  }
  const hospitalName = await setting("hospital_name") || "مستشفي الاطفال التخصصي بدمسنا";
  const stamp = new Date().toLocaleString("ar-EG", { timeZone: "Africa/Cairo" });
  const text = `رسالة اختبار من نظام ${hospitalName} ✅\nتم إرسالها من صفحة الإعدادات للتأكد من عمل الربط.\n${stamp}`;
  try {
    if (channel === "telegram") await sendTelegram(text);
    else await sendWhatsApp(text);
    res.json({ ok: true, channel });
  } catch (err: any) {
    const message = String(err?.message ?? "");
    if (message.startsWith("إعدادات") || message.startsWith("Telegram:") || message.startsWith("WhatsApp:")) {
      res.status(502).json({ ok: false, error: message.slice(0, 500) });
    } else {
      logger.warn({ err }, "Test message send failed");
      res.status(502).json({ ok: false, error: "تعذر إرسال رسالة الاختبار — تحقق من الاتصال والإعدادات ثم حاول مرة أخرى" });
    }
  }
});

webhookRouter.get("/webhooks/whatsapp", async (req, res) => {
  const mode = String(req.query["hub.mode"] ?? "");
  const token = String(req.query["hub.verify_token"] ?? "");
  const challenge = String(req.query["hub.challenge"] ?? "");
  if (mode === "subscribe" && token && token === await setting("whatsapp_verify_token")) { res.status(200).send(challenge); return; }
  res.sendStatus(403);
});

// C7: timing-safe comparison for secrets / signatures (length-mismatch safe).
function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

const isProduction = process.env.NODE_ENV === "production";

/**
 * C7 (WhatsApp): verify X-Hub-Signature-256 (HMAC-SHA256 of the raw request
 * body, keyed by the stored WhatsApp app secret, settings key
 * "whatsapp_app_secret"). Fail CLOSED in production when no app secret is
 * configured; warn + allow in development only. The raw body is captured by
 * express.json's verify callback in app.ts; if it is unavailable (e.g. a
 * different body parser), fall back to the re-serialised JSON body.
 */
async function verifyWhatsAppSignature(req: any): Promise<boolean> {
  const appSecret = (await setting("whatsapp_app_secret")).trim();
  const signature = req.header("X-Hub-Signature-256") ?? "";
  if (!appSecret) {
    if (isProduction) {
      logger.warn("Rejecting WhatsApp webhook: no whatsapp_app_secret is configured (production fail-closed)");
      return false;
    }
    logger.warn("WhatsApp webhook accepted WITHOUT signature verification (dev only — no whatsapp_app_secret configured)");
    return true;
  }
  if (!signature.startsWith("sha256=")) return false;
  const rawBody: Buffer | undefined = (req as any).rawBody;
  const bodyBytes = rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), "utf8");
  const expected = `sha256=${createHmac("sha256", appSecret).update(bodyBytes).digest("hex")}`;
  const ok = timingSafeCompare(signature, expected);
  if (!ok) logger.warn({ secretLength: appSecret.length, hasRawBody: Boolean(rawBody) }, "WhatsApp webhook signature mismatch");
  return ok;
}

/**
 * C7 (Telegram): the webhook secret (settings key "telegram_webhook_secret")
 * must be configured in production — otherwise Telegram webhook POSTs are
 * rejected (fail closed). In development a missing secret only logs a warning.
 * When configured, the X-Telegram-Bot-Api-Secret-Token header must match.
 */
async function verifyTelegramSecret(req: any): Promise<boolean> {
  const secret = await setting("telegram_webhook_secret");
  if (!secret) {
    if (isProduction) {
      logger.warn("Rejecting Telegram webhook: no telegram_webhook_secret is configured (production fail-closed)");
      return false;
    }
    logger.warn("Telegram webhook accepted WITHOUT secret verification (dev only — no telegram_webhook_secret configured)");
    return true;
  }
  return timingSafeCompare(req.header("X-Telegram-Bot-Api-Secret-Token") ?? "", secret);
}

webhookRouter.post("/webhooks/whatsapp", async (req, res) => {
  if (!(await verifyWhatsAppSignature(req))) { res.sendStatus(401); return; }
  res.sendStatus(200);
  const payload = req.body ?? {};
  const messages = payload.entry?.flatMap((entry: any) => entry.changes ?? []).flatMap((change: any) => change.value?.messages ?? []) ?? [];
  for (const message of messages) {
    const body = message.text?.body ?? "";
    const [inbound] = await db.insert(inboundMessagesTable).values({ channel: "whatsapp", externalMessageId: message.id ?? null, senderId: message.from ?? "unknown", senderName: payload.entry?.[0]?.changes?.[0]?.value?.contacts?.[0]?.profile?.name ?? null, body, rawPayload: JSON.stringify(message), status: "processed" }).onConflictDoNothing().returning();
    const result = extractBookingRequest(body, await db.select().from(outpatientClinicsTable));
    await db.insert(outpatientBookingRequestsTable).values({ channel: "whatsapp", senderId: message.from ?? null, rawText: body, extractedJson: JSON.stringify(result.extracted), missingFieldsJson: JSON.stringify(result.missingFields), status: result.missingFields.length ? "needs_data" : "needs_review" });
    if (inbound) await db.update(inboundMessagesTable).set({ status: result.missingFields.length ? "needs_data" : "needs_review" }).where(eq(inboundMessagesTable.id, inbound.id));
  }
});

webhookRouter.post("/webhooks/telegram", async (req, res) => {
  if (!(await verifyTelegramSecret(req))) { res.sendStatus(401); return; }
  res.sendStatus(200);
  const message = req.body?.message;
  if (message) {
    const body = message.text ?? "";
    const [inbound] = await db.insert(inboundMessagesTable).values({ channel: "telegram", externalMessageId: String(req.body.update_id ?? ""), senderId: String(message.from?.id ?? "unknown"), senderName: message.from?.first_name ?? null, body, rawPayload: JSON.stringify(req.body), status: "processed" }).onConflictDoNothing().returning();
    const result = extractBookingRequest(body, await db.select().from(outpatientClinicsTable));
    await db.insert(outpatientBookingRequestsTable).values({ channel: "telegram", senderId: String(message.from?.id ?? "unknown"), rawText: body, extractedJson: JSON.stringify(result.extracted), missingFieldsJson: JSON.stringify(result.missingFields), status: result.missingFields.length ? "needs_data" : "needs_review" });
    if (inbound) await db.update(inboundMessagesTable).set({ status: result.missingFields.length ? "needs_data" : "needs_review" }).where(eq(inboundMessagesTable.id, inbound.id));
  }
});

export default router;
