"use client";

import type { Project } from "@planform/shared";
import { useEffect, useState } from "react";
import { Button, ButtonLink } from "@/components/button";
import { Dialog } from "@/components/dialog";
import { Icon, Spinner } from "@/components/icons";
import { Notice } from "@/components/notice";
import { TopBar } from "@/components/top-bar";
import { DrawingWorkspace } from "@/features/drawing/drawing-workspace";
import { ReplaceDrawing } from "@/features/upload/replace-drawing";
import { ApiRequestError } from "@/lib/api";
import { isActive, useDrawingIr, useProject } from "@/lib/queries";
import { JobProgress } from "./job-progress";
import { JobFailure } from "./job-failure";
import { ProjectName } from "./project-name";

export function Workspace({ projectId }: { projectId: string }) {
  const { data: project, error, refetch, isFetching } = useProject(projectId);
  const [replacing, setReplacing] = useState(false);

  useEffect(() => {
    if (project) document.title = `${project.name} · Planform`;
  }, [project]);

  if (!project) {
    return (
      <>
        <TopBar />
        <Centered>
          {!error ? (
            <Loading>Opening project…</Loading>
          ) : error instanceof ApiRequestError && error.code === "not_found" ? (
            <Notice
              tone="error"
              title="This project does not exist"
              actions={<ButtonLink href="/">Go to projects</ButtonLink>}
            >
              It may have been deleted, or it was created in another browser.
            </Notice>
          ) : (
            <Notice
              tone="error"
              title="The project could not be opened"
              actions={
                <Button onClick={() => void refetch()} disabled={isFetching}>
                  Try again
                </Button>
              }
            >
              {error.message}
            </Notice>
          )}
        </Centered>
      </>
    );
  }

  return (
    // On large screens the workspace fills the window and only its panels scroll.
    <div className="flex h-dvh flex-col">
      <TopBar
        actions={
          project.drawing?.summary && !isActive(project.job) && (
            <Button size="sm" onClick={() => setReplacing(true)}>
              <Icon name="upload" />
              <span className="hidden sm:inline">Replace drawing</span>
              <span className="sm:hidden">Replace</span>
            </Button>
          )
        }
      >
        <ProjectName project={project} />
      </TopBar>
      <Content project={project} />
      {replacing && (
        <Dialog title="Replace drawing" onClose={() => setReplacing(false)}>
          <p className="mb-4 text-muted">
            The new file takes the place of “{project.drawing?.filename}”. The plan is made again,
            and neither the unit you confirmed nor your changes are carried over.
          </p>
          <ReplaceDrawing projectId={project.id} onDone={() => setReplacing(false)} />
          <div className="mt-4 border-t border-line pt-4 text-right">
            <Button onClick={() => setReplacing(false)}>Keep current drawing</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Content({ project }: { project: Project }) {
  const { drawing, job } = project;
  if (!drawing || !job) {
    return (
      <Centered>
        <h1 className="mb-1 text-xl font-semibold">Add a drawing</h1>
        <p className="mb-5 text-muted">This project has no drawing yet.</p>
        <ReplaceDrawing projectId={project.id} />
      </Centered>
    );
  }
  // Once the file has been read, the drawing is worth looking at, whatever happens next.
  if (job.type === "detect") return <ReadyDrawing project={project} />;
  if (isActive(job)) {
    return (
      <Centered>
        <JobProgress job={job} filename={drawing.filename} />
      </Centered>
    );
  }
  if (job.status === "failed") {
    return (
      <Centered>
        <JobFailure project={project} job={job} />
      </Centered>
    );
  }
  return <ReadyDrawing project={project} />;
}

function ReadyDrawing({ project }: { project: Project }) {
  const { data: ir, error, refetch, isFetching } = useDrawingIr(project);
  if (ir) return <DrawingWorkspace key={project.drawing?.id} project={project} ir={ir} />;
  return (
    <Centered>
      {error ? (
        <Notice
          tone="error"
          title="The drawing could not be loaded"
          actions={
            <Button onClick={() => void refetch()} disabled={isFetching}>
              Try again
            </Button>
          }
        >
          {error.message}
        </Notice>
      ) : (
        <Loading>Loading drawing…</Loading>
      )}
    </Centered>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-xl px-4 py-12 sm:px-6">{children}</div>
    </main>
  );
}

function Loading({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-center justify-center gap-2 text-muted" role="status">
      <Spinner /> {children}
    </p>
  );
}
