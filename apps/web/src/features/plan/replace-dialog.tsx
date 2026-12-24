"use client";

import { Button } from "@/components/button";
import { Dialog } from "@/components/dialog";

/** Asks before work done by hand is thrown away. */
export function ReplaceDialog({ busy, onConfirm, onClose, children }: {
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog title="Replace your changes?" onClose={onClose}>
      <p className="text-muted">
        {children} This replaces the plan, including everything you changed in it. It cannot be undone.
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Keep my changes</Button>
        <Button variant="danger" disabled={busy} onClick={onConfirm}>
          Replace the plan
        </Button>
      </div>
    </Dialog>
  );
}
