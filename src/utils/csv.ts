/**
 * CSV for spreadsheets (RFC 4180, CRLF rows). Two safety rules:
 * - fields with commas, quotes or line breaks are quoted, quotes doubled;
 * - cells a spreadsheet would run as a formula (=, +, -, @, tab, CR) get a leading apostrophe,
 *   so a student named "=HYPERLINK(...)" can't execute in the office's Excel ("CSV injection").
 *   Plain numbers are left alone so negative amounts stay numeric.
 */
type Cell = string | number | boolean | null | undefined | Date;

function cell(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  let s = v instanceof Date ? v.toISOString() : v;
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvRow = (values: Cell[]) => `${values.map(cell).join(",")}\r\n`;

/** UTF-8 byte-order mark: makes Excel read non-ASCII names (e.g. Devanagari) correctly. */
export const CSV_BOM = "﻿";
