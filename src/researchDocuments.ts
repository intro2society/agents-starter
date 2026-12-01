import { isPublicHttpsUrl } from "./webResearch.ts";

const SUPPORTED_DOCUMENT_EXTENSIONS = new Set([
  "pdf",
  "docx",
  "xlsx",
  "xlsm",
  "xlsb",
  "xls",
  "et",
  "ods",
  "odt",
  "csv",
  "xml",
  "numbers",
  "json",
  "md",
  "txt"
]);

export function isSupportedResearchDocumentUrl(value: string): URL | null {
  const target = isPublicHttpsUrl(value);
  if (!target) return null;

  const match = target.pathname.toLowerCase().match(/\.([a-z0-9]+)$/);
  if (!match || !SUPPORTED_DOCUMENT_EXTENSIONS.has(match[1])) return null;

  return target;
}
