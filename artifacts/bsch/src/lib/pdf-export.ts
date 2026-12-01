/**
 * Backwards-compatible PDF helpers. The real implementation lives in
 * `@/lib/report-export` — the old preview overlay is gone:
 *
 * `exportPDF` used to open an in-app preview whose "حفظ PDF" and "طباعة"
 * buttons both just opened the browser print dialog, and
 * `exportPDFDirect` in a browser did exactly the same thing — so every
 * page ended up with two identical PDF buttons and no real PDF file.
 * Both functions now download a real multi-page PDF file.
 */
import { downloadReportPdf } from "@/lib/report-export";

export {
  buildPdfDocument,
  openPrintWindow,
  printReport,
  downloadReportPdf,
  downloadReportImage,
  downloadReportWord,
  renderReportPng,
  buildReportPdfBlob,
} from "@/lib/report-export";

export async function exportPDF(
  htmlBody: string,
  title: string,
  logoBase64?: string | null,
  watermarkBase64?: string | null,
): Promise<void> {
  return downloadReportPdf(htmlBody, title, {
    title,
    logoBase64,
    watermarkBase64,
  });
}

/**
 * Kept for existing call sites: in a browser this is now the same real
 * PDF download as `exportPDF` (Electron still had a native save path,
 * which the browser never had — the preview it fell back to is gone).
 */
export async function exportPDFDirect(
  htmlBody: string,
  title: string,
  logoBase64?: string | null,
  watermarkBase64?: string | null,
): Promise<{ canceled: boolean; via: string }> {
  await downloadReportPdf(htmlBody, title, { title, logoBase64, watermarkBase64 });
  return { canceled: false, via: "file-download" };
}
