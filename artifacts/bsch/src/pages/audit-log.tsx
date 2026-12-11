import { useState, useEffect } from "react";
import { ClipboardList, Lock, Eye, EyeOff, RefreshCw, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { apiDelete, apiGet } from "@/lib/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { LABELS, formatDateTimeAr } from "@/lib/constants";
import { ReportWatermark } from "@/components/report-watermark";
import { useAppSettings } from "@/contexts/settings-context";


interface AuditLog {
  id: number;
  action: string;
  entityType: string;
  entityId: number | null;
  entityName: string | null;
  details: string | null;
  performedBy: string | null;
  createdAt: string;
}

const actionColors: Record<string, string> = {
  "إضافة حالة": "bg-green-500/20 text-green-700",
  "تعديل حالة": "bg-blue-500/20 text-blue-700",
  "حذف حالة": "bg-red-500/20 text-red-700",
  "تسجيل خروج": "bg-orange-500/20 text-orange-700",
  "إضافة لقسم الطوارئ": "bg-yellow-500/20 text-yellow-700",
  "تم الدخول": "bg-green-500/20 text-green-700",
};

/** Audit-log `details` is stored as a JSON string — render it as readable
 *  "label: value" pairs instead of raw JSON. Non-JSON text gets its enum
 *  tokens translated too (e.g. "القسم: reception" → "القسم: استقبال"). */
const DETAIL_LABELS: Record<string, string> = {
  patientName: "الاسم",
  name: "الاسم",
  departmentId: "القسم",
  departmentName: "القسم",
  diagnosis: "التشخيص",
  age: "السن",
  fileNumber: "رقم الملف",
  incidentType: "نوع الحادث",
  incidentLocation: "المكان",
  reportDate: "التاريخ",
  reportNumber: "رقم البلاغ",
  eventType: "نوع الواقعة",
  location: "المكان",
  reporterName: "المُبلِّغ",
  description: "الوصف",
  immediateAction: "الإجراء الفوري",
  investigationSummary: "ملخص التحقيق",
  rootCause: "السبب الجذري",
  correctiveAction: "الإجراء التصحيحي",
  preventiveAction: "الإجراء الوقائي",
  verificationNotes: "ملاحظات التحقيق",
  actionOwner: "مسؤول الإجراء",
  dueDate: "تاريخ الاستحقاق",
  reviewedBy: "راجعه",
  reviewedAt: "تاريخ المراجعة",
  hospitalSupervision: "إشراف المستشفى",
  administrativeManager: "المدير الإداري",
  status: "الحالة",
  dischargeReason: "سبب الخروج",
  exitReason: "سبب الخروج",
  transferDestination: "جهة التحويل",
  caseType: "نوع الحالة",
  careType: "نوع الرعاية",
  artificialRespiration: "التنفس",
  ventilationStartDate: "تاريخ بدء التنفس",
  ventilationEndDate: "تاريخ فصل التنفس",
  admissionDate: "تاريخ الدخول",
  mobe: "المود",
  section: "القسم",
  parentPhone: "هاتف الأهل",
  nationalId: "الرقم القومي",
  address: "العنوان",
  notes: "ملاحظات",
  emergencyNumber: "رقم الطوارئ",
  phone: "الهاتف",
  email: "البريد",
  role: "الدور",
  title: "العنوان",
  value: "القيمة",
  key: "المفتاح",
  patientId: "رقم الحالة",
  caseId: "رقم الحالة",
  waitingCaseId: "رقم حالة الطوارئ",
  centralRoomRequired: "غرفة مركزية",
  centralRoomCode: "كود الغرفة",
  createdAt: "تاريخ الإنشاء",
  updatedAt: "تاريخ التحديث",
  field: "الحقل",
  oldValue: "قبل",
  newValue: "بعد",
  from: "من",
  to: "إلى",
};

/** Enum values stored in `details` → their Arabic labels. */
const DETAIL_VALUE_LABELS: Record<string, Record<string, string>> = {
  status: LABELS.STATUS,
  dischargeReason: LABELS.DISCHARGE_REASON,
  caseType: LABELS.CARE_TYPES,
  careType: LABELS.CARE_TYPES,
  artificialRespiration: LABELS.ARTIFICIAL_RESPIRATION,
  mobe: LABELS.ARTIFICIAL_RESPIRATION,
  section: LABELS.WAITING_SECTION,
};

/** Enum tokens that can appear as bare values in plain-text details. */
const PLAIN_TEXT_TOKENS: Record<string, string> = {
  intensive_care_high: "العناية المركزة الكبرى",
  intensive_care_medium: "العناية المركزة المتوسطة",
  internal_transfer: "تحويل داخلي",
  high_frequency: "تردد عالي (HFO)",
  oxygen_mask: "ماسك أكسجين",
  unauthorized: "خروج بدون إذن",
  transferred: "تحويل لمستشفى أخرى",
  recovering: "تعافي",
  discharged: "خروج",
  cancelled: "ملغي / محول",
  admitted: "تم الدخول",
  critical: "حرج",
  improved: "تحسن",
  request: "بناءً على الطلب",
  waiting: "في الانتظار",
  active: "نشط",
  death: "وفاة",
  reception: "استقبال",
  incubator: "حضانة",
  standby: "استاندباي",
  servo: "سيرفو",
  picu: "عناية مركزة أطفال (PICU)",
  cpap: "سباب (CPAP)",
  hfnc: "HFNC",
  vent: "فنت (VENT)",
  box: "بوكس / نيزل كانيولا",
};

/** Entity types shown in the "النوع" column → Arabic. */
const ENTITY_TYPE_LABELS: Record<string, string> = {
  auth: "تسجيل الدخول",
  case: "حالة",
  department: "قسم",
  incident_report: "تقرير حادث",
  ovr_report: "تقرير واقعة",
  waiting_case: "حالة طوارئ",
};

/** Translate standalone enum tokens inside a plain (non-JSON) details string. */
function translatePlainTextDetails(text: string, deptNames?: Map<number, string>): string {
  const tokens = Object.keys(PLAIN_TEXT_TOKENS).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`\\b(${tokens.join("|")})\\b`, "g");
  let out = text.replace(pattern, (m) => PLAIN_TEXT_TOKENS[m] ?? m);
  // Stored strings like "تم إضافة حالة جديدة للقسم رقم 3" → department name.
  out = out.replace(/للقسم رقم (\d+)/g, (m, id) => {
    const name = deptNames?.get(Number(id));
    return name ? `للقسم ${name}` : m;
  });
  return out;
}

