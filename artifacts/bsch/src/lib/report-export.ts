/**
 * Unified report export — one code path for every report page.
 *
 * Every report (dashboard groups, departments, discharge history, incident
 * reports, OVR reports, occupancy, respiration, waiting lists, outpatient
 * queues/reports, daily reports) exports the same way:
 *   طباعة (print window) · PDF (a real downloadable file) · Word (.doc)
 *   · صورة PNG · مشاركة واتساب (صورة / PDF / Word)
 *
 * Why this exists: the old flow had two PDF buttons ("عرض PDF" and
 * "حفظ PDF مباشر") that did exactly the same thing — both opened the same
 * in-app preview whose own "حفظ PDF" and "طباعة" buttons also did the same
 * thing (open the browser print dialog). Nothing ever produced a real PDF
 * file, and pop-up blockers could break the whole flow. This module
 * renders the report HTML to a real PNG (html-to-image) and builds a real
 * multi-page PDF file from it (jsPDF), so "PDF" finally means a file.
 *
 * WhatsApp honesty note: wa.me links cannot carry a file attachment — they
 * only open a chat with pre-filled text. So sharing a file to WhatsApp
 * uses the device share sheet (navigator.share with files) when the
 * browser supports it (mobile: WhatsApp opens with the file attached);
 * otherwise the file is downloaded and the WhatsApp chat is opened so the
 * user attaches the downloaded file manually.
 */
import { toPng } from "html-to-image";
import { jsPDF } from "jspdf";
import { toast } from "sonner";
import { buildWordDocument, exportWordDoc } from "@/lib/word-export";

export type ReportFormat = "image" | "pdf" | "word";

export interface ReportExportOptions {
  title: string;
  logoBase64?: string | null;
  watermarkBase64?: string | null;
}

/* ------------------------------------------------------------------ */
/* Filenames                                                           */
/* ------------------------------------------------------------------ */

export function sanitizeFilename(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "report"
  );
}

