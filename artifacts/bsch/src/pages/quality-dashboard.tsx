import { useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, BarChart3, CheckCircle2, Clock3, RefreshCw, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { apiGet } from "@/lib/api";
import { useAppSettings } from "@/contexts/settings-context";
import { ReportExportMenu } from "@/components/report-export-menu";

interface QualityStats {
  totalOvr: number;
  openOvr: number;
  overdueCapa: number;
  byStatus: Array<{ status: string; count: number }>;
  bySeverity: Array<{ severity: string; count: number }>;
  byType: Array<{ type: string; count: number }>;
  monthlyVisits: Array<{ month: string; count: number }>;
  departmentVisits?: Array<{ departmentId: number; departmentName: string; count: number }>;
  dischargeByReason?: Array<{ reason: string; count: number }>;
  dischargeByDepartment?: Array<{ departmentName: string; count: number }>;
  respirationPeriods?: { daily: Array<{ period: string; count: number }>; weekly: Array<{ period: string; count: number }>; monthly: Array<{ period: string; count: number }> };
}

const statusLabels: Record<string, string> = { new: "جديد", under_review: "تحت المراجعة", investigating: "تحت التحقيق", corrective_action: "إجراء تصحيحي", verification: "بانتظار التحقق", closed: "مغلق" };
const severityLabels: Record<string, string> = { near_miss: "كاد أن يحدث", no_harm: "بدون ضرر", low: "ضرر بسيط", moderate: "ضرر متوسط", severe: "ضرر شديد", sentinel: "حدث جسيم" };
const dischargeLabels: Record<string, string> = { improved: "تحسن", request: "خروج حسب الطلب", death: "وفاة", transferred: "تحويل خارجي", internal_transfer: "تحويل داخلي", "غير محدد": "غير محدد" };

function StatCard({ title, value, icon: Icon, tone }: { title: string; value: number; icon: typeof AlertTriangle; tone: string }) {
  return <Card><CardContent className="p-4 flex items-center justify-between"><div><p className="text-xs text-muted-foreground">{title}</p><p className="text-2xl font-bold mt-1">{value}</p></div><div className={`rounded-full p-3 ${tone}`}><Icon className="h-5 w-5" /></div></CardContent></Card>;
}

function esc(value: unknown): string {
  return String(value ?? "—").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function sectionTable(title: string, head: string, rows: string): string {
  return `<h4 style="text-align:center;border:1px solid #000;padding:4px;background:#e8e8e8">${title}</h4>
    <table border="1"><tr style="background:#d9e1f2">${head}</tr>${rows || `<tr><td colspan="2" style="text-align:center">لا توجد بيانات</td></tr>`}</table>`;
}

function countRows<T>(items: T[], label: (item: T) => string, count: (item: T) => number): string {
  return items.map((item, i) => `<tr style="${i % 2 === 0 ? "" : "background:#f5f5f5"}"><td>${esc(label(item))}</td><td style="text-align:center">${count(item)}</td></tr>`).join("");
}

function buildQualityHtml(stats: QualityStats, hospitalName: string, dateLabel: string): string {
  const periodRows = stats.respirationPeriods ?? { daily: [], weekly: [], monthly: [] };
  const closed = Math.max(stats.totalOvr - stats.openOvr, 0);
  let html = `
    <div class="header">
      <p>مديرية الصحة بالبحيرة</p>
      <h2>${esc(hospitalName)}</h2>
      <h3>لوحة مؤشرات الجودة</h3>
      <p>${esc(dateLabel)}</p>
    </div>`;
  html += sectionTable("مؤشرات عامة", "<th>المؤشر</th><th>العدد</th>", countRows([
    { label: "إجمالي بلاغات OVR", count: stats.totalOvr },
    { label: "البلاغات المفتوحة", count: stats.openOvr },
    { label: "CAPA متأخرة", count: stats.overdueCapa },
    { label: "البلاغات المغلقة", count: closed },
  ], x => x.label, x => x.count));
  html += sectionTable("حالة البلاغات", "<th>الحالة</th><th>العدد</th>", countRows(stats.byStatus, x => statusLabels[x.status] ?? x.status, x => x.count));
  html += sectionTable("الخطورة", "<th>الخطورة</th><th>العدد</th>", countRows(stats.bySeverity, x => severityLabels[x.severity] ?? x.severity, x => x.count));
  html += sectionTable("تردد الأقسام", "<th>القسم</th><th>العدد</th>", countRows(stats.departmentVisits ?? [], x => x.departmentName, x => x.count));
  html += sectionTable("تردد التنفس الصناعي", "<th>الفترة</th><th>العدد</th>", countRows([
    { label: "يومي", count: periodRows.daily[0]?.count ?? 0 },
    { label: "أسبوعي", count: periodRows.weekly[0]?.count ?? 0 },
    { label: "شهري", count: periodRows.monthly.at(-1)?.count ?? 0 },
  ], x => x.label, x => x.count));
  html += sectionTable("خروج الحالات حسب السبب", "<th>سبب الخروج</th><th>العدد</th>", countRows(stats.dischargeByReason ?? [], x => dischargeLabels[x.reason] ?? x.reason, x => x.count));
  html += sectionTable("خروج الحالات حسب القسم", "<th>القسم</th><th>العدد</th>", countRows(stats.dischargeByDepartment ?? [], x => x.departmentName, x => x.count));
  html += sectionTable("أكثر أنواع OVR تكرارًا", "<th>النوع</th><th>العدد</th>", countRows([...stats.byType].sort((a, b) => b.count - a.count), x => x.type, x => x.count));
  html += sectionTable("التردد الشهري للحالات", "<th>الشهر</th><th>العدد</th>", countRows(stats.monthlyVisits, x => x.month, x => x.count));
  return html;
}

export default function QualityDashboard() {
  const { hospital_name, logo_base64, watermark_enabled } = useAppSettings();
  const [stats, setStats] = useState<QualityStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = async () => { setLoading(true); setError(""); try { setStats(await apiGet<QualityStats>("/api/quality/dashboard")); } catch (e: any) { setError(e?.message ?? "تعذر تحميل لوحة الجودة"); } finally { setLoading(false); } };
  useEffect(() => { void load(); }, []);
  if (loading) return <div className="p-8 text-center text-muted-foreground">جار تحميل لوحة مسؤول الجودة...</div>;
  if (error) return <Card><CardContent className="p-8 text-center"><p className="text-destructive mb-4">{error}</p><Button onClick={load}><RefreshCw className="h-4 w-4 ml-2" />إعادة المحاولة</Button></CardContent></Card>;
  if (!stats) return null;
  const maxVisits = Math.max(...stats.monthlyVisits.map(x => x.count), 1);
  const periodRows = stats.respirationPeriods ?? { daily: [], weekly: [], monthly: [] };
  return <div className="space-y-5 animate-in fade-in duration-300" dir="rtl">
    <div className="flex items-center justify-between gap-3"><div><h1 className="text-xl font-bold flex items-center gap-2"><ShieldCheck className="h-6 w-6 text-primary" />لوحة مسؤول الجودة</h1><p className="text-xs text-muted-foreground">{hospital_name} — OVR وCAPA والتردد</p></div><div className="flex gap-2"><ReportExportMenu title={`لوحة مؤشرات الجودة — ${new Date().toLocaleDateString("ar-EG")}`} filenameBase={`quality-dashboard-${new Date().toISOString().slice(0, 10)}`} getHtml={() => buildQualityHtml(stats, hospital_name, new Date().toLocaleDateString("ar-EG", { weekday: "long", year: "numeric", month: "long", day: "numeric" }))} logoBase64={logo_base64} watermarkBase64={watermark_enabled ? logo_base64 : null} /><Button variant="outline" size="sm" onClick={load}><RefreshCw className="h-4 w-4 ml-1" />تحديث</Button><Button size="sm" asChild><Link href="/ovr-management">إدارة بلاغات OVR</Link></Button></div></div>
    <div className="grid gap-3 grid-cols-2 md:grid-cols-4"><StatCard title="إجمالي بلاغات OVR" value={stats.totalOvr} icon={AlertTriangle} tone="bg-red-100 text-red-700" /><StatCard title="البلاغات المفتوحة" value={stats.openOvr} icon={Clock3} tone="bg-amber-100 text-amber-700" /><StatCard title="CAPA متأخرة" value={stats.overdueCapa} icon={AlertTriangle} tone="bg-orange-100 text-orange-700" /><StatCard title="البلاغات المغلقة" value={Math.max(stats.totalOvr - stats.openOvr, 0)} icon={CheckCircle2} tone="bg-emerald-100 text-emerald-700" /></div>
    <div className="grid gap-4 md:grid-cols-2"><Card><CardHeader><CardTitle className="text-base">حالة البلاغات</CardTitle></CardHeader><CardContent className="space-y-3">{stats.byStatus.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد بلاغات بعد</p> : stats.byStatus.map(x => <div key={x.status} className="flex items-center justify-between"><span>{statusLabels[x.status] ?? x.status}</span><Badge variant="secondary">{x.count}</Badge></div>)}</CardContent></Card><Card><CardHeader><CardTitle className="text-base">الخطورة</CardTitle></CardHeader><CardContent className="space-y-3">{stats.bySeverity.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد بيانات</p> : stats.bySeverity.map(x => <div key={x.severity} className="flex items-center justify-between"><span>{severityLabels[x.severity] ?? x.severity}</span><Badge variant="outline">{x.count}</Badge></div>)}</CardContent></Card></div>
    <div className="grid gap-4 md:grid-cols-2"><Card><CardHeader><CardTitle className="text-base">تردد الأقسام</CardTitle></CardHeader><CardContent className="space-y-2">{(stats.departmentVisits ?? []).map(x => <div key={x.departmentId} className="flex justify-between border-b pb-1"><span>{x.departmentName}</span><Badge>{x.count}</Badge></div>)}{!(stats.departmentVisits ?? []).length && <p className="text-sm text-muted-foreground">لا توجد بيانات</p>}</CardContent></Card><Card><CardHeader><CardTitle className="text-base">تردد التنفس الصناعي</CardTitle></CardHeader><CardContent className="grid grid-cols-3 gap-2"><div><p className="text-xs text-muted-foreground">يومي</p><p className="text-xl font-bold">{periodRows.daily[0]?.count ?? 0}</p></div><div><p className="text-xs text-muted-foreground">أسبوعي</p><p className="text-xl font-bold">{periodRows.weekly[0]?.count ?? 0}</p></div><div><p className="text-xs text-muted-foreground">شهري</p><p className="text-xl font-bold">{periodRows.monthly.at(-1)?.count ?? 0}</p></div></CardContent></Card></div>
    <div className="grid gap-4 md:grid-cols-2"><Card><CardHeader><CardTitle className="text-base">خروج الحالات حسب السبب</CardTitle></CardHeader><CardContent className="space-y-2">{(stats.dischargeByReason ?? []).map(x => <div key={x.reason} className="flex justify-between border-b pb-1"><span>{dischargeLabels[x.reason] ?? x.reason}</span><Badge>{x.count}</Badge></div>)}{!(stats.dischargeByReason ?? []).length && <p className="text-sm text-muted-foreground">لا توجد حالات خروج</p>}</CardContent></Card><Card><CardHeader><CardTitle className="text-base">خروج الحالات حسب القسم</CardTitle></CardHeader><CardContent className="space-y-2">{(stats.dischargeByDepartment ?? []).map(x => <div key={x.departmentName} className="flex justify-between border-b pb-1"><span>{x.departmentName}</span><Badge>{x.count}</Badge></div>)}{!(stats.dischargeByDepartment ?? []).length && <p className="text-sm text-muted-foreground">لا توجد حالات خروج</p>}</CardContent></Card></div>
    <div className="grid gap-4 md:grid-cols-2"><Card><CardHeader><CardTitle className="text-base">أكثر أنواع OVR تكرارًا</CardTitle></CardHeader><CardContent className="space-y-3">{stats.byType.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد بيانات</p> : stats.byType.sort((a,b) => b.count-a.count).map(x => <div key={x.type} className="flex items-center justify-between"><span>{x.type}</span><Badge>{x.count}</Badge></div>)}</CardContent></Card><Card><CardHeader><CardTitle className="text-base flex items-center gap-2"><BarChart3 className="h-4 w-4" />التردد الشهري للحالات</CardTitle></CardHeader><CardContent>{stats.monthlyVisits.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد حالات مسجلة</p> : <div className="space-y-3">{stats.monthlyVisits.map(x => <div key={x.month} className="flex items-center gap-2"><span className="w-20 text-xs">{x.month}</span><div className="h-5 rounded bg-primary/15 flex-1 overflow-hidden"><div className="h-full rounded bg-primary" style={{ width: `${Math.max((x.count / maxVisits) * 100, 4)}%` }} /></div><span className="w-8 text-left text-sm font-semibold">{x.count}</span></div>)}</div>}</CardContent></Card></div>
  </div>;
}
