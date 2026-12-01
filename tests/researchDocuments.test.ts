import assert from "node:assert/strict";
import test from "node:test";
import { isSupportedResearchDocumentUrl } from "../src/researchDocuments.ts";

test("accepts supported public HTTPS research document formats", () => {
  const paths = [
    "/annual-report.pdf",
    "/brief.docx",
    "/financials.xlsx",
    "/financials.xlsm",
    "/financials.xlsb",
    "/legacy.xls",
    "/data.et",
    "/data.ods",
    "/notes.odt",
    "/records.csv",
    "/feed.xml",
    "/report.numbers",
    "/results.json",
    "/readme.md",
    "/notes.txt"
  ];

  for (const path of paths) {
    const result = isSupportedResearchDocumentUrl(
      `https://research.example${path}?download=1`
    );
    assert.equal(result?.pathname, path);
  }
});

test("accepts uppercase extensions and preserves the original URL", () => {
  const value = "https://research.example/Report.PDF?download=1";
  assert.equal(isSupportedResearchDocumentUrl(value)?.toString(), value);
});

test("rejects non-public, non-HTTPS, and unsupported URLs", () => {
  const rejected = [
    "http://research.example/report.pdf",
    "https://127.0.0.1/report.pdf",
    "https://localhost/report.pdf",
    "https://user:password@research.example/report.pdf",
    "https://research.example/photo.png",
    "https://research.example/report.pdf.exe",
    "https://research.example/download?id=report.pdf"
  ];

  for (const value of rejected) {
    assert.equal(isSupportedResearchDocumentUrl(value), null, value);
  }
});
