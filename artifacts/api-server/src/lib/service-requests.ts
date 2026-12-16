import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * service_requests is created self-healing (no migration runner in this
 * stack): db-init creates it on boot and every consumer awaits this lazy
 * once-per-process guard before first use, so a best-effort boot failure
 * cannot break the pharmacy/radiology/lab pages or the AI assistant.
 */
let ensured: Promise<void> | null = null;

export function ensureServiceRequestsTable(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS service_requests (
          id SERIAL PRIMARY KEY,
          type TEXT NOT NULL,
          case_id INTEGER,
          waiting_case_id INTEGER,
          patient_name TEXT NOT NULL,
          title TEXT NOT NULL,
          details TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          result TEXT,
          requested_by TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS service_requests_type_status_idx ON service_requests (type, status)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS service_requests_case_idx ON service_requests (case_id)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS service_requests_waiting_case_idx ON service_requests (waiting_case_id)`);
    })().catch((err) => {
      ensured = null;
      throw err;
    });
  }
  return ensured;
}

export const SERVICE_REQUEST_TYPES = ["pharmacy", "radiology", "lab"] as const;
export const SERVICE_REQUEST_STATUSES = ["pending", "in_progress", "done", "cancelled"] as const;
export const SERVICE_TYPE_AR: Record<string, string> = { pharmacy: "الصيدلية", radiology: "الأشعة", lab: "المعمل" };
export const SERVICE_STATUS_AR: Record<string, string> = { pending: "معلّق", in_progress: "قيد التنفيذ", done: "تم", cancelled: "ملغي" };
