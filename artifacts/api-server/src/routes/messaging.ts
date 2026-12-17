import { Router } from "express";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, ilike, ne, or } from "drizzle-orm";
import { logger } from "../lib/logger";
import { db, auditLogsTable, departmentsTable, inboundMessagesTable, medicalCasesTable, serviceRequestsTable, settingsTable, waitingCasesTable } from "@workspace/db";
import { ensureServiceRequestsTable, SERVICE_TYPE_AR, SERVICE_STATUS_AR } from "../lib/service-requests";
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

/**
 * Fire-and-forget event notification to the Telegram group and WhatsApp
 * recipients (respecting each channel's enabled toggle). Failures are
 * logged only — never break the request that triggered the event.
 */
export function notifyEvent(text: string): void {
  void (async () => {
    if ((await setting("telegram_enabled")) === "true") {
      try { await sendTelegram(text); } catch (err) { logger.warn({ err }, "Event notification (Telegram) failed"); }
    }
    if ((await setting("whatsapp_enabled")) === "true") {
      try { await sendWhatsApp(text); } catch (err) { logger.warn({ err }, "Event notification (WhatsApp) failed"); }
    }
  })().catch((err) => logger.warn({ err }, "Event notification failed"));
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
// Inbound messages, founder (manager) only.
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
  res.json({ messages });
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

// ─── AI staff chat assistant (manager / booking officer only) ──────────────
// Allowlisted staff chat with the bot on WhatsApp/Telegram and can request
// anything the site does: reports/queries execute immediately and the result
// is sent back in the same chat; mutations need a summary + explicit
// confirmation message first. Non-staff messages are recorded, never answered.
type StaffActionType =
  | "occupancy_report" | "daily_summary" | "list_emergency_cases"
  | "list_department_cases" | "search_patient" | "recent_discharges" | "list_departments"
  | "add_emergency_case" | "add_inpatient_case" | "transfer_case"
  | "discharge_case" | "edit_case" | "delete_waiting_case"
  | "create_service_request" | "list_service_requests" | "update_service_request_status";
const READ_ACTIONS: StaffActionType[] = ["occupancy_report", "daily_summary", "list_emergency_cases", "list_department_cases", "search_patient", "recent_discharges", "list_departments", "list_service_requests"];
const ALL_ACTIONS: StaffActionType[] = [...READ_ACTIONS, "add_emergency_case", "add_inpatient_case", "transfer_case", "discharge_case", "edit_case", "delete_waiting_case", "create_service_request", "update_service_request_status"];
interface PendingAction { type: StaffActionType; fields: Record<string, string> }
interface StaffChatState { history: { role: string; text: string }[]; pendingAction: PendingAction | null; updatedAt: string }

const CARE_TYPES = ["intensive_care_high", "intensive_care_medium", "picu", "incubator", "internal"];
const DISCHARGE_REASONS = ["improved", "request", "transferred", "death", "internal_transfer", "unauthorized"];
const CONFIRM_RE = /^(نعم|ايوه|أيوه|اه|آه|نفذ|نفّذ|أكد|اكد|تمام نفذ|موافق|ok|yes)[\s.!،]*$/i;
const CANCEL_RE = /^(لا|لأ|الغي|ألغي|إلغاء|الغاء|cancel)[\s.!،]*$/i;
const PENDING_TTL_MS = 30 * 60 * 1000;
const STATUS_AR: Record<string, string> = { active: "نشطة", recovering: "تحسن", critical: "حرجة", discharged: "خرجت", waiting: "في الانتظار", admitted: "تم الدخول", cancelled: "ملغاة" };
const REASON_AR: Record<string, string> = { improved: "تحسن", request: "بناء على طلب الأهل", transferred: "تحويل خارجي", death: "وفاة", internal_transfer: "تحويل داخلي", unauthorized: "خروج دون إذن" };

async function sendWhatsAppTo(to: string, text: string) {
  const token = await setting("whatsapp_access_token");
  const phoneNumberId = await setting("whatsapp_phone_number_id");
  if (!token || !phoneNumberId) throw new Error("إعدادات WhatsApp غير مكتملة");
  const version = await setting("whatsapp_graph_version") || "v23.0";
  const response = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body: text } }) });
  if (!response.ok) throw new Error(`WhatsApp: ${await response.text()}`);
}

async function sendTelegramTo(chatId: string, text: string) {
  const token = await setting("telegram_bot_token");
  if (!token) throw new Error("إعدادات Telegram غير مكتملة");
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chatId, text }) });
  if (!response.ok) throw new Error(`Telegram: ${await response.text()}`);
}

async function loadStaffChat(key: string): Promise<StaffChatState> {
  try {
    const raw = await setting(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.history)) {
        const state = parsed as StaffChatState;
        if (state.pendingAction && Date.now() - new Date(state.updatedAt).getTime() > PENDING_TTL_MS) state.pendingAction = null;
        return state;
      }
    }
  } catch {}
  return { history: [], pendingAction: null, updatedAt: new Date().toISOString() };
}

