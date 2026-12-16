import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import { CheckCircle2, Play, Plus, RefreshCw, Trash2, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { formatDateTimeAr } from "@/lib/constants";
import { ConfirmDialog } from "@/components/confirm-dialog";

export type ServiceType = "pharmacy" | "radiology" | "lab";

export interface ServiceRequest {
  id: number;
  type: ServiceType;
  caseId: number | null;
  waitingCaseId: number | null;
  patientName: string;
  title: string;
  details: string | null;
  status: string;
  result: string | null;
  requestedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const SERVICE_LABEL: Record<ServiceType, string> = { pharmacy: "الصيدلية", radiology: "الأشعة", lab: "المعمل" };
export const SERVICE_TITLE_LABEL: Record<ServiceType, string> = { pharmacy: "اسم الدواء", radiology: "اسم الفحص", lab: "اسم التحليل" };
export const STATUS_LABEL: Record<string, string> = { pending: "معلّق", in_progress: "قيد التنفيذ", done: "تم", cancelled: "ملغي" };
const STATUS_CLASS: Record<string, string> = {
  pending: "bg-amber-100 text-amber-800 border-amber-300",
  in_progress: "bg-blue-100 text-blue-800 border-blue-300",
  done: "bg-green-100 text-green-800 border-green-300",
  cancelled: "bg-gray-100 text-gray-600 border-gray-300",
};

interface CaseOption { id: number; patientName: string; kind: "case" | "waiting" }

const isTodayCairo = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) ===
  new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });

