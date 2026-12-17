import { Router, type IRouter } from "express";
import { desc, eq } from "drizzle-orm";
import {
  db, backupsTable, medicalCasesTable, waitingCasesTable, departmentsTable,
  incidentReportsTable, ovrReportsTable, serviceRequestsTable,
} from "@workspace/db";
import { ensureServiceRequestsTable } from "../lib/service-requests";
import { ensureJourneyColumns } from "../lib/journey-columns";
import { CreateBackupBody } from "@workspace/api-zod";
import { requireFounder } from "../middleware/auth";
import { getPagination } from "../lib/pagination";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const AUTO_BACKUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Snapshot the clinical/operational tables into one JSON backup row.
 * {cases, waitingCases} keys stay first-class so restore/import of older
 * backups keeps working; the extra tables ride along for manual recovery.
 * Settings/password material is deliberately NOT included.
 */
async function createBackup(backupName: string) {
  // Sequential selects: 12 parallel queries exhaust the small serverless
  // pool (max 5) against the Supabase pooler and fail intermittently.
  await ensureJourneyColumns();
  const cases = await db.select().from(medicalCasesTable);
  const waitingCases = await db.select().from(waitingCasesTable);
  const departments = await db.select().from(departmentsTable);
  const incidentReports = await db.select().from(incidentReportsTable);
  const ovrReports = await db.select().from(ovrReportsTable);
  await ensureServiceRequestsTable();
  const serviceRequests = await db.select().from(serviceRequestsTable);

  const backupData = JSON.stringify({
    cases, waitingCases, departments, incidentReports, ovrReports, serviceRequests,
    createdAt: new Date().toISOString(),
  });
  const recordCount = [cases, waitingCases, departments, incidentReports, ovrReports, serviceRequests]
    .reduce((sum, rows) => sum + rows.length, 0);

  const [{ id: newId }] = await db.insert(backupsTable).values({
    backupName,
    backupData,
    recordCount,
  }).returning({ id: backupsTable.id });

  const [backup] = await db
    .select({
      id: backupsTable.id,
      backupName: backupsTable.backupName,
      recordCount: backupsTable.recordCount,
      createdAt: backupsTable.createdAt,
    })
    .from(backupsTable)
    .where(eq(backupsTable.id, newId));

  return backup;
}

router.get("/backups", requireFounder, async (req, res): Promise<void> => {
  // Daily auto-backup: if the newest backup is older than 24h (or none
  // exists), take one now. Best-effort — a failure must not break the list.
  try {
    const [newest] = await db
      .select({ createdAt: backupsTable.createdAt })
      .from(backupsTable)
      .orderBy(desc(backupsTable.createdAt), desc(backupsTable.id))
      .limit(1);
    if (!newest || Date.now() - new Date(newest.createdAt).getTime() > AUTO_BACKUP_MAX_AGE_MS) {
      await createBackup(`نسخة تلقائية ${new Date().toISOString().slice(0, 10)}`);
    }
  } catch (err) {
    logger.warn({ err }, "Auto-backup failed; returning existing backup list");
  }

  const backups = await db
    .select({
      id: backupsTable.id,
      backupName: backupsTable.backupName,
      recordCount: backupsTable.recordCount,
      createdAt: backupsTable.createdAt,
    })
    .from(backupsTable)
    .orderBy(backupsTable.createdAt, backupsTable.id)
    .limit(getPagination(req, 50).limit)
    .offset(getPagination(req, 50).offset);

  res.json(backups);
});

router.post("/backups", requireFounder, async (req, res): Promise<void> => {
  const parsed = CreateBackupBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const backup = await createBackup(parsed.data.backupName);

  res.status(201).json(backup);
});