async function auditStaff(action: string, entityType: string, entityId: number | null, entityName: string, details: unknown, senderLabel: string) {
  await db.insert(auditLogsTable).values({ action, entityType, entityId, entityName, details: JSON.stringify(details ?? {}), performedBy: `مساعد ذكاء اصطناعي - ${senderLabel}` });
}

async function findDepartment(nameRaw: string) {
  const departments = await db.select().from(departmentsTable);
  const name = String(nameRaw ?? "").trim();
  const dept = departments.find(d => d.name.trim() === name)
    ?? departments.find(d => name && (d.name.includes(name) || name.includes(d.name)));
  return { dept, departments };
}

/** Resolve an inpatient case by id or unique active patient name. */
async function resolveCase(f: Record<string, string>) {
  const id = parseInt(String(f.caseId ?? ""), 10);
  if (Number.isFinite(id) && id > 0) {
    const [row] = await db.select().from(medicalCasesTable).where(eq(medicalCasesTable.id, id));
    if (!row) throw new Error(`لا توجد حالة برقم ${id}`);
    return row;
  }
  const name = String(f.patientName ?? "").trim();
  if (!name) throw new Error("حدد اسم المريض أو رقم الحالة");
  const rows = await db.select().from(medicalCasesTable)
    .where(and(ilike(medicalCasesTable.patientName, `%${name}%`), ne(medicalCasesTable.status, "discharged")));
  if (rows.length === 0) throw new Error(`لا توجد حالة نشطة باسم «${name}»`);
  if (rows.length > 1) throw new Error(`يوجد ${rows.length} حالات مطابقة: ${rows.map(r => `${r.patientName} (رقم ${r.id})`).join("، ")} — حدد رقم الحالة`);
  return rows[0];
}

async function resolveWaitingCase(f: Record<string, string>) {
  const id = parseInt(String(f.caseId ?? ""), 10);
  if (Number.isFinite(id) && id > 0) {
    const [row] = await db.select().from(waitingCasesTable).where(eq(waitingCasesTable.id, id));
    if (!row) throw new Error(`لا توجد حالة طوارئ برقم ${id}`);
    return row;
  }
  const name = String(f.patientName ?? "").trim();
  if (!name) throw new Error("حدد اسم المريض أو رقم حالة الطوارئ");
  const rows = await db.select().from(waitingCasesTable)
    .where(and(ilike(waitingCasesTable.patientName, `%${name}%`), eq(waitingCasesTable.status, "waiting")));
  if (rows.length === 0) throw new Error(`لا توجد حالة في الطوارئ باسم «${name}»`);
  if (rows.length > 1) throw new Error(`يوجد ${rows.length} حالات مطابقة: ${rows.map(r => `${r.patientName} (رقم ${r.id})`).join("، ")} — حدد رقم الحالة`);
  return rows[0];
}

const cairoDay = (d: Date | null | undefined) => d ? d.toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "";
const fmtDate = (d: Date | null | undefined) => d ? d.toLocaleDateString("ar-EG", { timeZone: "Africa/Cairo" }) : "—";

const SERVICE_TYPE_FROM_AR: Record<string, string> = { pharmacy: "pharmacy", radiology: "radiology", lab: "lab", "الصيدلية": "pharmacy", "صيدلية": "pharmacy", "الأشعة": "radiology", "اشعة": "radiology", "أشعة": "radiology", "المعمل": "lab", "معمل": "lab", "المختبر": "lab" };
const serviceTypeOf = (raw: unknown) => SERVICE_TYPE_FROM_AR[String(raw ?? "").trim()] ?? null;

/** Resolve a service request by id, or unique open (pending/in_progress)
 *  match on title + patient name. */
async function resolveServiceRequest(f: Record<string, string>) {
  await ensureServiceRequestsTable();
  const id = parseInt(String(f.requestId ?? f.id ?? ""), 10);
  if (Number.isFinite(id) && id > 0) {
    const [row] = await db.select().from(serviceRequestsTable).where(eq(serviceRequestsTable.id, id));
    if (!row) throw new Error(`لا يوجد طلب برقم ${id}`);
    return row;
  }
  const title = String(f.title ?? "").trim();
  const patientName = String(f.patientName ?? "").trim();
  if (!title && !patientName) throw new Error("حدد رقم الطلب أو اسم الفحص واسم المريض");
  const conditions = [or(eq(serviceRequestsTable.status, "pending"), eq(serviceRequestsTable.status, "in_progress"))];
  const type = serviceTypeOf(f.serviceType ?? f.type);
  if (type) conditions.push(eq(serviceRequestsTable.type, type));
  if (title) conditions.push(ilike(serviceRequestsTable.title, `%${title}%`));
  if (patientName) conditions.push(ilike(serviceRequestsTable.patientName, `%${patientName}%`));
  const rows = await db.select().from(serviceRequestsTable).where(and(...conditions)).limit(10);
  if (rows.length === 0) throw new Error("لا يوجد طلب مفتوح مطابق");
  if (rows.length > 1) throw new Error(`يوجد ${rows.length} طلبات مطابقة: ${rows.map(r => `${SERVICE_TYPE_AR[r.type]}: ${r.title} — ${r.patientName} (رقم ${r.id})`).join("، ")} — حدد رقم الطلب`);
  return rows[0];
}