export function ServiceRequestsPage({ type, icon: Icon }: { type: ServiceType; icon: ComponentType<{ className?: string }> }) {
  const [requests, setRequests] = useState<ServiceRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [caseOptions, setCaseOptions] = useState<CaseOption[]>([]);
  const [linkValue, setLinkValue] = useState("free");
  const [patientName, setPatientName] = useState("");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [saving, setSaving] = useState(false);
  const [doneTarget, setDoneTarget] = useState<ServiceRequest | null>(null);
  const [resultText, setResultText] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await apiGet<ServiceRequest[]>(`/api/service-requests?type=${type}`);
      setRequests(rows ?? []);
    } catch (e: any) {
      toast.error(e?.message ?? `تعذر تحميل طلبات ${SERVICE_LABEL[type]}`);
    } finally {
      setLoading(false);
    }
  }, [type]);

  useEffect(() => { void load(); }, [load]);

  const stats = useMemo(() => ({
    pending: requests.filter(r => r.status === "pending").length,
    inProgress: requests.filter(r => r.status === "in_progress").length,
    doneToday: requests.filter(r => r.status === "done" && isTodayCairo(r.updatedAt)).length,
  }), [requests]);

  const visible = statusFilter === "all" ? requests : requests.filter(r => r.status === statusFilter);

  const openCreate = async () => {
    setCreateOpen(true);
    // Linked-case picker: active inpatients + waiting emergency cases.
    try {
      const cases = await apiGet<any[]>("/api/cases").catch(() => []);
      const waiting = await apiGet<any[]>("/api/waiting-cases").catch(() => []);
      setCaseOptions([
        ...(cases ?? []).filter(c => c.status !== "discharged").map(c => ({ id: c.id, patientName: c.patientName, kind: "case" as const })),
        ...(waiting ?? []).filter(c => c.status === "waiting").map(c => ({ id: c.id, patientName: c.patientName, kind: "waiting" as const })),
      ]);
    } catch { setCaseOptions([]); }
  };

  const create = async () => {
    if (!title.trim()) { toast.error(`${SERVICE_TITLE_LABEL[type]} مطلوب`); return; }
    const body: Record<string, unknown> = { type, title: title.trim(), details: details.trim() || undefined };
    if (linkValue.startsWith("case:")) body.caseId = Number(linkValue.slice(5));
    else if (linkValue.startsWith("waiting:")) body.waitingCaseId = Number(linkValue.slice(8));
    else {
      if (!patientName.trim()) { toast.error("اسم المريض مطلوب أو اختر حالة مرتبطة"); return; }
      body.patientName = patientName.trim();
    }
    setSaving(true);
    try {
      await apiPost("/api/service-requests", body);
      toast.success(`تم إنشاء طلب ${SERVICE_LABEL[type]}`);
      setCreateOpen(false);
      setLinkValue("free"); setPatientName(""); setTitle(""); setDetails("");
      await load();
    } catch (e: any) {
      toast.error(e?.message ?? "تعذر إنشاء الطلب");
    } finally { setSaving(false); }
  };

  const patch = async (id: number, body: Record<string, unknown>, success: string) => {
    try {
      await apiPatch(`/api/service-requests/${id}`, body);
      toast.success(success);
      await load();
    } catch (e: any) { toast.error(e?.message ?? "تعذر تحديث الطلب"); }
  };

  const remove = async (id: number) => {
    try {
      await apiDelete(`/api/service-requests/${id}`);
      toast.success("تم حذف الطلب");
      await load();
    } catch (e: any) { toast.error(e?.message ?? "تعذر حذف الطلب"); }
  };

  return (
    <div dir="rtl" className="space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Icon className="h-6 w-6" /> {SERVICE_LABEL[type]}
        </h1>
        <div className="flex items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-40"><SelectValue placeholder="كل الحالات" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">كل الحالات</SelectItem>
              <SelectItem value="pending">معلّق</SelectItem>
              <SelectItem value="in_progress">قيد التنفيذ</SelectItem>
              <SelectItem value="done">تم</SelectItem>
              <SelectItem value="cancelled">ملغي</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="ml-2 h-4 w-4" /> تحديث
          </Button>
          <Button onClick={() => void openCreate()}>
            <Plus className="ml-2 h-4 w-4" /> طلب جديد
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">طلبات معلّقة</CardTitle></CardHeader>
          <CardContent className="text-3xl font-bold">{stats.pending}</CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">قيد التنفيذ</CardTitle></CardHeader>
          <CardContent className="text-3xl font-bold">{stats.inProgress}</CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">تم اليوم</CardTitle></CardHeader>
          <CardContent className="text-3xl font-bold">{stats.doneToday}</CardContent></Card>
      </div>

      <Card>
        <CardHeader><CardTitle>طلبات {SERVICE_LABEL[type]} ({visible.length})</CardTitle></CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-muted-foreground">جارٍ التحميل…</p>
          ) : visible.length === 0 ? (
            <p className="text-muted-foreground">لا توجد طلبات بعد.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>الوقت</TableHead>
                  <TableHead>المريض</TableHead>
                  <TableHead>{SERVICE_TITLE_LABEL[type]}</TableHead>
                  <TableHead>تفاصيل</TableHead>
                  <TableHead>الحالة</TableHead>
                  <TableHead>النتيجة</TableHead>
                  <TableHead>إجراءات</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map(r => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">{formatDateTimeAr(r.createdAt)}</TableCell>
                    <TableCell>
                      {r.patientName}
                      {r.caseId ? <Badge variant="secondary" className="mr-2">حالة داخلية</Badge> : null}
                      {r.waitingCaseId ? <Badge variant="secondary" className="mr-2">طوارئ</Badge> : null}
                    </TableCell>
                    <TableCell className="font-medium">{r.title}</TableCell>
                    <TableCell className="max-w-xs whitespace-pre-wrap">{r.details || "—"}</TableCell>
                    <TableCell><Badge variant="outline" className={STATUS_CLASS[r.status] ?? ""}>{STATUS_LABEL[r.status] ?? r.status}</Badge></TableCell>
                    <TableCell className="max-w-xs whitespace-pre-wrap">{r.result || "—"}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        {r.status === "pending" && (
                          <Button size="sm" variant="outline" title="بدء التنفيذ" onClick={() => void patch(r.id, { status: "in_progress" }, "بدأ تنفيذ الطلب")}>
                            <Play className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {(r.status === "pending" || r.status === "in_progress") && (
                          <>
                            <Button size="sm" variant="outline" title="إتمام مع نتيجة" onClick={() => { setDoneTarget(r); setResultText(r.result ?? ""); }}>
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            </Button>
                            <Button size="sm" variant="outline" title="إلغاء الطلب" onClick={() => void patch(r.id, { status: "cancelled" }, "تم إلغاء الطلب")}>
                              <XCircle className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                        <ConfirmDialog
                          trigger={<Button size="sm" variant="outline" title="حذف الطلب"><Trash2 className="h-3.5 w-3.5" /></Button>}
                          title="حذف الطلب"
                          description={`سيتم حذف طلب «${r.title}» للمريض ${r.patientName} نهائيًا.`}
                          confirmLabel="حذف"
                          onConfirm={() => void remove(r.id)}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent dir="rtl">
          <DialogHeader><DialogTitle>طلب {SERVICE_LABEL[type]} جديد</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>المريض</Label>
              <Select value={linkValue} onValueChange={setLinkValue}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="free">اسم حر (غير مرتبط بحالة)</SelectItem>
                  {caseOptions.map(c => (
                    <SelectItem key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>
                      {c.patientName} — {c.kind === "case" ? "قسم داخلي" : "طوارئ"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {linkValue === "free" && (
              <div className="space-y-2">
                <Label>اسم المريض</Label>
                <Input value={patientName} onChange={e => setPatientName(e.target.value)} placeholder="اسم المريض" />
              </div>
            )}
            <div className="space-y-2">
              <Label>{SERVICE_TITLE_LABEL[type]}</Label>
              <Input value={title} onChange={e => setTitle(e.target.value)} placeholder={SERVICE_TITLE_LABEL[type]} />
            </div>
            <div className="space-y-2">
              <Label>تفاصيل (جرعة / ملاحظات)</Label>
              <Textarea value={details} onChange={e => setDetails(e.target.value)} rows={3} placeholder="اختياري" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>إلغاء</Button>
            <Button onClick={() => void create()} disabled={saving}>{saving ? "جارٍ الحفظ…" : "إنشاء الطلب"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={doneTarget !== null} onOpenChange={open => { if (!open) setDoneTarget(null); }}>
        <DialogContent dir="rtl">
          <DialogHeader><DialogTitle>إتمام الطلب — {doneTarget?.title}</DialogTitle></DialogHeader>
          <div className="space-y-2">
            <Label>النتيجة</Label>
            <Textarea value={resultText} onChange={e => setResultText(e.target.value)} rows={4} placeholder="اكتب النتيجة (اختياري)" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDoneTarget(null)}>إلغاء</Button>
            <Button onClick={async () => {
              if (!doneTarget) return;
              await patch(doneTarget.id, { status: "done", result: resultText.trim() || undefined }, "تم إتمام الطلب");
              setDoneTarget(null);
            }}>إتمام</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