// Download a backup as JSON
router.get("/backups/:id/download", requireFounder, async (req, res): Promise<void> => {
  const id = parseInt(req.params.id as string, 10);
  const [backup] = await db.select().from(backupsTable).where(eq(backupsTable.id, id));
  if (!backup) {
    res.status(404).json({ error: "النسخة غير موجودة" });
    return;
  }
  // M1: sanitize the user-controlled backup name before putting it in
  // Content-Disposition — quotes / newlines / non-ASCII could inject extra
  // headers or break the download. Falls back to a safe `backup-<id>` name.
  const safeName = backup.backupName.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_").replace(/^[_.-]+|[_.-]+$/g, "").slice(0, 80) || `backup-${backup.id}`;
  const filename = `bsch-backup-${safeName}-${backup.id}.json`;
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Content-Type", "application/json");
  res.send(backup.backupData);
});

// Delete a backup
router.delete("/backups/:id", requireFounder, async (req, res): Promise<void> => {
  const id = parseInt(req.params.id as string, 10);

  // MySQL does not support .returning() — select first, then delete
  const [existing] = await db
    .select({ id: backupsTable.id })
    .from(backupsTable)
    .where(eq(backupsTable.id, id));

  if (!existing) {
    res.status(404).json({ error: "النسخة غير موجودة" });
    return;
  }

  await db.delete(backupsTable).where(eq(backupsTable.id, id));
  res.json({ success: true });
});

// Old backups may carry outpatient keys; they are ignored on import/restore.
const EXTRA_BACKUP_KEYS = ["departments", "incidentReports", "ovrReports", "serviceRequests"] as const;

function parseBackupData(value: unknown): { cases: any[]; waitingCases: any[]; [key: string]: any } {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object") throw new Error("صيغة النسخة غير صالحة");
  const data = parsed as any;
  if (!Array.isArray(data.cases) || !Array.isArray(data.waitingCases)) {
    throw new Error("النسخة يجب أن تحتوي على بيانات الحالات وقسم الطوارئ");
  }
  // Carry the expanded-scope tables through import so re-importing a
  // downloaded backup does not strip them. Restore applies cases +
  // waitingCases + serviceRequests (when present in the backup).
  const out: { cases: any[]; waitingCases: any[]; [key: string]: any } = {
    cases: data.cases,
    waitingCases: data.waitingCases,
  };
  for (const key of EXTRA_BACKUP_KEYS) {
    if (Array.isArray(data[key])) out[key] = data[key];
  }
  return out;
}

router.post("/backups/import", requireFounder, async (req, res): Promise<void> => {
  try {
    const { backupName, backupData } = req.body as { backupName?: string; backupData?: unknown };
    const data = parseBackupData(backupData);

    const [{ id: newId }] = await db.insert(backupsTable).values({
      backupName: String(backupName || "نسخة مستوردة").slice(0, 120),
      backupData: JSON.stringify({ ...data, importedAt: new Date().toISOString() }),
      recordCount: Object.values(data).reduce((sum, rows) => sum + (Array.isArray(rows) ? rows.length : 0), 0),
    }).returning({ id: backupsTable.id });

    const [backup] = await db
      .select({
        id: backupsTable.id,
        backupName: backupsTable.backupName,
        recordCount: backupsTable.recordCount,
        createdAt: backupsTable.createdAt,
      })
      .from(backupsTable)
      .where(eq(backupsTable.id, newId));

    res.status(201).json(backup);
  } catch (error: any) {
    res.status(400).json({ error: error?.message ?? "ملف النسخة غير صالح" });
  }
});

