"use client";

import type { ExportFormat, SolidInfo } from "@planform/shared";
import { Button, DownloadLink } from "@/components/button";
import { Dialog } from "@/components/dialog";
import { Icon, Spinner } from "@/components/icons";
import { solidDownloadUrl } from "@/lib/api";
import { formatBytes, formatNumber } from "@/lib/format";
import type { SolidBuild } from "./build";

const FORMATS: { format: ExportFormat; title: string; purpose: string }[] = [
  {
    format: "dae",
    title: "SketchUp",
    purpose: "COLLADA file for SketchUp Go, Pro and Studio. Every wall, column and floor is a component.",
  },
  {
    format: "glb",
    title: "Viewers and Blender",
    purpose: "glTF file. SketchUp Pro and Studio 2025 or later can also import it, but may show the triangles.",
  },
  {
    format: "obj",
    title: "Other 3D programs",
    purpose: "Wavefront file for Rhino, 3ds Max and others, zipped with its colours. Not for SketchUp.",
  },
];

interface Props {
  projectId: string;
  solid: SolidInfo;
  build: SolidBuild;
  onClose: () => void;
}

/** All files of the 3D model, which program each one is for, and how to get it into SketchUp. */
export function ExportDialog({ projectId, solid, build, onClose }: Props) {
  const { files, size, notes } = solid.summary;
  const busy = build.saving || build.working !== null;
  const incomplete = FORMATS.some(({ format }) => !files.some((file) => file.format === format));
  return (
    <Dialog title="Export 3D model" onClose={onClose}>
      <p className="text-sm text-muted">
        In metres, {size.map((value) => formatNumber(value, 2)).join(" × ")} m. All files hold the same model.
      </p>

      {busy ? (
        <p role="status" className="mt-3 flex items-center gap-2 text-sm">
          <Spinner className="size-3.5" /> Updating the files to your last changes…
        </p>
      ) : (
        (build.outdated || incomplete) && (
          <div role="status" className="mt-3 flex gap-2 text-sm">
            <Icon name="warning" className="mt-0.5 size-4 text-warn" />
            <div>
              <p>
                {build.outdated
                  ? "These files show the plan before your last changes."
                  : "This model was made before all formats were available."}{" "}
                {build.failure ?? build.reason}
              </p>
              <Button size="sm" className="mt-1.5" disabled={build.reason !== null} onClick={build.start}>
                Create again
              </Button>
            </div>
          </div>
        )
      )}

      <ul className="mt-3 divide-y divide-line border-y border-line">
        {FORMATS.map(({ format, title, purpose }) => {
          const file = files.find((item) => item.format === format);
          const variant = format === "dae" ? "primary" : "secondary";
          const label = (
            <>
              <Icon name="download" /> Download {format.toUpperCase()}
            </>
          );
          return (
            <li key={format} className="flex items-center gap-4 py-3 max-sm:flex-col max-sm:items-stretch max-sm:gap-2">
              <div className="min-w-0 flex-1">
                <h3 className="font-medium">{title}</h3>
                <p className="text-sm text-muted">{purpose}</p>
              </div>
              <div className="flex shrink-0 flex-col items-center gap-0.5 sm:w-40">
                {file && !busy ? (
                  <DownloadLink variant={variant} className="w-full" href={solidDownloadUrl(projectId, format)}>
                    {label}
                  </DownloadLink>
                ) : (
                  <Button variant={variant} className="w-full" disabled>
                    {label}
                  </Button>
                )}
                <span className="text-xs text-muted tabular-nums">{file ? formatBytes(file.size) : "Not available"}</span>
              </div>
            </li>
          );
        })}
      </ul>

      <h3 className="mt-4 font-medium">Open it in SketchUp</h3>
      <ol className="mt-1 flex list-decimal flex-col gap-1 pl-5 text-sm text-muted">
        <li>Choose File › Import and select the DAE file.</li>
        <li>In the import options, keep “Merge Coplanar Faces” on. It joins the triangles of each flat face.</li>
        <li>
          If the building arrives as one component, double-click it to reach the single elements. SketchUp does not
          take over their names, but each kind has its own colour.
        </li>
      </ol>
      <p className="mt-2 flex gap-2 text-sm">
        <Icon name="info" className="mt-0.5 size-4 text-muted" />
        <span>SketchUp Free, the edition in the browser without a subscription, cannot import any of these files.</span>
      </p>

      {notes.length > 0 && (
        <>
          <h3 className="mt-4 font-medium">Good to know</h3>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-sm text-muted">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-4 border-t border-line pt-4 text-right">
        <Button onClick={onClose}>Close</Button>
      </div>
    </Dialog>
  );
}
