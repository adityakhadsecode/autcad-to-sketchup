import type { JobStatus } from "@planform/shared";
import { Icon, Spinner } from "@/components/icons";

/** Status of a project's drawing. Without a job, no file has been uploaded successfully yet. */
export function StatusBadge({ status }: { status: JobStatus | null }) {
  const [icon, label, color] = {
    none: [<Icon key="i" name="file" />, "No drawing", "text-muted"],
    queued: [<Spinner key="i" />, "Waiting", "text-accent"],
    processing: [<Spinner key="i" />, "Processing", "text-accent"],
    succeeded: [<Icon key="i" name="check" />, "Ready", "text-ok"],
    failed: [<Icon key="i" name="error" />, "Failed", "text-danger"],
  }[status ?? "none"];
  return (
    <span className={`inline-flex items-center gap-1.5 ${color}`}>
      {icon}
      {label}
    </span>
  );
}