router.post("/backups/:id/restore", requireFounder, async (req, res): Promise<void> => {
  const id = parseInt(req.params.id as string, 10);
  if (!req.body?.confirm || !req.body?.replaceExisting) {
    res.status(400).json({ error: "يجب تأكيد استبدال البيانات الحالية صراحةً" });
    return;
  }
  const [backup] = await db.select().from(backupsTable).where(eq(backupsTable.id, id));
  if (!backup) {
    res.status(404).json({ error: "النسخة غير موجودة" });
    return;
  }
  try {
    const data = parseBackupData(backup.backupData);
    await ensureServiceRequestsTable();
    await ensureJourneyColumns();
    await db.transaction(async (tx) => {
      await tx.delete(medicalCasesTable);
      await tx.delete(waitingCasesTable);
      if (data.cases.length) {
        await tx.insert(medicalCasesTable).values(data.cases.map((item: any) => ({
          patientName: item.patientName,
          departmentId: Number(item.departmentId),
          age: item.age ?? null,
          diagnosis: item.diagnosis ?? null,
          symptoms: item.symptoms ?? null,
          treatment: item.treatment ?? null,
          notes: item.notes ?? null,
          parentName: item.parentName ?? null,
          parentPhone: item.parentPhone ?? null,
          nationalId: item.nationalId ?? null,
          fileNumber: item.fileNumber ?? null,
          caseType: item.caseType ?? "intensive_care_high",
          artificialRespiration: item.artificialRespiration ?? "no",
          status: item.status ?? "active",
          mobe: item.mobe ?? null,
          ventilationStartDate: item.ventilationStartDate ? new Date(item.ventilationStartDate) : null,
          ventilationEndDate: item.ventilationEndDate ? new Date(item.ventilationEndDate) : null,
          dischargeReason: item.dischargeReason ?? null,
          waitingCaseId: item.waitingCaseId ?? null,
          address: item.address ?? null,
          emergencyNumber: item.emergencyNumber ?? null,
          medicalReport: item.medicalReport ?? null,
          medicalReportName: item.medicalReportName ?? null,
          medicalReportData: item.medicalReportData ?? null,
          emergencyArrivalAt: item.emergencyArrivalAt ? new Date(item.emergencyArrivalAt) : null,
          transferDestination: item.transferDestination ?? null,
          admissionDate: item.admissionDate ? new Date(item.admissionDate) : new Date(),
          dischargeDate: item.dischargeDate ? new Date(item.dischargeDate) : null,
        })) as any);
      }
      if (data.waitingCases.length) {
        await tx.insert(waitingCasesTable).values(data.waitingCases.map((item: any) => ({
          patientName: item.patientName,
          age: item.age ?? null,
          diagnosis: item.diagnosis ?? null,
          parentPhone: item.parentPhone ?? null,
          nationalId: item.nationalId ?? null,
          medicalReport: item.medicalReport ?? null,
          medicalReportName: item.medicalReportName ?? null,
          medicalReportData: item.medicalReportData ?? null,
          careType: item.careType ?? "intensive_care_high",
          centralRoomRequired: Boolean(item.centralRoomRequired),
          centralRoomCode: item.centralRoomCode ?? null,
          artificialRespiration: item.artificialRespiration ?? "no",
          section: item.section ?? "reception",
          status: item.status ?? "waiting",
        })) as any);
      }
      if (Array.isArray(data.serviceRequests)) {
        await tx.delete(serviceRequestsTable);
        if (data.serviceRequests.length) {
          await tx.insert(serviceRequestsTable).values(data.serviceRequests.map((item: any) => ({
            type: item.type,
            caseId: item.caseId ?? null,
            waitingCaseId: item.waitingCaseId ?? null,
            patientName: item.patientName,
            title: item.title,
            details: item.details ?? null,
            status: item.status ?? "pending",
            result: item.result ?? null,
            requestedBy: item.requestedBy ?? null,
            createdAt: item.createdAt ? new Date(item.createdAt) : new Date(),
            updatedAt: item.updatedAt ? new Date(item.updatedAt) : new Date(),
          })) as any);
        }
      }
    });
    res.json({ success: true, restoredCases: data.cases.length, restoredWaitingCases: data.waitingCases.length, restoredServiceRequests: Array.isArray(data.serviceRequests) ? data.serviceRequests.length : 0 });
  } catch (error: any) {
    res.status(400).json({ error: error?.message ?? "تعذر استعادة النسخة" });
  }
});

export default router;
