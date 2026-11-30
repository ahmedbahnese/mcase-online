import { Router, type IRouter } from "express";
import { requireAuth } from "../middleware/auth";
import healthRouter from "./health";
import authRouter from "./auth";
import departmentsRouter from "./departments";
import casesRouter from "./cases";
import waitingCasesRouter from "./waiting-cases";
import dashboardRouter from "./dashboard";
import backupsRouter from "./backups";
import settingsRouter from "./settings";
import incidentReportsRouter from "./incident-reports";
import ovrReportsRouter from "./ovr-reports";
import auditLogsRouter from "./audit-logs";
import presenceRouter from "./presence";
import callsRouter from "./calls";
import outpatientRouter from "./outpatient";
import publicOutpatientRouter from "./public-outpatient";
import waitingAttachmentsRouter from "./waiting-attachments";
import messagingRouter, { webhookRouter } from "./messaging";
import outpatientAdvancedRouter from "./outpatient-advanced";

const router: IRouter = Router();

// ─── Public (no session required) ────────────────────────────────────────────
router.use(healthRouter);
router.use(authRouter);
router.use(publicOutpatientRouter);
// C7: webhook endpoints stay public (they are verified by their own secrets,
// see messaging.ts) — they are a separate router from the messaging actions.
router.use(webhookRouter);

// ─── Protected (valid session required for all routes below) ─────────────────
router.use(requireAuth);
// C3: messaging actions (e.g. POST /waiting-cases/:id/assessment/send) now
// require a valid session; previously messagingRouter was mounted publicly.
router.use(messagingRouter);
router.use(departmentsRouter);
router.use(casesRouter);
router.use(waitingCasesRouter);
router.use(dashboardRouter);
router.use(backupsRouter);
router.use(settingsRouter);
router.use(incidentReportsRouter);
router.use(ovrReportsRouter);
router.use(auditLogsRouter);
router.use(presenceRouter);
router.use(callsRouter);
router.use(outpatientRouter);
router.use(outpatientAdvancedRouter);
router.use(waitingAttachmentsRouter);

export default router;
