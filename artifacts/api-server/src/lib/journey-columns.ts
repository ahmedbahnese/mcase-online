import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * Emergency→inpatient journey columns, created self-healing (no migration
 * runner): db-init runs this on boot and consumers await the lazy
 * once-per-process guard before first use.
 */
let ensured: Promise<void> | null = null;

export function ensureJourneyColumns(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      await db.execute(sql`ALTER TABLE medical_cases ADD COLUMN IF NOT EXISTS waiting_case_id INTEGER`);
      await db.execute(sql`ALTER TABLE medical_cases ADD COLUMN IF NOT EXISTS address TEXT`);
      await db.execute(sql`ALTER TABLE medical_cases ADD COLUMN IF NOT EXISTS emergency_number TEXT`);
      await db.execute(sql`ALTER TABLE medical_cases ADD COLUMN IF NOT EXISTS medical_report TEXT`);
      await db.execute(sql`ALTER TABLE medical_cases ADD COLUMN IF NOT EXISTS medical_report_name TEXT`);
      await db.execute(sql`ALTER TABLE medical_cases ADD COLUMN IF NOT EXISTS medical_report_data TEXT`);
      await db.execute(sql`ALTER TABLE medical_cases ADD COLUMN IF NOT EXISTS emergency_arrival_at TIMESTAMPTZ`);
      await db.execute(sql`ALTER TABLE waiting_case_attachments ADD COLUMN IF NOT EXISTS case_id INTEGER`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS medical_cases_waiting_case_idx ON medical_cases (waiting_case_id)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS waiting_attachments_case_idx ON waiting_case_attachments (case_id)`);
    })().catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}
