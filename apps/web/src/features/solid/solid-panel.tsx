"use client";

import type { Project, SolidInfo } from "@planform/shared";
import { Button } from "@/components/button";
import { Icon, Spinner } from "@/components/icons";
import { Properties, Section } from "@/features/drawing/section";
import { WAITING_FOR, useEngineState } from "@/features/engine/engine-provider";
import { formatDate, formatNumber } from "@/lib/format";
import type { SolidBuild } from "./build";
import { KIND_NAMES } from "./names";

interface Props {
  project: Project;
  build: SolidBuild;
  /** Null in the 3D view: it has its own button for the export, and the model follows the plan by itself. */
  others: { open: () => void; export: () => void } | null;
}

/** Makes the 3D model from the saved plan, and shows what the last one contains. */
export function SolidPanel({ project: { solid }, build, others }: Props) {
  const { reason, saving, working, outdated, failure } = build;
  const engine = useEngineState();
  const follows = !others && solid && !failure && !reason;
  return (
    <Section title="3D model">
      {solid ? (
        <Result solid={solid} outdated={outdated && !follows} />
      ) : (
        <p className="text-sm text-muted">
          Walls get their thickness and height, with gaps for doors, windows and passages. Every element stays
          separate.
        </p>
      )}
      {solid && !outdated && others && (
        <Button variant="primary" className="mt-2.5 w-full" onClick={others.open}>
          Open in 3D
        </Button>
      )}
      {solid && others && (
        <Button className="mt-2.5 w-full" onClick={others.export}>
          <Icon name="download" /> Export
        </Button>
      )}
      {follows ? null : working ? (
        <p role="status" className="mt-2.5 flex min-h-9 items-center gap-2 text-sm">
          <Spinner className="size-3.5" />
          {working === "waiting" ? `${WAITING_FOR[engine]}…` : "Building the 3D model…"}
        </p>
      ) : (
        <>
          {failure && (
            <p role="alert" className="mt-2.5 flex gap-2 text-sm">
              <Icon name="error" className="mt-0.5 size-4 text-danger" />
              <span>{failure}</span>
            </p>
          )}
          <Button
            variant={solid && !outdated ? "secondary" : "primary"}
            className="mt-2.5 w-full"
            disabled={reason !== null || saving}
            aria-describedby={reason ? "solid-obstacle" : undefined}
            onClick={build.start}
          >
            {solid ? "Create again" : "Create 3D model"}
          </Button>
          {reason && (
            <p id="solid-obstacle" className="mt-1.5 text-sm text-muted">
              {reason}
            </p>
          )}
        </>
      )}
    </Section>
  );
}

function Result({ solid, outdated }: { solid: SolidInfo; outdated: boolean }) {
  const { groups, size, offset, notes } = solid.summary;
  return (
    <>
      {outdated && (
        <p className="mb-2 flex gap-2 text-sm">
          <Icon name="warning" className="mt-0.5 size-4 text-warn" />
          <span>The plan has changed since. Create the model again to include that.</span>
        </p>
      )}
      <table className="w-full text-sm tabular-nums">
        <thead className="text-muted">
          <tr>
            <th scope="col" className="py-0.5 text-left font-normal">Element</th>
            <th scope="col" className="py-0.5 text-right font-normal">Count</th>
            <th scope="col" className="py-0.5 text-right font-normal">Volume</th>
          </tr>
        </thead>
        <tbody>
          {groups.map(({ kind, count, volume }) => (
            <tr key={kind}>
              <th scope="row" className="py-0.5 text-left font-normal">{KIND_NAMES[kind]}</th>
              <td className="py-0.5 text-right">{formatNumber(count)}</td>
              <td className="py-0.5 text-right">{formatNumber(volume, 2)} m³</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 border-t border-line pt-2">
        <Properties
          entries={[
            ["Size", `${size.map((value) => formatNumber(value, 2)).join(" × ")} m`],
            ["Created", formatDate(solid.created_at)],
          ]}
        />
      </div>
      <ul className="mt-2 flex flex-col gap-1 text-xs text-muted">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
        {offset.some((value) => value !== 0) && (
          <li>
            Moved towards the origin by {formatNumber(offset[0])} m in X and {formatNumber(offset[1])} m in Y,
            because 3D programs lose precision far away from it.
          </li>
        )}
      </ul>
    </>
  );
}
