import { Router, type IRouter } from "express";
import { and, desc, eq, type SQL } from "drizzle-orm";
import { db, medicalCasesTable, serviceRequestsTable, waitingCasesTable } from "@workspace/db";
import { logAction } from "./audit-logs";
import { getCurrentUserName, hasPageAccess } from "../middleware/auth";
import { ensureServiceRequestsTable, SERVICE_REQUEST_STATUSES, SERVICE_REQUEST_TYPES, SERVICE_TYPE_AR } from "../lib/service-requests";
import { notifyEvent } from "./messaging";

const router: IRouter = Router();

const PAGE_FOR_TYPE: Record<string, string> = { pharmacy: "/pharmacy", radiology: "/radiology", lab: "/lab" };
const ALL_PAGES = ["/pharmacy", "/radiology", "/lab"];
const forbidden = (res: any) => res.status(403).json({ error: "لا تملك الصلاحية المطلوبة لهذه الصفحة أو العملية" });

router.get("/service-requests", async (req, res): Promise<void> => {
  const type = typeof req.query.type === "string" ? req.query.type : "";
  const status = typeof req.query.status === "string" ? req.query.status : "";
  const caseId = parseInt(String(req.query.caseId ?? ""), 10);
  const waitingCaseId = parseInt(String(req.query.waitingCaseId ?? ""), 10);
  // A typed list needs that department's page; a case-linked list (all types,
  // shown on the case page) accepts any service page or the dashboard.
  const hrefs = PAGE_FOR_TYPE[type] ? [PAGE_FOR_TYPE[type]]
    : (Number.isFinite(caseId) || Number.isFinite(waitingCaseId)) ? [...ALL_PAGES, "/dashboard", "/waiting-cases"]
    : ALL_PAGES;
  if (!(await hasPageAccess(req, hrefs, "view"))) { forbidden(res); return; }
  await ensureServiceRequestsTable();
  const conditions: SQL[] = [];
  if (type) {
    if (!SERVICE_REQUEST_TYPES.includes(type as any)) { res.status(400).json({ error: "نوع طلب غير معروف" }); return; }
    conditions.push(eq(serviceRequestsTable.type, type));
  }
  if (status) {
    if (!SERVICE_REQUEST_STATUSES.includes(status as any)) { res.status(400).json({ error: "حالة طلب غير معروفة" }); return; }
    conditions.push(eq(serviceRequestsTable.status, status));
  }
  if (Number.isFinite(caseId)) conditions.push(eq(serviceRequestsTable.caseId, caseId));
  if (Number.isFinite(waitingCaseId)) conditions.push(eq(serviceRequestsTable.waitingCaseId, waitingCaseId));
  const rows = await db.select().from(serviceRequestsTable)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(serviceRequestsTable.createdAt), desc(serviceRequestsTable.id))
    .limit(500);
  res.json(rows);
});

