"use client";

import type { ErrorCode, Job, Project } from "@planform/shared";
import { Button, DownloadLink } from "@/components/button";
import { Icon } from "@/components/icons";
import { Notice } from "@/components/notice";
import { ReplaceDrawing } from "@/features/upload/replace-drawing";
import { sourceUrl } from "@/lib/api";
import { useParseAgain } from "@/lib/queries";
import { JobLog } from "./job-log";

/** Failures caused by the file itself. Trying the same file again would give the same result. */
const FILE_PROBLEMS = new Set<ErrorCode>(["invalid_dxf", "not_a_dxf", "empty_drawing", "too_complex"]);

export function JobFailure({ project, job }: { project: Project; job: Job }) {
  const parseAgain = useParseAgain(project.id);
  const canRetry = !job.error || !FILE_PROBLEMS.has(job.error.code);
  return (
    <div className="flex flex-col gap-6">
      <Notice
        tone="error"
        title={`“${project.drawing?.filename}” could not be read`}
        actions={
          <>
            {canRetry && (
              <Button
                variant="primary"
                disabled={parseAgain.isPending}
                onClick={() => parseAgain.mutate()}
              >
                Try again
              </Button>
            )}
            <DownloadLink href={sourceUrl(project.id)}>
              <Icon name="download" /> Download the file
            </DownloadLink>
          </>
        }
      >
        <p>{job.error?.message ?? "Something went wrong while reading the drawing."}</p>
        {parseAgain.error && <p className="mt-2 text-danger">{parseAgain.error.message}</p>}
      </Notice>
      <section>
        <h2 className="mb-3 text-lg font-medium">Upload a different file</h2>
        <ReplaceDrawing projectId={project.id} />
      </section>
      <JobLog events={job.events} />
    </div>
  );
}