function formatDetails(details: string | null, deptNames?: Map<number, string>): string {
  if (!details) return "—";
  try {
    const obj: unknown = JSON.parse(details);
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      return Object.entries(obj as Record<string, unknown>)
        .map(([k, v]) => {
          let value: string;
          if (v === null || v === undefined || v === "") value = "—";
          else if (k === "departmentId" && deptNames?.has(Number(v))) value = deptNames.get(Number(v))!;
          else if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) value = formatDateTimeAr(v);
          else value = DETAIL_VALUE_LABELS[k]?.[String(v)] ?? String(v);
          return `${DETAIL_LABELS[k] ?? k}: ${value}`;
        })
        .join(" • ");
    }
  } catch { /* not JSON — translate the plain text below */ }
  return translatePlainTextDetails(details, deptNames);
}

export default function AuditLog() {
  const [unlocked, setUnlocked] = useState(false);
  const [pw, setPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [deptNames, setDeptNames] = useState<Map<number, string>>(new Map());
  const [loading, setLoading] = useState(false);
  const { logo_base64, watermark_enabled } = useAppSettings();

  const handleUnlock = async () => {
    if (!pw || unlocking) return;
    setUnlocking(true);
    try {
      const res = await fetch("/api/settings/verify-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ password: pw }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.valid) {
        setPw("");
        setUnlocked(true);
        loadLogs();
      } else if (data.configured === false) {
        setNeedsSetup(true);
      } else {
        toast.error("كلمة المرور غير صحيحة");
      }
    } catch {
      toast.error("تعذر التحقق من كلمة المرور — حاول مرة أخرى");
    } finally {
      setUnlocking(false);
    }
  };

  const loadLogs = async () => {
    setLoading(true);
    try {
      const [data, depts] = await Promise.all([
        apiGet<AuditLog[]>("/api/audit-logs?limit=200"),
        apiGet<any>("/api/departments").catch(() => []),
      ]);
      setLogs(data);
      const list = Array.isArray(depts) ? depts : (depts?.departments ?? []);
      setDeptNames(new Map(list.map((d: any) => [d.id as number, d.name as string])));
    } catch (e: any) {
      toast.error("حدث خطأ: " + e.message);
    } finally {
      setLoading(false);
    }
  };

  const clearLogs = async () => {
    try {
      await apiDelete("/api/audit-logs");
      setLogs([]);
      toast.success("تم مسح سجل العمليات");
    } catch (e: any) {
      toast.error("تعذر مسح السجل: " + e.message);
    }
  };

  if (!unlocked) {
    return (
      <div className="max-w-md mx-auto mt-12 space-y-6">
        <div className="flex items-center gap-3">
          <div className="bg-primary/20 p-3 rounded-xl">
            <ClipboardList className="h-8 w-8 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">سجل العمليات</h1>
            <p className="text-muted-foreground text-sm">يتطلب كلمة مرور الإعدادات</p>
          </div>
        </div>

        <Card className="border-primary/20 shadow-md">
          <CardContent className="pt-6 space-y-4">
            {needsSetup ? (
              <p className="text-sm text-muted-foreground text-center">
                لا توجد كلمة مرور إعدادات مضبّطة بعد. عيّنها أولاً من صفحة{" "}
                <a href="/settings" className="text-primary font-medium hover:underline">الإعدادات</a>
                {" "}ثم ارجع إلى هنا لعرض السجل.
              </p>
            ) : (
              <>
                <div className="space-y-2">
                  <Label>كلمة مرور الإعدادات</Label>
                  <div className="relative">
                    <Input
                      type={showPw ? "text" : "password"}
                      value={pw}
                      onChange={e => setPw(e.target.value)}
                      onKeyDown={e => e.key === "Enter" && handleUnlock()}
                      dir="ltr"
                      className="pr-10"
                    />
                    <button type="button" className="absolute left-3 top-2.5 text-muted-foreground"
                      onClick={() => setShowPw(!showPw)}>
                      {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <Button className="w-full" onClick={handleUnlock} disabled={unlocking || !pw}>
                  <Lock className="h-4 w-4 ml-2" /> {unlocking ? "جاري التحقق..." : "عرض السجل"}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <ReportWatermark enabled={watermark_enabled} logo={logo_base64} className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3">
            <ClipboardList className="h-8 w-8 text-primary" />
            سجل العمليات
          </h1>
          <p className="text-muted-foreground mt-1">جميع العمليات التي تمت على النظام</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="gap-2" onClick={loadLogs} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> تحديث
          </Button>
          <ConfirmDialog
            trigger={<Button variant="outline" className="gap-2 text-destructive"><Trash2 className="h-4 w-4" /> مسح السجل</Button>}
            title="مسح سجل العمليات بالكامل"
            description="سيتم حذف جميع السجلات الحالية نهائياً. هل تريد المتابعة؟"
            confirmLabel="نعم، مسح السجل"
            onConfirm={clearLogs}
          />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto max-h-[600px]">
            <Table>
              <TableHeader className="sticky top-0 bg-muted z-10">
                <TableRow>
                  <TableHead>التاريخ والوقت</TableHead>
                  <TableHead>العملية</TableHead>
                  <TableHead>النوع</TableHead>
                  <TableHead>الاسم</TableHead>
                  <TableHead>التفاصيل</TableHead>
                  <TableHead>المستخدم</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center h-20 text-muted-foreground">جاري التحميل...</TableCell>
                  </TableRow>
                ) : logs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center h-24 text-muted-foreground">لا يوجد سجل عمليات حتى الآن</TableCell>
                  </TableRow>
                ) : logs.map(log => (
                  <TableRow key={log.id} className="hover:bg-muted/30">
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {formatDateTimeAr(log.createdAt)}
                    </TableCell>
                    <TableCell>
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${actionColors[log.action] ?? "bg-muted"}`}>
                        {log.action}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{ENTITY_TYPE_LABELS[log.entityType] ?? log.entityType}</TableCell>
                    <TableCell className="text-sm font-medium">{log.entityName ?? "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate" title={log.details ?? undefined}>{formatDetails(log.details, deptNames)}</TableCell>
                    <TableCell className="text-xs">{log.performedBy ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </ReportWatermark>
  );
}
