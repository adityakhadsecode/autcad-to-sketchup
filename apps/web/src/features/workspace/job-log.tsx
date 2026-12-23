import type { JobEvent } from "@planform/shared";

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const COLORS = { info: "", warning: "text-warn", error: "text-danger" };

export function JobLog({ events }: { events: readonly JobEvent[] }) {
  if (!events.length) return null;
  return (
    <details className="text-sm" open>
      <summary className="mb-1.5 w-fit font-medium text-muted">Processing log</summary>
      <ol className="border border-line bg-canvas px-3 py-2">
        {events.map(({ at, level, message }, index) => (
          <li key={index} className="flex gap-3 py-0.5">
            <time dateTime={at} className="shrink-0 font-mono text-xs leading-5 text-faint">
              {time.format(new Date(at))}
            </time>
            <span className={COLORS[level]}>{message}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
