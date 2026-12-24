"use client";

import type { Project } from "@planform/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/button";
import { Icon, Spinner } from "@/components/icons";
import { Notice } from "@/components/notice";
import { isActive, useDetectAgain } from "@/lib/queries";

/** What has to happen before there is a plan. */
export function PlanProgress({ project, loading, hasUnit, ready }: {
  project: Project;
  loading: boolean;
  hasUnit: boolean;
  ready: boolean;
}) {
  const active = isActive(project.job);
  if (ready) return null;
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted">
      {active || loading ? (
        <>
          <Spinner className="size-3.5" /> Looking for walls, doors, windows and rooms…
        </>
      ) : hasUnit ? null : (
        <>
          <Icon name="warning" className="size-4 text-warn" /> Confirm the unit, then the walls are searched for.
        </>
      )}
    </p>
  );
}

/** Problems that need a decision, shown over the canvas. */
export function PlanProblem({ project, failure, state, hasUnit }: {
  project: Project;
  failure: Error | null;
  state: { state: string } | null;
  hasUnit: boolean;
}) {
  const client = useQueryClient();
  const detect = useDetectAgain(project.id);
  const { job, model, drawing } = project;
  if (isActive(job)) return null;

  const reload = () => void client.resetQueries({ queryKey: ["plan", project.id] });
  const search = (label: string) => (
    <Button
      variant="primary"
      disabled={detect.isPending}
      onClick={() => detect.mutate(drawing?.user_roles ?? { layers: {}, blocks: {} })}
    >
      {label}
    </Button>
  );
  let content: React.ReactNode = null;
  if (state?.state === "conflict") {
    content = (
      <Notice tone="error" title="This plan was changed somewhere else" actions={<Button variant="primary" onClick={reload}>Load the current plan</Button>}>
        Your last change here could not be saved. Load the current plan to go on.
      </Notice>
    );
  } else if (failure) {
    content = (
      <Notice tone="error" title="The plan could not be loaded" actions={<Button onClick={reload}>Try again</Button>}>
        {failure.message}
      </Notice>
    );
  } else if (job?.type === "detect" && job.status === "failed") {
    content = (
      <Notice tone="error" title="The walls could not be searched for" actions={search("Try again")}>
        <p>{job.error?.message}</p>
        {detect.error && <p className="mt-1 text-danger">{detect.error.message}</p>}
      </Notice>
    );
  } else if (!model && hasUnit) {
    content = (
      <Notice tone="warning" title="There is no plan yet" actions={search("Find walls")}>
        <p>The drawing was read, but the walls were not searched for.</p>
        {detect.error && <p className="mt-1 text-danger">{detect.error.message}</p>}
      </Notice>
    );
  }
  return (
    content && (
      <div className="absolute inset-x-3 top-14 z-10 mx-auto max-w-md shadow-2xl lg:top-3">{content}</div>
    )
  );
}
