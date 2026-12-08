import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectFileType, safeFilename } from "./fileType.js";

const b = (...parts: (number[] | string)[]) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : Buffer.from(p))));

describe("detectFileType", () => {
  it("recognises allowed formats by their bytes", () => {
    assert.equal(detectFileType(b("%PDF-1.7\n..."), "x")?.contentType, "application/pdf");
    assert.equal(detectFileType(b([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]), "x")?.contentType, "image/png");
    assert.equal(detectFileType(b([0xff, 0xd8, 0xff, 0xe0]), "x")?.contentType, "image/jpeg");
    assert.equal(detectFileType(b("RIFF", [0, 0, 0, 0], "WEBPVP8 "), "x")?.contentType, "image/webp");
  });

  it("accepts Office files only when both the name and the ZIP contents say so", () => {
    const docx = b([0x50, 0x4b, 0x03, 0x04], "....[Content_Types].xml...");
    assert.equal(detectFileType(docx, "essay.DOCX")?.ext, "docx");
    assert.equal(detectFileType(docx, "essay.zip"), null);
    assert.equal(detectFileType(b([0x50, 0x4b, 0x03, 0x04], "plain zip"), "essay.docx"), null);
  });

  it("refuses everything else whatever the name claims", () => {
    assert.equal(detectFileType(b("<html><script>alert(1)</script>"), "homework.pdf"), null);
    assert.equal(detectFileType(b("MZ\x90\x00"), "photo.jpg"), null);
    assert.equal(detectFileType(b(""), "empty.pdf"), null);
  });
});

describe("safeFilename", () => {
  const pdf = { contentType: "application/pdf", ext: "pdf" };
  it("strips paths and control characters and forces the verified extension", () => {
    assert.equal(safeFilename("../../etc/passwd", pdf), "passwd.pdf");
    assert.equal(safeFilename("C:\\Users\\me\\Report\u0007.PDF", pdf), "Report.pdf");
    assert.equal(safeFilename("report.pdf.exe", pdf), "report.pdf.pdf");
    assert.equal(safeFilename("   ", pdf), "file.pdf");
    assert.equal(safeFilename("नेपाली.pdf", pdf), "नेपाली.pdf");
    assert.equal(safeFilename("a".repeat(300), pdf).length, 124);
  });
});