async function runReadAction(action: PendingAction): Promise<string> {
  const f = action.fields ?? {};
  if (action.type === "list_departments" || action.type === "occupancy_report") {
    const departments = await db.select().from(departmentsTable);
    const active = await db.select({ departmentId: medicalCasesTable.departmentId, status: medicalCasesTable.status }).from(medicalCasesTable).where(ne(medicalCasesTable.status, "discharged"));
    const waiting = await db.select({ id: waitingCasesTable.id }).from(waitingCasesTable).where(eq(waitingCasesTable.status, "waiting"));
    const counts = new Map<number, number>();
    for (const c of active) counts.set(c.departmentId, (counts.get(c.departmentId) ?? 0) + 1);
    const lines = departments.map(d => {
      const n = counts.get(d.id) ?? 0;
      const pct = d.capacity > 0 ? Math.round((n / d.capacity) * 100) : 0;
      return `• ${d.name}: ${n} من ${d.capacity} سرير (${pct}٪) — متاح ${Math.max(d.capacity - n, 0)}`;
    });
    return `📊 بيان الإشغال\n${lines.join("\n") || "لا توجد أقسام مسجلة"}\n• قسم الطوارئ: ${waiting.length} حالة في الانتظار`;
  }
  if (action.type === "daily_summary") {
    const today = cairoDay(new Date());
    const cases = await db.select({ admissionDate: medicalCasesTable.admissionDate, dischargeDate: medicalCasesTable.dischargeDate, status: medicalCasesTable.status }).from(medicalCasesTable);
    const waiting = await db.select({ createdAt: waitingCasesTable.createdAt, status: waitingCasesTable.status }).from(waitingCasesTable);
    const admissions = cases.filter(c => cairoDay(c.admissionDate) === today).length;
    const discharges = cases.filter(c => c.status === "discharged" && cairoDay(c.dischargeDate) === today).length;
    const active = cases.filter(c => c.status !== "discharged").length;
    const emergencyToday = waiting.filter(w => cairoDay(w.createdAt) === today).length;
    const emergencyWaiting = waiting.filter(w => w.status === "waiting").length;
    return `🗓️ ملخص اليوم (${fmtDate(new Date())})\n• دخول جديد: ${admissions}\n• خروج: ${discharges}\n• حالات نشطة بالأقسام: ${active}\n• حالات طوارئ وصلت اليوم: ${emergencyToday}\n• في انتظار الطوارئ الآن: ${emergencyWaiting}`;
  }
  if (action.type === "list_emergency_cases") {
    const rows = await db.select().from(waitingCasesTable).where(eq(waitingCasesTable.status, "waiting")).orderBy(desc(waitingCasesTable.createdAt)).limit(30);
    if (!rows.length) return "قسم الطوارئ: لا توجد حالات في الانتظار حاليًا.";
    return `🚑 حالات قسم الطوارئ (${rows.length})\n${rows.map((r, i) => `${i + 1}. ${r.patientName}${r.age ? ` — السن ${r.age}` : ""}${r.diagnosis ? ` — ${r.diagnosis}` : ""} (رقم ${r.id})`).join("\n")}`;
  }
  if (action.type === "list_department_cases") {
    const { dept, departments } = await findDepartment(f.departmentName);
    if (!dept) throw new Error(`القسم غير محدد أو غير موجود. الأقسام: ${departments.map(d => d.name).join("، ")}`);
    const rows = await db.select().from(medicalCasesTable)
      .where(and(eq(medicalCasesTable.departmentId, dept.id), ne(medicalCasesTable.status, "discharged")))
      .orderBy(desc(medicalCasesTable.admissionDate)).limit(50);
    if (!rows.length) return `قسم ${dept.name}: لا توجد حالات نشطة حاليًا (السعة ${dept.capacity}).`;
    return `🏥 حالات قسم ${dept.name} (${rows.length} من ${dept.capacity})\n${rows.map((r, i) => `${i + 1}. ${r.patientName}${r.age ? ` — السن ${r.age}` : ""}${r.diagnosis ? ` — ${r.diagnosis}` : ""} — ${STATUS_AR[r.status] ?? r.status} (رقم ${r.id})`).join("\n")}`;
  }
  if (action.type === "search_patient") {
    const q = String(f.query ?? f.patientName ?? f.fileNumber ?? "").trim();
    if (!q) throw new Error("حدد اسم المريض أو رقم الملف للبحث");
    const departments = await db.select().from(departmentsTable);
    const deptName = new Map(departments.map(d => [d.id, d.name]));
    const rows = await db.select().from(medicalCasesTable)
      .where(or(ilike(medicalCasesTable.patientName, `%${q}%`), eq(medicalCasesTable.fileNumber, q)))
      .orderBy(desc(medicalCasesTable.createdAt)).limit(10);
    const waiting = await db.select().from(waitingCasesTable)
      .where(or(ilike(waitingCasesTable.patientName, `%${q}%`), eq(waitingCasesTable.fileNumber, q)))
      .orderBy(desc(waitingCasesTable.createdAt)).limit(10);
    if (!rows.length && !waiting.length) return `لا توجد نتائج عن «${q}».`;
    const parts: string[] = [`🔎 نتائج البحث عن «${q}»`];
    for (const r of rows) parts.push(`• ${r.patientName} — قسم ${deptName.get(r.departmentId) ?? "غير محدد"} — ${STATUS_AR[r.status] ?? r.status}${r.diagnosis ? ` — ${r.diagnosis}` : ""}${r.fileNumber ? ` — ملف ${r.fileNumber}` : ""} — دخول ${fmtDate(r.admissionDate)} (رقم ${r.id})`);
    for (const r of waiting) parts.push(`• ${r.patientName} — قسم الطوارئ — ${STATUS_AR[r.status] ?? r.status}${r.diagnosis ? ` — ${r.diagnosis}` : ""} (رقم ${r.id})`);
    return parts.join("\n");
  }
  if (action.type === "recent_discharges") {
    const departments = await db.select().from(departmentsTable);
    const deptName = new Map(departments.map(d => [d.id, d.name]));
    const rows = await db.select().from(medicalCasesTable)
      .where(eq(medicalCasesTable.status, "discharged"))
      .orderBy(desc(medicalCasesTable.dischargeDate)).limit(20);
    if (!rows.length) return "لا توجد حالات خروج مسجلة.";
    return `📤 آخر حالات الخروج (${rows.length})\n${rows.map((r, i) => `${i + 1}. ${r.patientName} — قسم ${deptName.get(r.departmentId) ?? "غير محدد"} — خرج ${fmtDate(r.dischargeDate)} — السبب: ${REASON_AR[r.dischargeReason ?? ""] ?? r.dischargeReason ?? "غير محدد"}`).join("\n")}`;
  }
  if (action.type === "list_service_requests") {
    await ensureServiceRequestsTable();
    const conditions = [];
    const type = serviceTypeOf(f.serviceType ?? f.type);
    if (type) conditions.push(eq(serviceRequestsTable.type, type));
    const statusRaw = String(f.status ?? "").trim();
    const status = ["pending", "in_progress", "done", "cancelled"].includes(statusRaw) ? statusRaw
      : /معلق|معلقة|منتظر/.test(statusRaw) ? "pending"
      : /تنفيذ|جار/.test(statusRaw) ? "in_progress"
      : /تم|منجز|خلص/.test(statusRaw) ? "done" : null;
    if (status) conditions.push(eq(serviceRequestsTable.status, status));
    const patientName = String(f.patientName ?? "").trim();
    if (patientName) conditions.push(ilike(serviceRequestsTable.patientName, `%${patientName}%`));
    const rows = await db.select().from(serviceRequestsTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(serviceRequestsTable.createdAt), desc(serviceRequestsTable.id)).limit(30);
    const scope = `${type ? `طلبات ${SERVICE_TYPE_AR[type]}` : "طلبات الصيدلية والأشعة والمعمل"}${status ? ` (${SERVICE_STATUS_AR[status]})` : ""}`;
    if (!rows.length) return `${scope}: لا توجد طلبات.`;
    return `🧾 ${scope} (${rows.length})\n${rows.map((r, i) => `${i + 1}. [${SERVICE_TYPE_AR[r.type]}] ${r.title} — ${r.patientName} — ${SERVICE_STATUS_AR[r.status] ?? r.status}${r.result ? ` — النتيجة: ${r.result}` : ""} (رقم ${r.id})`).join("\n")}`;
  }
  throw new Error("إجراء غير مدعوم");
}

