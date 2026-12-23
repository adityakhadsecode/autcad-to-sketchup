/** Checks a file before it is uploaded, for an immediate answer. The Worker repeats all of them. */
import { type Config, SIGNATURE_BYTES, detectSignature } from "@planform/shared";
import { formatBytes } from "@/lib/format";

const DWG_HELP =
  "DWG files are not supported yet. Open the drawing in your CAD program, use Save As, choose DXF, and upload that file.";

/** The problem with a file, or null if it can be uploaded. */
export async function checkFile(file: File, config: Config): Promise<string | null> {
  const extension = /\.[^.]+$/.exec(file.name.toLowerCase())?.[0] ?? "";
  if (extension === ".dwg") return DWG_HELP;
  if (!config.accepted_extensions.includes(extension)) {
    return `Choose a DXF file. “${file.name}” is a different kind of file.`;
  }
  if (file.size === 0) return "This file is empty. Save the drawing again and retry.";
  if (file.size > config.max_upload_bytes) {
    return `This file is ${formatBytes(file.size)}. The limit is ${formatBytes(config.max_upload_bytes)}. Running PURGE in AutoCAD often makes a drawing much smaller.`;
  }
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, SIGNATURE_BYTES).arrayBuffer());
  } catch {
    return "Your browser could not read this file. It may have been moved or changed. Choose it again.";
  }
  const signature = detectSignature(head);
  if (signature === "dwg") return `This is a DWG file with a .dxf name. ${DWG_HELP}`;
  if (signature === "unknown") {
    return "This file does not contain a DXF drawing, although its name ends in .dxf. Export it again from your CAD program.";
  }
  return null;
}

/** "ground-floor_plan.dxf" becomes "ground floor plan". */
export const suggestedName = (filename: string) =>
  filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
