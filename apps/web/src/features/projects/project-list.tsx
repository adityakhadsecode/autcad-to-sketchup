"use client";

import { type ProjectListItem, MM_PER_UNIT } from "@planform/shared";
import Link from "next/link";
import { useState } from "react";
import { Button, ButtonLink } from "@/components/button";
import { Dialog } from "@/components/dialog";
import { Icon, Spinner } from "@/components/icons";
import { Notice } from "@/components/notice";
import { formatDate, formatNumber } from "@/lib/format";
import { projectPath } from "@/lib/paths";
import { useDeleteProject, useProjects } from "@/lib/queries";
import { StatusBadge } from "./status-badge";

export function ProjectList() {
  const { data, error, refetch, isFetching } = useProjects();
  const [deleting, setDeleting] = useState<ProjectListItem | null>(null);

  if (error && !data) {
    return (
      <Notice
        tone="error"
        title="Your projects could not be loaded"
        actions={
          <Button onClick={() => void refetch()} disabled={isFetching}>
            Try again
          </Button>
        }
      >
        {error.message}
      </Notice>
    );
  }
  if (!data) {
    return (
      <p className="flex items-center gap-2 py-10 text-muted" role="status">
        <Spinner /> Loading projects…
      </p>
    );
  }
  if (data.length === 0) {
    return (
      <div className="border border-line bg-panel px-6 py-14 text-center">
        <h2 className="mb-1 text-lg font-medium">No projects yet</h2>
        <p className="mx-auto mb-5 max-w-md text-muted">
          Start with a floor plan saved as DXF from AutoCAD or another CAD program.
        </p>
        <ButtonLink href="/projects/new" variant="primary">
          <Icon name="upload" /> Upload a drawing
        </ButtonLink>
      </div>
    );
  }

  return (
    <>
      <table className="w-full border-collapse text-left">
        <thead className="text-sm text-muted">
          <tr className="border-b border-edge">
            <th className="py-2 pr-4 font-medium">Name</th>
            <th className="py-2 pr-4 font-medium">Status</th>
            <th className="hidden py-2 pr-4 font-medium md:table-cell">Drawing size</th>
            <th className="hidden py-2 pr-4 text-right font-medium md:table-cell">Objects</th>
            <th className="hidden py-2 pr-4 font-medium sm:table-cell">Updated</th>
            <th className="py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data.map((project) => (
            <tr key={project.id} className="relative border-b border-line hover:bg-panel">
              <td className="max-w-0 py-2.5 pr-4 sm:w-2/5">
                {/* The link covers the row, so the whole row can be clicked. */}
                <Link
                  href={projectPath(project.id)}
                  className="block truncate font-medium after:absolute after:inset-0"
                >
                  {project.name}
                </Link>
                <span className="block truncate text-sm text-muted">
                  {project.drawing?.filename ?? "No file uploaded"}
                </span>
              </td>
              <td className="py-2.5 pr-4 whitespace-nowrap">
                <StatusBadge status={project.job_status} />
              </td>
              <td className="hidden py-2.5 pr-4 whitespace-nowrap md:table-cell">
                <DrawingSize project={project} />
              </td>
              <td className="hidden py-2.5 pr-4 text-right tabular-nums md:table-cell">
                {project.drawing?.summary ? formatNumber(project.drawing.summary.entity_count) : "–"}
              </td>
              <td className="hidden py-2.5 pr-4 whitespace-nowrap text-muted sm:table-cell">
                {formatDate(project.updated_at)}
              </td>
              <td className="py-2.5 text-right">
                <Button
                  variant="ghost"
                  size="icon"
                  className="relative z-10"
                  aria-label={`Delete ${project.name}`}
                  title="Delete project"
                  onClick={() => setDeleting(project)}
                >
                  <Icon name="trash" />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {deleting && <DeleteDialog project={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

function DrawingSize({ project }: { project: ProjectListItem }) {
  const summary = project.drawing?.summary;
  if (!summary?.extents) return "–";
  const unit = project.drawing?.confirmed_unit ?? (summary.units.needs_confirmation ? null : summary.units.value);
  if (!unit) return <span className="text-warn">Unit not confirmed</span>;
  const { min, max } = summary.extents;
  const metres = (value: number) => formatNumber((value * MM_PER_UNIT[unit]) / 1000, 2);
  return `${metres(max[0] - min[0])} × ${metres(max[1] - min[1])} m`;
}

function DeleteDialog({ project, onClose }: { project: ProjectListItem; onClose: () => void }) {
  const remove = useDeleteProject();
  return (
    <Dialog title={`Delete “${project.name}”?`} onClose={onClose}>
      <p className="text-muted">
        This deletes the project, the uploaded drawing and everything read from it. It cannot be undone.
      </p>
      {remove.error && (
        <p role="alert" className="mt-3 text-danger">
          {remove.error.message}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Keep project</Button>
        <Button
          variant="danger"
          disabled={remove.isPending}
          onClick={() => remove.mutate(project.id, { onSuccess: onClose })}
        >
          {remove.isPending ? "Deleting…" : "Delete project"}
        </Button>
      </div>
    </Dialog>
  );
}