router.post("/service-requests", async (req, res): Promise<void> => {
  const type = String(req.body?.type ?? "");
  if (!SERVICE_REQUEST_TYPES.includes(type as any)) { res.status(400).json({ error: "نوع الطلب مطلوب: صيدلية أو أشعة أو معمل" }); return; }
  if (!(await hasPageAccess(req, [PAGE_FOR_TYPE[type]], "edit"))) { forbidden(res); return; }
  const title = String(req.body?.title ?? "").trim();
  if (!title) { res.status(400).json({ error: "اسم الدواء أو الفحص أو التحليل مطلوب" }); return; }
  await ensureServiceRequestsTable();
  const caseId = parseInt(String(req.body?.caseId ?? ""), 10);
  const waitingCaseId = parseInt(String(req.body?.waitingCaseId ?? ""), 10);
  let patientName = String(req.body?.patientName ?? "").trim();
  // Snapshot the patient name from the linked case when linked.
  if (Number.isFinite(caseId)) {
    const [row] = await db.select({ patientName: medicalCasesTable.patientName }).from(medicalCasesTable).where(eq(medicalCasesTable.id, caseId));
    if (!row) { res.status(400).json({ error: "الحالة المرتبطة غير موجودة" }); return; }
    patientName = row.patientName;
  } else if (Number.isFinite(waitingCaseId)) {
    const [row] = await db.select({ patientName: waitingCasesTable.patientName }).from(waitingCasesTable).where(eq(waitingCasesTable.id, waitingCaseId));
    if (!row) { res.status(400).json({ error: "حالة الطوارئ المرتبطة غير موجودة" }); return; }
    patientName = row.patientName;
  }
  if (!patientName) { res.status(400).json({ error: "اسم المريض مطلوب أو اربط الطلب بحالة" }); return; }
  const requestedBy = getCurrentUserName(req.headers.cookie);
  const [created] = await db.insert(serviceRequestsTable).values({
    type,
    caseId: Number.isFinite(caseId) ? caseId : null,
    waitingCaseId: Number.isFinite(waitingCaseId) ? waitingCaseId : null,
    patientName,
    title,
    details: String(req.body?.details ?? "").trim() || null,
    status: "pending",
    requestedBy,
  }).returning();
  await logAction(`طلب ${SERVICE_TYPE_AR[type]}`, "service_request", created.id, patientName, JSON.stringify({ type, title }), requestedBy);
  notifyEvent(`🧾 طلب ${SERVICE_TYPE_AR[type]} جديد: «${title}» — المريض ${patientName}${created.details ? `\n${created.details}` : ""} (طلب رقم ${created.id})`);
  res.status(201).json(created);
});

router.patch("/service-requests/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "رقم الطلب غير صحيح" }); return; }
  await ensureServiceRequestsTable();
  const [existing] = await db.select().from(serviceRequestsTable).where(eq(serviceRequestsTable.id, id));
  if (!existing) { res.status(404).json({ error: "الطلب غير موجود" }); return; }
  if (!(await hasPageAccess(req, [PAGE_FOR_TYPE[existing.type]], "edit"))) { forbidden(res); return; }
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (req.body?.status !== undefined) {
    const status = String(req.body.status);
    if (!SERVICE_REQUEST_STATUSES.includes(status as any)) { res.status(400).json({ error: "حالة طلب غير معروفة" }); return; }
    updates.status = status;
  }
  if (req.body?.result !== undefined) updates.result = String(req.body.result ?? "").trim() || null;
  if (req.body?.details !== undefined) updates.details = String(req.body.details ?? "").trim() || null;
  if (req.body?.title !== undefined) {
    const title = String(req.body.title ?? "").trim();
    if (!title) { res.status(400).json({ error: "اسم الدواء أو الفحص أو التحليل مطلوب" }); return; }
    updates.title = title;
  }
  const [updated] = await db.update(serviceRequestsTable).set(updates as any)
    .where(eq(serviceRequestsTable.id, id)).returning();
  await logAction(`تحديث طلب ${SERVICE_TYPE_AR[existing.type]}`, "service_request", id, existing.patientName,
    JSON.stringify({ status: updated.status, result: updated.result }), getCurrentUserName(req.headers.cookie));
  if (updated.status === "done" && existing.status !== "done") {
    notifyEvent(`✅ نتيجة ${SERVICE_TYPE_AR[existing.type]} جاهزة: «${updated.title}» — المريض ${updated.patientName}${updated.result ? `\nالنتيجة: ${updated.result}` : ""} (طلب رقم ${updated.id})`);
  }
  res.json(updated);
});

router.delete("/service-requests/:id", async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "رقم الطلب غير صحيح" }); return; }
  await ensureServiceRequestsTable();
  const [existing] = await db.select().from(serviceRequestsTable).where(eq(serviceRequestsTable.id, id));
  if (!existing) { res.status(404).json({ error: "الطلب غير موجود" }); return; }
  if (!(await hasPageAccess(req, [PAGE_FOR_TYPE[existing.type]], "edit"))) { forbidden(res); return; }
  await db.delete(serviceRequestsTable).where(eq(serviceRequestsTable.id, id));
  await logAction(`حذف طلب ${SERVICE_TYPE_AR[existing.type]}`, "service_request", id, existing.patientName,
    JSON.stringify({ type: existing.type, title: existing.title }), getCurrentUserName(req.headers.cookie));
  res.json({ success: true });
});

export default router;
