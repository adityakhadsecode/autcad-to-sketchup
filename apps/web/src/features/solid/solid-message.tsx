"use client";

import { Button } from "@/components/button";
import { Icon, Spinner } from "@/components/icons";
import { Notice } from "@/components/notice";
import { WAITING_FOR, useEngineState } from "@/features/engine/engine-provider";
import type { SolidBuild } from "./build";

interface Props {
  build: SolidBuild;
  /** There is a model on the server. */
  exists: boolean;
  /** A model is on the screen. */
  shown: boolean;
  /** A newer one is being loaded. */
  loading: boolean;
  /** Why it could not be loaded. */
  loadError: Error | null;
  onReload: () => void;
}

/** What is going on with the 3D model, over the picture or in place of it. */
export function SolidMessage({ build, exists, shown, loading, loadError, onReload }: Props) {
  const { failure, outdated, reason, saving, working } = build;
  const engine = useEngineState();
  const start = (label: string) => (
    <Button variant="primary" disabled={reason !== null || saving} onClick={build.start}>
      {label}
    </Button>
  );

  if (!exists) {
    return (
      <div className="absolute inset-0 grid place-items-center overflow-y-auto bg-canvas p-4">
        {working ? (
          <Progress>{working === "waiting" ? `${WAITING_FOR[engine]}…` : "Building the 3D model…"}</Progress>
        ) : failure ? (
          <Notice tone="error" title="The 3D model could not be built" actions={start("Try again")}>
            {failure}
          </Notice>
        ) : (
          <div className="max-w-sm text-center">
            <Icon name="cube" className="mx-auto mb-3 size-8 text-faint" />
            <h2 className="font-semibold">There is no 3D model yet</h2>
            <p className="mt-1 mb-4 text-sm text-muted">
              {reason ?? "The plan has everything that is needed."}
            </p>
            {start("Create 3D model")}
          </div>
        )}
      </div>
    );
  }
  if (loadError) {
    return (
      <Over>
        <Notice tone="error" title="The 3D model could not be loaded" actions={<Button onClick={onReload}>Try again</Button>}>
          {loadError.message}
        </Notice>
      </Over>
    );
  }
  if (failure && !working) {
    return (
      <Over>
        <Notice tone="error" title="The 3D model could not be updated" actions={start("Try again")}>
          {failure} This is the last model that worked.
        </Notice>
      </Over>
    );
  }
  if (!shown) {
    return (
      <div className="absolute inset-0 grid place-items-center bg-canvas p-4">
        <Progress>Loading the 3D model…</Progress>
      </div>
    );
  }
  if (outdated && reason && !saving) {
    return (
      <Over>
        <Notice tone="warning" title="This is the model before your last changes">
          {reason}
        </Notice>
      </Over>
    );
  }
  if (!outdated && !working && !loading) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
      <div className="rounded-sm border border-line bg-panel px-3 py-1.5">
        <Progress>Updating the 3D model…</Progress>
      </div>
    </div>
  );
}

const Over = ({ children }: { children: React.ReactNode }) => (
  <div className="absolute inset-x-3 top-14 z-10 mx-auto max-w-md shadow-2xl lg:top-3">{children}</div>
);

const Progress = ({ children }: { children: React.ReactNode }) => (
  <p role="status" className="flex items-center gap-2 text-sm">
    <Spinner className="size-3.5" /> {children}
  </p>
);
