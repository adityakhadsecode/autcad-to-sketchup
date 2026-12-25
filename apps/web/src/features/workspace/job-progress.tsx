import type { Job } from "@planform/shared";
import { Icon, Spinner } from "@/components/icons";
import { WAITING_FOR, useEngineState } from "@/features/engine/engine-provider";
import { JobLog } from "./job-log";

export function JobProgress({ job, filename }: { job: Job; filename: string }) {
  const engine = useEngineState();
  // A job that is already running still waits for the engine as long as that is being loaded.
  const isWaiting = job.status === "queued" || engine === "loading";
  const steps = [
    { label: "File uploaded and checked", state: "done" },
    { label: WAITING_FOR[engine], state: isWaiting ? "active" : "done" },
    { label: "Reading layers and geometry", state: isWaiting ? "next" : "active" },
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
        Most drawings take a few seconds.{" "}
        {engine === "server"
          ? "You can leave this page; the work continues."
          : "Your browser does the work, so keep Planform open until it is done."}
      </p>
      <JobLog events={job.events} />
    </section>
  );
}
