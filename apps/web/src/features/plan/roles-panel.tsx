"use client";

import {
  type AiReport,
  type DetectionReport,
  type Project,
  type RoleAssignment,
  type RoleQuestion,
  type Roles,
  roleSchema,
} from "@planform/shared";
import { useState } from "react";
import { Button } from "@/components/button";
import { Section } from "@/features/drawing/section";
import { plural } from "@/lib/format";
import { useDetectAgain } from "@/lib/queries";
import { ROLE_NAMES } from "./names";
import { ReplaceDialog } from "./replace-dialog";

interface Props {
  project: Project;
  report: DetectionReport;
  questions: readonly RoleQuestion[];
  ai: AiReport;
  /** Whether detecting again would discard changes. */
  edited: boolean;
}

const ORIGINS = { user: "set by you", name: "from its name", ai: "from the AI", none: "not known" };
const groupOf = (kind: RoleAssignment["kind"]) => (kind === "layer" ? "layers" : "blocks");

/** What each layer and block holds. The user has the last word, and detection then runs again. */
export function RolesPanel({ project, report, questions, ai, edited }: Props) {
  const detect = useDetectAgain(project.id);
  const stored = project.drawing?.user_roles ?? { layers: {}, blocks: {} };
  const [roles, setRoles] = useState<Roles>(stored);
  const [asking, setAsking] = useState(false);
  const changed = JSON.stringify(sorted(roles)) !== JSON.stringify(sorted(stored));

  const open = new Set(questions.map(({ kind, name }) => `${kind} ${name}`));
  const isOpen = ({ kind, name }: RoleAssignment) => open.has(`${kind} ${name}`);
  const used = report.roles.filter(({ count }) => count > 0);
  const list = [...used].sort(
    (a, b) =>
      Number(isOpen(b)) - Number(isOpen(a)) ||
      a.kind.localeCompare(b.kind) * -1 ||
      a.name.localeCompare(b.name, "en", { numeric: true }),
  );

  const choose = ({ kind, name }: RoleAssignment, value: string) => {
    const group = groupOf(kind);
    const next = { ...roles[group] };
    const role = roleSchema.safeParse(value);
    if (role.success) next[name] = role.data;
    else delete next[name];
    setRoles({ ...roles, [group]: next });
  };
  const start = () => detect.mutate(roles, { onSettled: () => setAsking(false) });

  return (
    <Section title="What the layers hold">
      <p className="mb-2 text-sm text-muted">
        {report.guessed_wall_layers
          ? "No layer is named after walls, so they were searched for among all lines. Say which layers hold them for a better result. The Drawing view shows what is on each layer."
          : `Walls were read from ${report.wall_layers.map((name) => `“${name}”`).join(", ") || "no layer"}.`}
        {ai.status === "used" && ai.asked > 0 && ` The AI explained ${ai.answered} of ${plural(ai.asked, "unclear name")}.`}
        {ai.status === "failed" && " The AI could not be asked about unclear names."}
        {ai.status === "rejected" && " The names suggested by the AI did not fit the lines and were not used."}
      </p>
      <ul>
        {list.map((item) => {
          const chosen = roles[groupOf(item.kind)][item.name];
          const wasChosen = item.origin === "user";
          const unclear = isOpen(item) && !chosen;
          return (
            <li key={`${item.kind} ${item.name}`} className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-center gap-x-2 py-1">
              <span className="min-w-0 text-sm">
                <span className="block break-words">{item.name}</span>
                <span className={`block text-xs first-letter:uppercase ${unclear ? "text-warn" : "text-muted"}`}>
                  {item.kind === "block" && "block, "}
                  {unclear ? "unclear name" : chosen ? ORIGINS.user : ORIGINS[item.origin]}
                </span>
              </span>
              <select
                aria-label={`${item.kind === "layer" ? "Layer" : "Block"} ${item.name} holds`}
                value={chosen ?? "auto"}
                onChange={(event) => choose(item, event.target.value)}
                className={`h-7.5 w-full min-w-0 rounded-sm border bg-canvas px-1.5 text-sm ${
                  unclear ? "border-warn" : "border-edge"
                }`}
              >
                <option value="auto">
                  {wasChosen ? "Automatic" : item.role ? ROLE_NAMES[item.role] : "Not known"}
                </option>
                {roleSchema.options
                  .filter((role) => wasChosen || role !== item.role)
                  .map((role) => (
                    <option key={role} value={role}>
                      {ROLE_NAMES[role]}
                    </option>
                  ))}
              </select>
            </li>
          );
        })}
      </ul>
      {detect.error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {detect.error.message}
        </p>
      )}
      <div className="sticky bottom-0 -mx-3.5 mt-2 flex gap-2 border-t border-line bg-panel px-3.5 py-2.5">
        <Button
          size="sm"
          variant={changed ? "primary" : "secondary"}
          disabled={!changed || detect.isPending}
          onClick={() => (edited ? setAsking(true) : start())}
        >
          Find walls again
        </Button>
        {changed && (
          <Button size="sm" onClick={() => setRoles(stored)}>
            Reset
          </Button>
        )}
      </div>
      {asking && (
        <ReplaceDialog busy={detect.isPending} onConfirm={start} onClose={() => setAsking(false)}>
          Walls, doors, windows and rooms are searched for again, with your new layer settings.
        </ReplaceDialog>
      )}
    </Section>
  );
}

const sorted = ({ layers, blocks }: Roles) =>
  [layers, blocks].map((group) => Object.entries(group).sort(([a], [b]) => (a < b ? -1 : 1)));