const normalizeName = (n: string) => n.trim().replace(/\s+/g, " ").toLocaleLowerCase();

/** Same duplicate rule as the UI: exact normalized name among waiting
 *  emergency cases or non-discharged inpatient cases. */
async function assertNoDuplicate(patientName: string): Promise<void> {
  const target = normalizeName(patientName);
  const waiting = await db.select({ patientName: waitingCasesTable.patientName, section: waitingCasesTable.section })
    .from(waitingCasesTable).where(eq(waitingCasesTable.status, "waiting"));
  const dupWaiting = waiting.find(c => normalizeName(c.patientName) === target);
  if (dupWaiting) throw new Error(`يوجد حالة بنفس الاسم: ${dupWaiting.patientName} — مكانها: قسم الطوارئ (${dupWaiting.section === "servo" ? "السيرفو" : "الاستقبال"})`);
  const cases = await db.select({ patientName: medicalCasesTable.patientName, departmentId: medicalCasesTable.departmentId })
    .from(medicalCasesTable).where(ne(medicalCasesTable.status, "discharged"));
  const dupCase = cases.find(c => normalizeName(c.patientName) === target);
  if (dupCase) {
    const [dept] = await db.select({ name: departmentsTable.name }).from(departmentsTable).where(eq(departmentsTable.id, dupCase.departmentId));
    throw new Error(`يوجد حالة بنفس الاسم: ${dupCase.patientName} — مكانها: ${dept?.name ?? "أحد الأقسام"}`);
  }
}

