import { pgTable, serial, integer, text, timestamp } from "drizzle-orm/pg-core";

export const serviceRequestTypeValues = ["pharmacy", "radiology", "lab"] as const;
export const serviceRequestStatusValues = ["pending", "in_progress", "done", "cancelled"] as const;

/**
 * Requests to the pharmacy / radiology / lab departments. A request may be
 * linked to an inpatient case (caseId) or an emergency waiting case
 * (waitingCaseId), or stand alone with a free patient name. patientName is
 * always snapshotted so the row stays meaningful after discharge/deletion.
 * No FK constraints: backup restore re-inserts cases without preserving ids.
 */
export const serviceRequestsTable = pgTable("service_requests", {
  id: serial("id").primaryKey(),
  type: text("type").notNull(),
  caseId: integer("case_id"),
  waitingCaseId: integer("waiting_case_id"),
  patientName: text("patient_name").notNull(),
  title: text("title").notNull(),
  details: text("details"),
  status: text("status").notNull().default("pending"),
  result: text("result"),
  requestedBy: text("requested_by"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).$defaultFn(() => new Date()).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).$defaultFn(() => new Date()).notNull(),
});

export type ServiceRequest = typeof serviceRequestsTable.$inferSelect;
