import { useCallback, useEffect, useState } from "react";
import { FlaskConical, Plus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { apiGet, apiPost } from "@/lib/api";
import { formatDateTimeAr } from "@/lib/constants";
import { SERVICE_LABEL, SERVICE_TITLE_LABEL, STATUS_LABEL, type ServiceRequest, type ServiceType } from "@/components/service-requests-page";

/** Pharmacy/radiology/lab requests linked to one inpatient case, with quick add. */
export function CaseServiceRequests({ caseId }: { caseId: number }) {
  const [requests, setRequests] = useState<ServiceRequest[]>([]);
  const [type, setType] = useState<ServiceType>("lab");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const rows = await apiGet<ServiceRequest[]>(`/api/service-requests?caseId=${caseId}`);
      setRequests(rows ?? []);
    } catch { setRequests([]); }
  }, [caseId]);

  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    if (!title.trim()) { toast.error(`${SERVICE_TITLE_LABEL[type]} مطلوب`); return; }
    setSaving(true);
    try {
      await apiPost("/api/service-requests", { type, caseId, title: title.trim(), details: details.trim() || undefined });
      toast.success(`تم إنشاء طلب ${SERVICE_LABEL[type]}`);
      setTitle(""); setDetails("");
      await load();
    } catch (e: any) {
      toast.error(e?.message ?? "تعذر إنشاء الطلب");
    } finally { setSaving(false); }
  };

  return (
    <Card className="border-violet-100 bg-violet-50/30">
      <CardHeader className="pb-2 pt-4">
        <CardTitle className="text-sm flex items-center gap-2 text-violet-700">
          <FlaskConical className="h-4 w-4" /> طلبات الصيدلية والأشعة والمعمل ({requests.length})
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {requests.length === 0 ? (
          <p className="text-sm text-muted-foreground">لا توجد طلبات مرتبطة بهذه الحالة بعد.</p>
        ) : (
          <ul className="space-y-2">
            {requests.map(r => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border bg-background p-2 text-sm">
                <Badge variant="secondary">{SERVICE_LABEL[r.type]}</Badge>
                <span className="font-medium">{r.title}</span>
                {r.details ? <span className="text-muted-foreground">— {r.details}</span> : null}
                <Badge variant="outline">{STATUS_LABEL[r.status] ?? r.status}</Badge>
                {r.result ? <span>النتيجة: {r.result}</span> : null}
                <span className="mr-auto text-xs text-muted-foreground">{formatDateTimeAr(r.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 md:grid-cols-[160px_1fr_1fr_auto] md:items-end">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">القسم</Label>
            <Select value={type} onValueChange={v => setType(v as ServiceType)}>
              <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="pharmacy">الصيدلية</SelectItem>
                <SelectItem value="radiology">الأشعة</SelectItem>
                <SelectItem value="lab">المعمل</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">{SERVICE_TITLE_LABEL[type]}</Label>
            <Input className="h-8 text-sm" value={title} onChange={e => setTitle(e.target.value)} placeholder={SERVICE_TITLE_LABEL[type]} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">تفاصيل</Label>
            <Input className="h-8 text-sm" value={details} onChange={e => setDetails(e.target.value)} placeholder="جرعة / ملاحظات (اختياري)" />
          </div>
          <Button size="sm" onClick={() => void add()} disabled={saving}>
            <Plus className="ml-1 h-4 w-4" /> {saving ? "جارٍ الحفظ…" : "إضافة طلب"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
