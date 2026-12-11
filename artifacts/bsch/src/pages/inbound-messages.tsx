import { useCallback, useEffect, useState } from "react";
import { Inbox, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { apiGet } from "@/lib/api";
import { formatDateTimeAr } from "@/lib/constants";

interface InboundMessage {
  id: number;
  channel: string;
  senderId: string;
  senderName: string | null;
  body: string | null;
  status: string;
  createdAt: string;
}

interface BookingRequest {
  id: number;
  channel: string;
  senderId: string | null;
  rawText: string;
  extractedJson: string;
  missingFieldsJson: string;
  status: string;
  createdAt: string;
}

const channelLabel = (channel: string) =>
  channel === "whatsapp" ? "واتساب" : channel === "telegram" ? "تيليجرام" : channel;

const statusLabel = (status: string) =>
  status === "needs_review" ? "جاهز للمراجعة"
  : status === "needs_data" ? "بيانات ناقصة"
  : status === "processed" ? "تمت المعالجة"
  : status;

function extractedSummary(json: string): string {
  try {
    const e = JSON.parse(json) as Record<string, unknown>;
    const parts = [
      e.patientName ? `الاسم: ${e.patientName}` : "",
      e.age ? `السن: ${e.age}` : "",
      e.phone ? `الهاتف: ${e.phone}` : "",
      e.clinicName ? `العيادة: ${e.clinicName}` : "",
      e.requestedDay ? `اليوم: ${e.requestedDay}` : "",
    ].filter(Boolean);
    return parts.length ? parts.join(" — ") : "لم يُستخرج شيء";
  } catch {
    return "—";
  }
}

export default function InboundMessages() {
  const [messages, setMessages] = useState<InboundMessage[]>([]);
  const [bookingRequests, setBookingRequests] = useState<BookingRequest[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGet<{ messages: InboundMessage[]; bookingRequests: BookingRequest[] }>("/api/messaging/inbound");
      setMessages(data.messages ?? []);
      setBookingRequests(data.bookingRequests ?? []);
    } catch {
      toast.error("تعذر تحميل الرسائل الواردة");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <div dir="rtl" className="space-y-6 p-4 sm:p-6">
      <div className="flex items-center justify-between">
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Inbox className="h-6 w-6" /> الرسائل الواردة
        </h1>
        <Button variant="outline" onClick={() => void load()} disabled={loading}>
          <RefreshCw className="ml-2 h-4 w-4" /> تحديث
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>رسائل واتساب وتيليجرام الواردة ({messages.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-muted-foreground">جارٍ التحميل…</p>
          ) : messages.length === 0 ? (
            <p className="text-muted-foreground">لا توجد رسائل واردة بعد.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>الوقت</TableHead>
                  <TableHead>القناة</TableHead>
                  <TableHead>المرسل</TableHead>
                  <TableHead>الرسالة</TableHead>
                  <TableHead>الحالة</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {messages.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="whitespace-nowrap">{formatDateTimeAr(m.createdAt)}</TableCell>
                    <TableCell><Badge variant="secondary">{channelLabel(m.channel)}</Badge></TableCell>
                    <TableCell className="whitespace-nowrap">{m.senderName ? `${m.senderName} (${m.senderId})` : m.senderId}</TableCell>
                    <TableCell className="max-w-md whitespace-pre-wrap">{m.body || "—"}</TableCell>
                    <TableCell>{statusLabel(m.status)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>طلبات الحجز المستخرجة من الرسائل ({bookingRequests.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-muted-foreground">جارٍ التحميل…</p>
          ) : bookingRequests.length === 0 ? (
            <p className="text-muted-foreground">لا توجد طلبات حجز بعد.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>الوقت</TableHead>
                  <TableHead>القناة</TableHead>
                  <TableHead>البيانات المستخرجة</TableHead>
                  <TableHead>النص الأصلي</TableHead>
                  <TableHead>الحالة</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bookingRequests.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">{formatDateTimeAr(r.createdAt)}</TableCell>
                    <TableCell><Badge variant="secondary">{channelLabel(r.channel)}</Badge></TableCell>
                    <TableCell className="max-w-md">{extractedSummary(r.extractedJson)}</TableCell>
                    <TableCell className="max-w-md whitespace-pre-wrap">{r.rawText || "—"}</TableCell>
                    <TableCell>{statusLabel(r.status)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