export function withExtension(base: string, ext: string): string {
  const clean = sanitizeFilename(base);
  return clean.toLowerCase().endsWith(ext) ? clean : `${clean}${ext}`;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/* ------------------------------------------------------------------ */
/* Print (paper) — the reliable browser print window                   */
/* ------------------------------------------------------------------ */

export function buildPdfDocument(
  htmlBody: string,
  title: string,
  logoBase64?: string | null,
  watermarkBase64?: string | null,
) {
  const logoHtml = logoBase64
    ? `<div class="report-logo"><img src="${logoBase64}" alt="logo" /></div>`
    : "";
  const watermarkHtml = watermarkBase64
    ? `<div class="watermark" style="background-image:url('${watermarkBase64}')"></div>`
    : "";
  return `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="utf-8"/>
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { background: #fff; }
    body { font-family: 'Arial Unicode MS','Calibri','Tahoma',Arial,sans-serif; direction: rtl; font-size: 9.5pt; color: #000; margin: 0; padding: 0; }
    .watermark { position: fixed; inset: 0; background-repeat: no-repeat; background-position: center; background-size: 28%; opacity: .075; pointer-events: none; z-index: 0; }
    body > *:not(.watermark) { position: relative; z-index: 1; }
    .report-logo { text-align: center; height: 34pt; margin-bottom: 3pt; }
    .report-logo img { height: 30pt; max-width: 120pt; object-fit: contain; }
    table { border-collapse: collapse; width: 100%; margin-bottom: 8pt; page-break-inside: auto; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; page-break-after: auto; }
    td, th { border: 1px solid #000; padding: 3px 6px; text-align: right; vertical-align: top; }
    th { background-color: #d9e1f2 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; font-weight: bold; }
    tr:nth-child(even) td { background-color: #f5f5f5 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .header { text-align: center; border-bottom: 2px solid #000; padding-bottom: 6pt; margin-bottom: 10pt; }
    h2, h3 { text-align: center; margin: 3pt 0; }
    p { margin: 2pt 0; }
    .details { font-size: 11pt; line-height: 1.8; }
    .cases-title { text-align: center; border: 1px solid #000; padding: 6px; margin: 8px 0; }
    .signatures { display: flex; justify-content: space-between; margin-top: 36pt; text-align: center; font-size: 9pt; }
    .signatures div { display: flex; flex-direction: column; min-width: 120pt; }
    .signatures span { height: 18pt; border-bottom: 1px solid #000; margin-bottom: 3pt; }
    .signatures small { margin-top: 3pt; }
    @page { size: A4 landscape; margin: 1cm 0.8cm; }
  </style>
</head>
<body>${watermarkHtml}${logoHtml}${htmlBody}</body>
</html>`;
}

export function openPrintWindow(doc: string, onError?: () => void) {
  const printWindow = window.open("", "_blank");
  if (!printWindow) {
    onError?.();
    return;
  }
  printWindow.document.open();
  printWindow.document.write(doc);
  printWindow.document.close();
  const print = () => {
    try {
      printWindow.focus();
      printWindow.print();
    } catch {
      onError?.();
    }
  };
  if (printWindow.document.readyState === "complete") window.setTimeout(print, 250);
  else
    printWindow.addEventListener("load", () => window.setTimeout(print, 250), { once: true });
}

/** Print the report HTML in a dedicated print window (paper or Save as PDF). */
export function printReport(htmlBody: string, opts: ReportExportOptions) {
  openPrintWindow(
    buildPdfDocument(htmlBody, opts.title, opts.logoBase64, opts.watermarkBase64),
    () => toast.error("تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة لهذا الموقع ثم حاول مرة أخرى."),
  );
}

/* ------------------------------------------------------------------ */
/* Render the report HTML to a PNG (used for image + real PDF)         */
/* ------------------------------------------------------------------ */

/** Scoped styles for the off-screen render root (mirrors the print CSS). */
const RENDER_CSS = `
.report-render-root { direction: rtl; background: #fff; color: #000; font-family: 'Arial Unicode MS','Calibri','Tahoma',Arial,sans-serif; font-size: 13px; line-height: 1.6; padding: 28px 32px; box-sizing: border-box; position: relative; }
.report-render-root * { box-sizing: border-box; }
.report-render-root .report-logo { text-align: center; margin-bottom: 6px; }
.report-render-root .report-logo img { height: 56px; max-width: 220px; object-fit: contain; }
.report-render-root .watermark { position: absolute; inset: 0; background-repeat: no-repeat; background-position: center; background-size: 28%; opacity: .075; pointer-events: none; }
.report-render-root .header { text-align: center; border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 14px; }
.report-render-root h2, .report-render-root h3, .report-render-root h4 { text-align: center; margin: 5px 0; }
.report-render-root p { margin: 3px 0; }
.report-render-root table { border-collapse: collapse; width: 100%; margin-bottom: 12px; }
.report-render-root th, .report-render-root td { border: 1px solid #000; padding: 4px 8px; text-align: right; vertical-align: top; }
.report-render-root th { background: #d9e1f2; font-weight: bold; }
.report-render-root tr:nth-child(even) td { background: #f5f5f5; }
.report-render-root .details { font-size: 13px; line-height: 1.8; }
.report-render-root .cases-title { text-align: center; border: 1px solid #000; padding: 8px; margin: 12px 0 8px; }
.report-render-root .signatures { display: flex; justify-content: space-between; margin-top: 48px; text-align: center; font-size: 11px; }
.report-render-root .signatures div { display: flex; flex-direction: column; min-width: 150px; }
.report-render-root .signatures span { height: 24px; border-bottom: 1px solid #000; margin-bottom: 4px; }
.report-render-root .signatures small { margin-top: 4px; }
`;

/** Render the report HTML into a PNG data URL (A4-landscape width, 2x).
 *
 * The render node must live in a normal on-screen position: html-to-image
 * copies the node's computed styles into the SVG it renders, so the old
 * off-screen trick (`position:fixed; left:-10000px` on the node itself)
 * shifted the content 10000px out of the image and produced a blank white
 * PNG (and blank PDF pages, which are sliced from the same image). The
 * hiding now lives on an outer wrapper only — in the viewport but
 * transparent (mobile browsers skip painting content placed off-screen,
 * which is why the off-screen wrapper alone is not enough) — while the
 * node passed to toPng sits at a normal position and opacity; the <style>
 * travels inside the node so the clone carries its styles with it. */
export async function renderReportPng(
  htmlBody: string,
  opts: ReportExportOptions,
): Promise<string> {
  const wrapper = document.createElement("div");
  wrapper.style.cssText =
    "position:fixed;top:0;left:0;width:1122px;z-index:-1;opacity:0;pointer-events:none;";
  const root = document.createElement("div");
  root.className = "report-render-root";
  const logoHtml = opts.logoBase64
    ? `<div class="report-logo"><img src="${opts.logoBase64}" alt="logo" /></div>`
    : "";
  const watermarkHtml = opts.watermarkBase64
    ? `<div class="watermark" style="background-image:url('${opts.watermarkBase64}')"></div>`
    : "";
  root.innerHTML = `<style>${RENDER_CSS}</style>${watermarkHtml}${logoHtml}${htmlBody}`;
  wrapper.appendChild(root);
  document.body.appendChild(wrapper);
  try {
    if (document.fonts) await document.fonts.ready;
    await new Promise((r) => window.setTimeout(r, 200));
    const dataUrl = await toPng(root, { pixelRatio: 2, backgroundColor: "#ffffff" });
    await assertNotBlank(dataUrl);
    return dataUrl;
  } finally {
    wrapper.remove();
  }
}

/** Reject a blank (all-white) render instead of silently sharing or
 *  downloading an empty image — a real report always has text, borders
 *  and coloured headers, so almost-white means the render failed. */
async function assertNotBlank(dataUrl: string): Promise<void> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("تعذر فحص الصورة المولّدة"));
    img.src = dataUrl;
  });
  const scale = Math.min(1, 200 / img.naturalWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let nonWhite = 0;
  const total = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) nonWhite++;
  }
  if (nonWhite / total < 0.002) throw new Error("الصورة الناتجة فارغة — أعد المحاولة");
}

