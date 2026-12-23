import type { Job } from "@planform/shared";
import { Icon, Spinner } from "@/components/icons";
import { JobLog } from "./job-log";

export function JobProgress({ job, filename }: { job: Job; filename: string }) {
  const steps = [
    { label: "File uploaded and checked", state: "done" },
    { label: "Waiting for a free processor", state: job.status === "queued" ? "active" : "done" },
    { label: "Reading layers and geometry", state: job.status === "processing" ? "active" : "next" },
  ] as const;
  return (
    <section aria-labelledby="progress-title">
      <h1 id="progress-title" className="mb-1 text-xl font-semibold">
        Reading your drawing
      </h1>
      <p className="mb-5 truncate text-muted">{filename}</p>
      <ol className="mb-6 border-y border-line" aria-live="polite">
        {steps.map(({ label, state }) => (
          <li
            key={label}
            aria-current={state === "active" ? "step" : undefined}
            className={`flex items-center gap-3 border-line py-2.5 not-last:border-b ${state === "next" ? "text-faint" : ""}`}
          >
            <span className="grid size-5 place-items-center">
              {state === "done" && <Icon name="check" className="size-4 text-ok" />}
              {state === "active" && <Spinner className="size-4 text-accent" />}
              {state === "next" && <span className="size-1.5 rounded-full bg-edge" />}
            </span>
            {label}
          </li>
        ))}
      </ol>
      <p className="mb-6 text-sm text-muted">
        Most drawings take a few seconds. You can leave this page; the work continues.
      </p>
      <JobLog events={job.events} />
    </section>
  );
}
