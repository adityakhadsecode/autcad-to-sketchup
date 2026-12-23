/**
 * Cheap check of a file's leading bytes, shared by the browser (early feedback) and the Worker
 * (enforcement). It only answers "could this be a DXF"; the processor does the real validation.
 */
export type FileSignature = "dxf-ascii" | "dxf-binary" | "dwg" | "unknown";

export const SIGNATURE_BYTES = 4096;

const BINARY_DXF = "AutoCAD Binary DXF\r\n\u001a\u0000";

export function detectSignature(head: Uint8Array): FileSignature {
  let text = "";
  for (const byte of head.subarray(0, SIGNATURE_BYTES)) text += String.fromCharCode(byte);

  if (text.startsWith(BINARY_DXF)) return "dxf-binary";
  // DWG files start with a version tag such as AC1032, directly followed by binary data.
  if (/^AC(1\.|10|2\.)/.test(text)) return "dwg";

  // Strip a UTF-8 byte order mark, then comment pairs (group code 999), which may precede SECTION.
  text = text.replace(/^\u00ef\u00bb\u00bf/, "").replace(/^(\s*999[ \t]*\r?\n[^\r\n]*\r?\n)+/, "");
  return /^\s*0[ \t]*\r?\n[ \t]*SECTION\b/.test(text) ? "dxf-ascii" : "unknown";
}