async function dataUrlToImage(dataUrl: string): Promise<HTMLImageElement> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("تعذر تجهيز صورة التقرير"));
    img.src = dataUrl;
  });
  return img;
}

/** Build a real multi-page PDF (A4 landscape) from the report HTML. */
export async function buildReportPdfBlob(
  htmlBody: string,
  opts: ReportExportOptions,
): Promise<Blob> {
  const dataUrl = await renderReportPng(htmlBody, opts);
  const img = await dataUrlToImage(dataUrl);
  // A4 landscape, 10mm margins → 277mm wide, 190mm tall usable.
  const pxPerMm = img.width / 277;
  const pageHeightPx = Math.floor(190 * pxPerMm);
  const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  let rendered = 0;
  let page = 0;
  while (rendered < img.height) {
    const sliceHeight = Math.min(pageHeightPx, img.height - rendered);
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = sliceHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("تعذر تجهيز ملف PDF");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, rendered, img.width, sliceHeight, 0, 0, img.width, sliceHeight);
    if (page > 0) pdf.addPage();
    pdf.addImage(canvas.toDataURL("image/png"), "PNG", 10, 10, 277, sliceHeight / pxPerMm);
    rendered += sliceHeight;
    page++;
  }
  return pdf.output("blob");
}

/** Download the report as a real PDF file. */
export async function downloadReportPdf(
  htmlBody: string,
  filenameBase: string,
  opts: ReportExportOptions,
): Promise<void> {
  const blob = await buildReportPdfBlob(htmlBody, opts);
  downloadBlob(blob, withExtension(filenameBase, ".pdf"));
}

/** Download the report as a PNG image. */
export async function downloadReportImage(
  htmlBody: string,
  filenameBase: string,
  opts: ReportExportOptions,
): Promise<void> {
  const dataUrl = await renderReportPng(htmlBody, opts);
  const blob = await (await fetch(dataUrl)).blob();
  downloadBlob(blob, withExtension(filenameBase, ".png"));
}

/** Download the report as a Word (.doc) file. */
export function downloadReportWord(htmlBody: string, filenameBase: string): void {
  exportWordDoc(htmlBody, withExtension(filenameBase, ".doc"));
}

/* ------------------------------------------------------------------ */
/* WhatsApp share                                                      */
/* ------------------------------------------------------------------ */

export type ShareOutcome =
  | { kind: "shared" }
  | { kind: "downloaded"; whatsappUrl: string };

/**
 * WhatsApp share always opens the CONTACT PICKER — never a saved number.
 * The link carries only the pre-filled text (api.whatsapp.com/send?text=…):
 * WhatsApp opens, the user picks any conversation, and the text sits in
 * the message box editable before sending. (wa.me cannot do this: it
 * requires a phone number in the URL.)
 */
function buildWhatsappUrl(text: string): string {
  return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
}

/**
 * Open WhatsApp with a pre-filled TEXT message (no file) — the user picks
 * the conversation in WhatsApp and can edit the text before sending.
 */
export function shareTextOnWhatsApp(text: string): void {
  window.open(buildWhatsappUrl(text), "_blank");
}

/**
 * Share the report on WhatsApp as an image, PDF or Word file.
 * Returns "shared" when the device share sheet took the file (WhatsApp
 * opens with the file attached), or "downloaded" with a WhatsApp URL when
 * the browser cannot share files — the file is downloaded and the caller
 * should let the user open the chat and attach it manually.
 */
export async function shareReportOnWhatsApp(
  htmlBody: string,
  filenameBase: string,
  format: ReportFormat,
  opts: ReportExportOptions & { message?: string },
): Promise<ShareOutcome> {
  const text = opts.message?.trim() || opts.title;
  const whatsappUrl = buildWhatsappUrl(text);
  let file: File;
  if (format === "image") {
    const dataUrl = await renderReportPng(htmlBody, opts);
    const blob = await (await fetch(dataUrl)).blob();
    file = new File([blob], withExtension(filenameBase, ".png"), { type: "image/png" });
  } else if (format === "pdf") {
    const blob = await buildReportPdfBlob(htmlBody, opts);
    file = new File([blob], withExtension(filenameBase, ".pdf"), { type: "application/pdf" });
  } else {
    const doc = buildWordDocument(htmlBody);
    file = new File(["\uFEFF" + doc], withExtension(filenameBase, ".doc"), {
      type: "application/msword",
    });
  }

  const shareData: ShareData = { files: [file], text, title: opts.title };
  if (typeof navigator.share === "function" && navigator.canShare?.(shareData)) {
    try {
      await navigator.share(shareData);
      return { kind: "shared" };
    } catch (e: any) {
      // User cancelled the sheet → nothing to do; anything else → fallback.
      if (e?.name === "AbortError") throw e;
    }
  }
  downloadBlob(file, file.name);
  return { kind: "downloaded", whatsappUrl };
}