async function executeMutation(action: PendingAction, senderLabel: string): Promise<string> {
  const f = action.fields ?? {};
  const patientName = String(f.patientName ?? "").trim();
  if (action.type === "add_emergency_case") {
    if (!patientName) throw new Error("اسم المريض مطلوب للتنفيذ");
    await assertNoDuplicate(patientName);
    const careType = CARE_TYPES.includes(f.careType) ? f.careType : "internal";
    const [row] = await db.insert(waitingCasesTable).values({
      patientName, age: f.age || null, diagnosis: f.diagnosis || null,
      parentPhone: f.parentPhone || null, nationalId: f.nationalId || null,
      address: f.address || null, notes: f.notes || null,
      careType: careType as any, section: "reception", status: "waiting",
    }).returning({ id: waitingCasesTable.id });
    await auditStaff("إضافة لقسم الطوارئ", "waiting_case", row.id, patientName, f, senderLabel);
    return `تمت إضافة حالة «${patientName}» إلى قسم الطوارئ بنجاح ✅ (رقم الحالة ${row.id})`;
  }
  if (action.type === "add_inpatient_case") {
    if (!patientName) throw new Error("اسم المريض مطلوب للتنفيذ");
    await assertNoDuplicate(patientName);
    const { dept, departments } = await findDepartment(f.departmentName);
    if (!dept) throw new Error(`القسم «${f.departmentName || "غير محدد"}» غير موجود. الأقسام المتاحة: ${departments.map(d => d.name).join("، ")}`);
    const caseType = CARE_TYPES.includes(f.careType) ? f.careType
      : CARE_TYPES.includes(dept.departmentType) ? dept.departmentType : "internal";
    const [row] = await db.insert(medicalCasesTable).values({
      patientName, departmentId: dept.id, age: f.age || null, diagnosis: f.diagnosis || null,
      parentPhone: f.parentPhone || null, nationalId: f.nationalId || null, notes: f.notes || null,
      caseType: caseType as any, status: "active",
    }).returning({ id: medicalCasesTable.id });
    await auditStaff("إضافة حالة", "medical_case", row.id, patientName, { ...f, departmentName: dept.name }, senderLabel);
    return `تم حجز دخول «${patientName}» في قسم ${dept.name} بنجاح ✅ (رقم الحالة ${row.id})`;
  }
  if (action.type === "transfer_case") {
    const row = await resolveCase(f);
    const { dept, departments } = await findDepartment(f.departmentName);
    if (!dept) throw new Error(`القسم المستهدف غير موجود. الأقسام المتاحة: ${departments.map(d => d.name).join("، ")}`);
    const from = departments.find(d => d.id === row.departmentId)?.name ?? "قسمه الحالي";
    await db.update(medicalCasesTable).set({ departmentId: dept.id, updatedAt: new Date() }).where(eq(medicalCasesTable.id, row.id));
    await auditStaff("تعديل حالة", "medical_case", row.id, row.patientName, { transferFrom: from, transferTo: dept.name }, senderLabel);
    return `تم نقل «${row.patientName}» من ${from} إلى قسم ${dept.name} ✅`;
  }
  if (action.type === "discharge_case") {
    const row = await resolveCase(f);
    const reason = DISCHARGE_REASONS.includes(f.dischargeReason) ? f.dischargeReason : null;
    if (!reason) throw new Error("سبب الخروج مطلوب: تحسن، بناء على طلب الأهل، تحويل خارجي، تحويل داخلي، أو وفاة");
    await db.update(medicalCasesTable).set({ status: "discharged", dischargeReason: reason, dischargeDate: new Date(), transferDestination: f.transferDestination || null, updatedAt: new Date() }).where(eq(medicalCasesTable.id, row.id));
    await auditStaff("تسجيل خروج", "medical_case", row.id, row.patientName, { dischargeReason: reason }, senderLabel);
    return `تم تسجيل خروج «${row.patientName}» ✅ — السبب: ${REASON_AR[reason]}`;
  }
  if (action.type === "edit_case") {
    const row = await resolveCase(f);
    const editable = ["diagnosis", "parentPhone", "notes", "age", "symptoms", "treatment", "parentName", "nationalId", "fileNumber"] as const;
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    for (const field of editable) if (f[field] !== undefined && String(f[field]).trim() !== "") updates[field] = String(f[field]).trim();
    if (Object.keys(updates).length === 1) throw new Error("لا توجد تعديلات محددة للحالة");
    await db.update(medicalCasesTable).set(updates as any).where(eq(medicalCasesTable.id, row.id));
    await auditStaff("تعديل حالة", "medical_case", row.id, row.patientName, updates, senderLabel);
    return `تم تعديل بيانات «${row.patientName}» ✅`;
  }
  if (action.type === "delete_waiting_case") {
    const row = await resolveWaitingCase(f);
    await db.delete(waitingCasesTable).where(eq(waitingCasesTable.id, row.id));
    await auditStaff("حذف حالة طوارئ", "waiting_case", row.id, row.patientName, f, senderLabel);
    return `تم حذف حالة «${row.patientName}» من قسم الطوارئ ✅`;
  }
  if (action.type === "create_service_request") {
    const type = serviceTypeOf(f.serviceType ?? f.type);
    if (!type) throw new Error("حدد نوع الطلب: صيدلية أو أشعة أو معمل");
    const title = String(f.title ?? "").trim();
    if (!title) throw new Error("اسم الدواء أو الفحص أو التحليل مطلوب");
    await ensureServiceRequestsTable();
    // Link to an active inpatient or waiting emergency case by name when possible.
    let caseId: number | null = null;
    let waitingCaseId: number | null = null;
    let linkedName = patientName;
    if (patientName) {
      const inpatients = await db.select().from(medicalCasesTable)
        .where(and(ilike(medicalCasesTable.patientName, `%${patientName}%`), ne(medicalCasesTable.status, "discharged")));
      if (inpatients.length === 1) { caseId = inpatients[0].id; linkedName = inpatients[0].patientName; }
      else if (inpatients.length === 0) {
        const waiting = await db.select().from(waitingCasesTable)
          .where(and(ilike(waitingCasesTable.patientName, `%${patientName}%`), eq(waitingCasesTable.status, "waiting")));
        if (waiting.length === 1) { waitingCaseId = waiting[0].id; linkedName = waiting[0].patientName; }
      }
    }
    if (!linkedName) throw new Error("اسم المريض مطلوب لطلب الخدمة");
    const [row] = await db.insert(serviceRequestsTable).values({
      type, caseId, waitingCaseId, patientName: linkedName, title,
      details: f.details || null, status: "pending",
      requestedBy: `مساعد ذكاء اصطناعي - ${senderLabel}`,
    }).returning({ id: serviceRequestsTable.id });
    await auditStaff(`طلب ${SERVICE_TYPE_AR[type]}`, "service_request", row.id, linkedName, f, senderLabel);
    return `تم إنشاء طلب ${SERVICE_TYPE_AR[type]}: «${title}» للمريض ${linkedName} ✅ (رقم الطلب ${row.id} — معلّق)`;
  }
  if (action.type === "update_service_request_status") {
    const row = await resolveServiceRequest(f);
    const statusRaw = String(f.status ?? "").trim();
    const status = ["pending", "in_progress", "done", "cancelled"].includes(statusRaw) ? statusRaw
      : /بدء|تنفيذ|جار/.test(statusRaw) ? "in_progress"
      : /تم|إتمام|اتمام|خلص|نتيجة/.test(statusRaw) ? "done"
      : /إلغاء|الغاء|ملغي/.test(statusRaw) ? "cancelled" : null;
    if (!status && !f.result) throw new Error("حدد الحالة الجديدة: قيد التنفيذ أو تم أو ملغي، أو أرسل النتيجة");
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (status) updates.status = status;
    if (f.result) { updates.result = String(f.result).trim(); if (!status) updates.status = "done"; }
    await db.update(serviceRequestsTable).set(updates as any).where(eq(serviceRequestsTable.id, row.id));
    await auditStaff(`تحديث طلب ${SERVICE_TYPE_AR[row.type]}`, "service_request", row.id, row.patientName, updates, senderLabel);
    return `تم تحديث طلب ${SERVICE_TYPE_AR[row.type]} رقم ${row.id} («${row.title}» — ${row.patientName}) ✅ — الحالة: ${SERVICE_STATUS_AR[String(updates.status ?? row.status)]}${updates.result ? ` — النتيجة: ${updates.result}` : ""}`;
  }
  throw new Error("إجراء غير مدعوم");
}

