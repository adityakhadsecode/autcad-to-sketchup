import { Button } from "@/components/button";
import { Notice } from "@/components/notice";
import type { UploadState } from "./use-upload";

export function UploadStatus({ state, onCancel }: { state: UploadState; onCancel: () => void }) {
  if (state.status === "idle") return null;
  if (state.status === "failed") {
    return (
      <Notice tone="error" title="The drawing was not uploaded">
        {state.message}
      </Notice>
    );
  }
  const percent = Math.round(state.progress * 100);
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="mb-1 flex justify-between text-sm">
          <span>{percent < 100 ? "Uploading…" : "Checking the file…"}</span>
          <span className="tabular-nums">{percent}%</span>
        </p>
        <progress
          value={percent}
          max={100}
          aria-label="Upload progress"
          className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-raised [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-raised [&::-webkit-progress-value]:bg-accent"
        />
      </div>
      <Button size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
