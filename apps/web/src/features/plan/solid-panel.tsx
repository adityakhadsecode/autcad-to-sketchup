"use client";

import type { Project, SolidInfo, SolidKind } from "@planform/shared";
import { Button, DownloadLink } from "@/components/button";
import { Icon, Spinner } from "@/components/icons";
import { Properties, Section } from "@/features/drawing/section";
import { solidDownloadUrl } from "@/lib/api";
import { formatBytes, formatDate, formatNumber } from "@/lib/format";
import { isActive, useBuildSolid } from "@/lib/queries";
import type { EditorState } from "./editor";

const KIND_NAMES: Record<SolidKind, string> = {
  external_wall: "External walls",
  internal_wall: "Internal walls",
  wall: "Other walls",
  column: "Columns",
  slab: "Floors",
};

/** Why the 3D model cannot be made yet, or null. */
export function obstacle({ model, resolution, save }: Pick<EditorState, "model" | "resolution" | "save">): string | null {
  if (model.walls.length + model.columns.length === 0) return "There are no walls or columns to build.";
  if (save.state === "failed" || save.state === "conflict") return "The last change has to be saved first.";
  const errors = resolution.issues.filter(({ severity }) => severity === "error").length;
  const heights = resolution.missing.length > 0;
  if (errors && heights) return "Enter the missing heights and solve the problems in red under “To check”.";
  if (errors) return "Solve the problems in red under “To check” first.";
  if (heights) return "Enter the missing heights first.";
  return null;
}

/** Makes the 3D model from the saved plan, and shows what the last one contains. */
export function SolidPanel({ project, state }: { project: Project; state: EditorState }) {
  const build = useBuildSolid(project.id);
  const { build: job, solid } = project;
  const working = isActive(job) || build.isPending;
  const reason = obstacle(state);
  const unsaved = state.save.state === "pending" || state.save.state === "saving";
  const outdated = solid !== null && (unsaved || solid.revision !== state.revision);
  const failure = build.error?.message ?? (job?.status === "failed" ? job.error?.message : undefined);

  return (
    <Section title="3D model">
      {solid ? (
        <Result projectId={project.id} solid={solid} outdated={outdated} />
      ) : (
        <p className="text-sm text-muted">
          Walls get their thickness and height, with gaps for doors, windows and passages. Every element stays
          separate.
        </p>
      )}
      {working ? (
        <p role="status" className="mt-2.5 flex min-h-9 items-center gap-2 text-sm">
          <Spinner className="size-3.5" />
          {job?.status === "queued" ? "Waiting for a free processor…" : "Building the 3D model…"}
        </p>
      ) : (
        <>
          {failure && (
            <p role="alert" className="mt-2.5 flex gap-2 text-sm">
              <Icon name="error" className="mt-0.5 size-4 text-danger" />
              <span>{failure}</span>
            </p>
          )}
          <Button
            variant={solid && !outdated ? "secondary" : "primary"}
            className="mt-2.5 w-full"
            disabled={reason !== null || unsaved}
            aria-describedby={reason ? "solid-obstacle" : undefined}
            onClick={() => build.mutate()}
          >
            {solid ? "Create again" : "Create 3D model"}
          </Button>
          {reason && (
            <p id="solid-obstacle" className="mt-1.5 text-sm text-muted">
              {reason}
            </p>
          )}
        </>
      )}
    </Section>
  );
}

function Result({ projectId, solid, outdated }: { projectId: string; solid: SolidInfo; outdated: boolean }) {
  const { groups, size, offset, notes } = solid.summary;
  return (
    <>
      {outdated && (
        <p className="mb-2 flex gap-2 text-sm">
          <Icon name="warning" className="mt-0.5 size-4 text-warn" />
          <span>The plan has changed since. Create the model again to include that.</span>
        </p>
      )}
      <table className="w-full text-sm tabular-nums">
        <thead className="text-muted">
          <tr>
            <th scope="col" className="py-0.5 text-left font-normal">Element</th>
            <th scope="col" className="py-0.5 text-right font-normal">Count</th>
            <th scope="col" className="py-0.5 text-right font-normal">Volume</th>
          </tr>
        </thead>
        <tbody>
          {groups.map(({ kind, count, volume }) => (
            <tr key={kind}>
              <th scope="row" className="py-0.5 text-left font-normal">{KIND_NAMES[kind]}</th>
              <td className="py-0.5 text-right">{formatNumber(count)}</td>
              <td className="py-0.5 text-right">{formatNumber(volume, 2)} m³</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 border-t border-line pt-2">
        <Properties
          entries={[
            ["Size", `${size.map((value) => formatNumber(value, 2)).join(" × ")} m`],
            ["Created", formatDate(solid.created_at)],
          ]}
        />
      </div>
      <ul className="mt-2 flex flex-col gap-1 text-xs text-muted">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
        {offset.some((value) => value !== 0) && (
          <li>
            Moved towards the origin by {formatNumber(offset[0])} m in X and {formatNumber(offset[1])} m in Y,
            because 3D programs lose precision far away from it.
          </li>
        )}
      </ul>
      <DownloadLink href={solidDownloadUrl(projectId)} className="mt-2.5 w-full">
        <Icon name="download" /> Download GLB ({formatBytes(solid.size_bytes)})
      </DownloadLink>
    </>
  );
}
