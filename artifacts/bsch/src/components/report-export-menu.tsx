/**
 * One export menu for every report page — replaces the scattered
 * Word / PDF / "عرض PDF" / "حفظ PDF" / طباعة buttons (the two PDF buttons
 * did the same thing, and the preview's own save/print buttons did too).
 *
 * The menu offers: طباعة · PDF (ملف حقيقي) · Word · صورة PNG · مشاركة
 * واتساب (يختار المستخدم الصيغة: صورة / PDF / Word).
 *
 * Anti-duplication: while a file is being generated every action is
 * disabled, so double-clicking cannot produce two downloads.
 */
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  ChevronDown,
  FileDown,
  FileText,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Printer,
  Share2,
} from "lucide-react";
import { toast } from "sonner";
import {
  downloadReportImage,
  downloadReportPdf,
  downloadReportWord,
  printReport,
  shareReportOnWhatsApp,
  type ReportExportOptions,
  type ReportFormat,
} from "@/lib/report-export";

export interface ReportExportExtraAction {
  key: string;
  label: string;
  icon?: ReactNode;
  onClick: () => void | Promise<void>;
  disabled?: boolean;
}

export interface ReportExportMenuProps {
  /** Title shown in the WhatsApp message and used for file names. */
  title: string;
  /** File-name base without extension, e.g. "daily-report-2026-12-01". */
  filenameBase: string;
  /** Builds the report HTML (same string for PDF, Word, image, WhatsApp). */
  getHtml: () => string;
  logoBase64?: string | null;
  watermarkBase64?: string | null;
  disabled?: boolean;
  /** Custom print action (default: print the built HTML in a print window). */
  onPrint?: () => void;
  /** Custom Word export (default: generic Word file from the same HTML). */
  onWord?: () => void;
  /** Extra actions (e.g. Excel) shown at the bottom of the menu. */
  extraActions?: ReportExportExtraAction[];
  size?: "sm" | "default";
}

type BusyKind = "pdf" | "word" | "image" | "whatsapp" | null;

const FORMAT_LABELS: Record<ReportFormat, string> = {
  image: "صورة PNG",
  pdf: "ملف PDF",
  word: "ملف Word",
};

