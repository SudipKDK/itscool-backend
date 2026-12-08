/**
 * Upload allow-list decided by the file's own bytes, never the client's Content-Type or name:
 * a renamed .html or .exe is refused, and what we store is labelled with the type we verified.
 */

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

type Kind = { contentType: string; ext: string };

const OOXML: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const startsWith = (b: Buffer, bytes: number[], offset = 0) => bytes.every((x, i) => b[offset + i] === x);
const extOf = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "";

/** The verified type, or null when the bytes aren't one of the allowed formats. */
export function detectFileType(buf: Buffer, filename: string): Kind | null {
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { contentType: "application/pdf", ext: "pdf" }; // %PDF-
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { contentType: "image/png", ext: "png" };
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { contentType: "image/jpeg", ext: "jpg" };
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8)) return { contentType: "image/webp", ext: "webp" };
  // Office documents are ZIPs; the name picks which one, the [Content_Types].xml entry proves it is Office.
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) {
    const ext = extOf(filename);
    const contentType = OOXML[ext];
    if (contentType && buf.subarray(0, 8192).includes("[Content_Types].xml")) return { contentType, ext };
  }
  return null;
}

/**
 * A safe display/download name: no path parts or control characters, bounded length, and an
 * extension matching the verified type (so "report.pdf.exe" can't masquerade).
 */
export function safeFilename(name: string, kind: Kind): string {
  const base = (name.split(/[\\/]/).pop() ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .trim()
    .slice(0, 120);
  return `${base || "file"}.${kind.ext}`;
}

export const ALLOWED_UPLOADS = "PDF, PNG, JPEG, WebP, Word (.docx), Excel (.xlsx) or PowerPoint (.pptx)";
