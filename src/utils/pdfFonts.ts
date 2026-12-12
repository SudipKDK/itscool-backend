import { readFileSync } from "node:fs";

// Mukta covers Latin and Devanagari, so Nepali names render. Read once at import: a missing
// file fails at startup, not on the first download. The path works from both src/ and dist/.
const dir = new URL("../../assets/fonts/", import.meta.url);
const REGULAR = readFileSync(new URL("Mukta-Regular.ttf", dir));
const BOLD = readFileSync(new URL("Mukta-Bold.ttf", dir));

/** Registers the "regular" and "bold" fonts on a document and selects regular. */
export function useFonts(doc: PDFKit.PDFDocument): void {
  doc.registerFont("regular", REGULAR);
  doc.registerFont("bold", BOLD);
  doc.font("regular");
}