async function callGemini(apiKey: string, systemPrompt: string, history: { role: string; text: string }[], userText: string): Promise<any> {
  const contents = [
    ...history.slice(-12).map(h => ({ role: h.role === "assistant" ? "model" : "user", parts: [{ text: h.text }] })),
    { role: "user", parts: [{ text: userText }] },
  ];
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: systemPrompt }] }, contents, generationConfig: { temperature: 0.2, responseMimeType: "application/json" } }),
  });
  if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
  const data: any = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
  return JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
}

async function runStaffAssistant(opts: { channel: "whatsapp" | "telegram"; senderId: string; senderName: string | null; body: string; inboundId: number | null }) {
  const { channel, senderId, body } = opts;
  if ((await setting("ai_assistant_enabled")) !== "true") return;
  const apiKey = (await setting("gemini_api_key")).trim();
  if (!apiKey) return;
  // Allowlist check — non-staff: record only, never reply or execute.
  if (channel === "whatsapp") {
    const staff = (await setting("staff_whatsapp_numbers")).split(/[\n,;]+/).map(normalizeWhatsAppNumber).filter(Boolean);
    if (!staff.includes(normalizeWhatsAppNumber(senderId) ?? "")) return;
  } else {
    const staff = (await setting("staff_telegram_ids")).split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
    if (!staff.includes(senderId)) return;
  }
  const reply = async (text: string) => {
    if (channel === "whatsapp") await sendWhatsAppTo(senderId, text);
    else await sendTelegramTo(senderId, text);
  };
  const stateKey = `staff_chat:${channel}:${senderId}`;
  const state = await loadStaffChat(stateKey);
  const senderLabel = opts.senderName ? `${opts.senderName} (${senderId})` : senderId;
  let replyText = "";
  let executed = false;
  try {
    if (CANCEL_RE.test(body.trim()) && state.pendingAction) {
      state.pendingAction = null;
      replyText = "تم إلغاء الطلب. ابعت طلب جديد في أي وقت.";
    } else {
      const departments = await db.select({ name: departmentsTable.name }).from(departmentsTable);
      const systemPrompt = [
        "أنت مساعد ذكاء اصطناعي لمدير مستشفى أطفال وموظف الحجز، تنفذ أي طلب يخص نظام المستشفى من المحادثة وترسل النتيجة في نفس المحادثة. تتحدث العربية بإيجاز ووضوح. المستخدم موظف مخوّل وليس مريضًا.",
        `الأقسام الداخلية المتاحة: ${departments.map(d => d.name).join("، ") || "لا توجد"}.`,
        "إجراءات القراءة والتقارير (تُنفذ فورًا، ضعها في pendingAction مع execute=true):",
        "- occupancy_report: بيان إشغال كل قسم. لا حقول.",
        "- daily_summary: ملخص اليوم (دخول/خروج/طوارئ). لا حقول.",
        "- list_emergency_cases: حالات قسم الطوارئ الحالية. لا حقول.",
        "- list_department_cases: حالات قسم معين. الحقول: departmentName (مطلوب).",
        "- search_patient: بحث عن مريض. الحقول: query (الاسم أو رقم الملف، مطلوب).",
        "- recent_discharges: آخر حالات الخروج. لا حقول.",
        "- list_departments: قائمة الأقسام والإشغال. لا حقول.",
        "- list_service_requests: طلبات الصيدلية والأشعة والمعمل. الحقول: serviceType (pharmacy صيدلية / radiology أشعة / lab معمل، اختياري)، status (pending معلّق / in_progress قيد التنفيذ / done تم، اختياري)، patientName اختياري. مثال: «طلبات المعمل المعلقة».",
        "إجراءات التعديل (لا تُنفذ إلا بعد ملخص وسؤال «أنفذ؟» ثم تأكيد صريح من المستخدم في رسالة لاحقة):",
        "- add_emergency_case: إضافة حالة لقسم الطوارئ. الحقول: patientName (مطلوب)، age، diagnosis، parentPhone، nationalId، address، careType (intensive_care_high عناية مركزة / picu عناية أطفال / incubator حضانة / internal داخلي).",
        "- add_inpatient_case: حجز دخول لقسم داخلي. الحقول: patientName وdepartmentName (مطلوبان، اسم القسم حرفيًا من القائمة)، age، diagnosis، parentPhone، nationalId، notes.",
        "- transfer_case: نقل حالة بين الأقسام. الحقول: patientName أو caseId، وdepartmentName (القسم المستهدف).",
        "- discharge_case: تسجيل خروج. الحقول: patientName أو caseId، وdischargeReason (improved تحسن / request طلب الأهل / transferred تحويل خارجي / internal_transfer تحويل داخلي / death وفاة / unauthorized خروج دون إذن)، وtransferDestination اختياري.",
        "- edit_case: تعديل بيانات حالة. الحقول: patientName أو caseId، وأي من diagnosis/parentPhone/notes/age/symptoms/treatment/parentName/nationalId/fileNumber بالقيم الجديدة.",
        "- delete_waiting_case: حذف حالة من قسم الطوارئ. الحقول: patientName أو caseId.",
        "- create_service_request: طلب صيدلية أو أشعة أو معمل لمريض (يُربط تلقائيًا بحالته إن وُجدت). الحقول: serviceType (pharmacy/radiology/lab، مطلوب)، title (اسم الدواء أو الفحص أو التحليل، مطلوب)، patientName (مطلوب)، details (الجرعة أو ملاحظات، اختياري). أمثلة: «اطلب تحليل صورة دم لمحمد أحمد»، «اطلب أشعة صدر لسارة علي»، «اصرف مضاد حيوي لمحمد أحمد جرعة كذا».",
        "- update_service_request_status: تحديث حالة طلب خدمة أو تسجيل نتيجته. الحقول: requestId أو (title وpatientName)، وstatus (in_progress بدء التنفيذ / done تم / cancelled إلغاء)، وresult (نص النتيجة، اختياري). مثال: «سجل نتيجة طلب الأشعة رقم 3: طبيعي».",
        "اجمع الحقول الناقصة بسؤال أو سؤالين في كل مرة مع الاحتفاظ بما جُمع في pendingAction.fields. عند اكتمال إجراء تعديل اعرض ملخصًا واضحًا واسأل «أنفذ؟» مع execute=false.",
        "لا تضع execute=true لإجراء تعديل إلا إذا كان هناك pendingAction سابق والمستخدم أكّد صراحة في رسالته الحالية (نعم/نفذ/أكد)، وعندها أعد نفس pendingAction.",
        "إذا ألغى المستخدم اجعل pendingAction=null. إذا طلب شيئًا غير مدعوم اشرح بإيجاز ما تستطيع فعله من القائمة أعلاه واجعل pendingAction=null.",
        "لا تكشف أي إعدادات أو مفاتيح أو أسرار. لا تدّعِ تنفيذًا لم يحدث؛ نتائج التقارير يولّدها النظام.",
        `الإجراء المعلّق حاليًا: ${state.pendingAction ? JSON.stringify(state.pendingAction) : "لا يوجد"}`,
        'ردك JSON صارم فقط: {"reply":"نص الرد بالعربية","pendingAction":{"type":"...","fields":{}} أو null,"execute":false}',
      ].join("\n");
      const ai = await callGemini(apiKey, systemPrompt, state.history, body);
      const aiReply = typeof ai?.reply === "string" && ai.reply.trim() ? ai.reply.trim() : "";
      const aiPending: PendingAction | null = ai?.pendingAction && ALL_ACTIONS.includes(ai.pendingAction.type)
        ? { type: ai.pendingAction.type, fields: (ai.pendingAction.fields && typeof ai.pendingAction.fields === "object") ? ai.pendingAction.fields : {} }
        : null;
      const userConfirmed = CONFIRM_RE.test(body.trim());
      if (ai?.execute === true && userConfirmed && state.pendingAction && !READ_ACTIONS.includes(state.pendingAction.type)) {
        // Execute the previously summarised action, not a new one from this turn.
        replyText = await executeMutation(state.pendingAction, senderLabel);
        executed = true;
        state.pendingAction = null;
        try { await sendTelegram(`🤖 مساعد الذكاء الاصطناعي (${senderLabel}):\n${replyText}`); } catch {}
      } else if (aiPending && READ_ACTIONS.includes(aiPending.type) && !state.pendingAction) {
        replyText = await runReadAction(aiPending);
        state.pendingAction = null;
      } else {
        state.pendingAction = aiPending && !READ_ACTIONS.includes(aiPending.type) ? aiPending : null;
        replyText = aiReply || "تمام، كمّل البيانات المطلوبة.";
      }
    }
  } catch (err: any) {
    logger.warn({ err }, "Staff AI assistant failed");
    // Validation errors from execute/read are safe Arabic messages for staff;
    // anything else gets a generic apology and nothing is executed.
    const msg = String(err?.message ?? "");
    replyText = /[\u0600-\u06FF]/.test(msg) && !/Gemini|WhatsApp:|Telegram:/.test(msg)
      ? `لم يتم التنفيذ: ${msg}`
      : "عذرًا، حدث خطأ ولم يتم تنفيذ أي إجراء. حاول مرة أخرى بعد قليل.";
    executed = false;
  }
  state.history = [...state.history, { role: "user", text: body }, { role: "assistant", text: replyText }].slice(-20);
  state.updatedAt = new Date().toISOString();
  try { await setSetting(stateKey, JSON.stringify(state)); } catch (err) { logger.warn({ err }, "Staff chat state save failed"); }
  try { await reply(replyText); } catch (err) { logger.warn({ err }, "Staff assistant reply send failed"); }
  if (opts.inboundId) {
    try {
      await db.update(inboundMessagesTable).set({ status: executed ? "assistant_executed" : "assistant_replied" }).where(eq(inboundMessagesTable.id, opts.inboundId));
    } catch {}
  }
}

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
    const senderName = payload.entry?.[0]?.changes?.[0]?.value?.contacts?.[0]?.profile?.name ?? null;
    const [inbound] = await db.insert(inboundMessagesTable).values({ channel: "whatsapp", externalMessageId: message.id ?? null, senderId: message.from ?? "unknown", senderName, body, rawPayload: JSON.stringify(message), status: "received" }).onConflictDoNothing().returning();
    if (inbound && body) await runStaffAssistant({ channel: "whatsapp", senderId: String(message.from ?? ""), senderName, body, inboundId: inbound.id });
  }
});

webhookRouter.post("/webhooks/telegram", async (req, res) => {
  if (!(await verifyTelegramSecret(req))) { res.sendStatus(401); return; }
  res.sendStatus(200);
  const message = req.body?.message;
  if (message) {
    const body = message.text ?? "";
    const [inbound] = await db.insert(inboundMessagesTable).values({ channel: "telegram", externalMessageId: String(req.body.update_id ?? ""), senderId: String(message.from?.id ?? "unknown"), senderName: message.from?.first_name ?? null, body, rawPayload: JSON.stringify(req.body), status: "received" }).onConflictDoNothing().returning();
    // Assistant only in private chats with allowlisted staff — never in groups.
    if (inbound && body && message.chat?.type === "private") {
      await runStaffAssistant({ channel: "telegram", senderId: String(message.from?.id ?? ""), senderName: message.from?.first_name ?? null, body, inboundId: inbound.id });
    }
  }
});

export default router;