export function ReportExportMenu({
  title,
  filenameBase,
  getHtml,
  logoBase64,
  watermarkBase64,
  disabled,
  onPrint,
  onWord,
  extraActions,
  size = "sm",
}: ReportExportMenuProps) {
  const [busy, setBusy] = useState<BusyKind>(null);
  const [whatsappOpen, setWhatsappOpen] = useState(false);
  const [waFormat, setWaFormat] = useState<ReportFormat>("image");
  const [waPhone, setWaPhone] = useState("");
  const [waMessage, setWaMessage] = useState("");
  const [waFallbackUrl, setWaFallbackUrl] = useState<string | null>(null);

  const opts: ReportExportOptions = { title, logoBase64, watermarkBase64 };
  const menuDisabled = disabled || busy !== null;

  const run = async (kind: Exclude<BusyKind, null>, fn: () => Promise<void> | void) => {
    if (busy) return;
    setBusy(kind);
    try {
      await fn();
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        toast.error(e?.message ? `تعذر التصدير: ${e.message}` : "تعذر التصدير، حاول مرة أخرى");
      }
    } finally {
      setBusy(null);
    }
  };

  const handlePrint = () => {
    if (onPrint) onPrint();
    else printReport(getHtml(), opts);
  };

  const handlePdf = () => run("pdf", async () => {
    await downloadReportPdf(getHtml(), filenameBase, opts);
    toast.success("تم تنزيل ملف PDF");
  });

  const handleWord = () => run("word", async () => {
    if (onWord) onWord();
    else downloadReportWord(getHtml(), filenameBase);
    toast.success("تم تنزيل ملف Word");
  });

  const handleImage = () => run("image", async () => {
    await downloadReportImage(getHtml(), filenameBase, opts);
    toast.success("تم تنزيل الصورة");
  });

  const openWhatsapp = () => {
    setWaMessage(title);
    setWaFallbackUrl(null);
    setWhatsappOpen(true);
  };

  const handleWhatsappShare = () => run("whatsapp", async () => {
    const outcome = await shareReportOnWhatsApp(getHtml(), filenameBase, waFormat, {
      ...opts,
      phone: waPhone,
      message: waMessage || title,
    });
    if (outcome.kind === "shared") {
      toast.success("تمت المشاركة — اختر واتساب من قائمة المشاركة");
      setWhatsappOpen(false);
    } else {
      // Browser cannot share files: file downloaded, chat opens on demand.
      setWaFallbackUrl(outcome.whatsappUrl);
      toast.success("تم تحميل الملف — افتح واتساب وارفق الملف المحمّل");
    }
  });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size={size}
            className="gap-1"
            disabled={menuDisabled}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
            {busy ? "جاري التجهيز..." : "تصدير ومشاركة"}
            <ChevronDown className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={handlePrint} disabled={menuDisabled}>
            <Printer className="h-4 w-4 ml-2" /> طباعة
          </DropdownMenuItem>
          <DropdownMenuItem onClick={handlePdf} disabled={menuDisabled}>
            <FileDown className="h-4 w-4 ml-2" /> PDF
          </DropdownMenuItem>
          <DropdownMenuItem onClick={handleWord} disabled={menuDisabled}>
            <FileText className="h-4 w-4 ml-2" /> Word
          </DropdownMenuItem>
          <DropdownMenuItem onClick={handleImage} disabled={menuDisabled}>
            <ImageIcon className="h-4 w-4 ml-2" /> حفظ كصورة (PNG)
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={openWhatsapp} disabled={menuDisabled}>
            <MessageCircle className="h-4 w-4 ml-2" /> مشاركة واتساب...
          </DropdownMenuItem>
          {extraActions && extraActions.length > 0 && (
            <>
              <DropdownMenuSeparator />
              {extraActions.map((a) => (
                <DropdownMenuItem
                  key={a.key}
                  onClick={() => void a.onClick()}
                  disabled={menuDisabled || a.disabled}
                >
                  {a.icon}
                  {a.label}
                </DropdownMenuItem>
              ))}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={whatsappOpen} onOpenChange={(open) => { if (!open) setWhatsappOpen(false); }}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageCircle className="h-5 w-5 text-green-600" /> مشاركة التقرير على واتساب
            </DialogTitle>
            <DialogDescription>
              اختر الصيغة، وسيُرسل التقرير كملف مرفق.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label>الصيغة</Label>
              <RadioGroup
                value={waFormat}
                onValueChange={(v) => setWaFormat(v as ReportFormat)}
                className="flex gap-2 flex-wrap"
              >
                {(["image", "pdf", "word"] as ReportFormat[]).map((f) => (
                  <label
                    key={f}
                    className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm cursor-pointer ${waFormat === f ? "border-primary bg-primary/5 font-medium" : ""}`}
                  >
                    <RadioGroupItem value={f} />
                    {FORMAT_LABELS[f]}
                  </label>
                ))}
              </RadioGroup>
            </div>

            <div className="space-y-2">
              <Label htmlFor="wa-phone">رقم واتساب (اختياري)</Label>
              <Input
                id="wa-phone"
                dir="ltr"
                inputMode="tel"
                placeholder="05xxxxxxxx — اتركه فارغاً لاختيار جهة اتصال"
                value={waPhone}
                onChange={(e) => setWaPhone(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="wa-message">الرسالة</Label>
              <Input
                id="wa-message"
                value={waMessage}
                onChange={(e) => setWaMessage(e.target.value)}
                placeholder={title}
              />
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              على الموبايل: سيُفتح واتساب والملف مرفق جاهز للإرسال. على الكمبيوتر
              أو المتصفحات التي لا تدعم المشاركة المباشرة: سيُحمَّل الملف وتُفتح
              المحادثة — أرفق الملف المحمّل يدوياً.
            </p>

            {waFallbackUrl && (
              <Button
                className="w-full bg-green-600 hover:bg-green-700"
                onClick={() => window.open(waFallbackUrl, "_blank")}
              >
                <MessageCircle className="h-4 w-4 ml-2" /> فتح واتساب الآن
              </Button>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setWhatsappOpen(false)} disabled={busy !== null}>
              إلغاء
            </Button>
            <Button
              className="bg-green-600 hover:bg-green-700"
              onClick={() => void handleWhatsappShare()}
              disabled={busy !== null}
            >
              {busy === "whatsapp" ? (
                <><Loader2 className="h-4 w-4 ml-2 animate-spin" /> جاري التجهيز...</>
              ) : (
                <><MessageCircle className="h-4 w-4 ml-2" /> {waFallbackUrl ? "إعادة تجهيز الملف" : "مشاركة"}</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
