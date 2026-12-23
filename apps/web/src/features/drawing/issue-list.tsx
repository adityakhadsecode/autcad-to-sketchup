import type { Issue } from "@planform/shared";
import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { formatNumber } from "@/lib/format";
import { Section } from "./section";

interface Props {
  issues: readonly Issue[];
  active: { issue: Issue; index: number } | null;
  onShow: (issue: Issue, index: number) => void;
  onClear: () => void;
}

const RANK = { error: 0, warning: 1, info: 2 };
const COLORS = { error: "text-danger", warning: "text-warn", info: "text-muted" };

export function IssueList({ issues, active, onShow, onClear }: Props) {
  const sorted = [...issues].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  return (
    <Section title="Checks">
      {sorted.length === 0 ? (
        <p className="flex items-center gap-2 text-sm">
          <Icon name="check" className="size-4 text-ok" /> No problems found in the geometry.
        </p>
      ) : (
        <ul className="-mx-1.5 flex flex-col gap-0.5">
          {sorted.map((issue) => {
            const current = active?.issue === issue ? active.index : null;
            const total = issue.locations.length;
            return (
              <li key={issue.code} className={`rounded-sm px-1.5 py-1.5 ${current !== null ? "bg-raised" : ""}`}>
                <div className="flex gap-2 text-sm">
                  <Icon name={issue.severity} className={`mt-0.5 size-4 ${COLORS[issue.severity]}`} />
                  <div className="min-w-0 flex-1">
                    <p>{issue.message}</p>
                    {total > 0 && current === null && (
                      <button
                        type="button"
                        className="text-accent hover:underline"
                        onClick={() => onShow(issue, 0)}
                      >
                        {total === 1 ? "Show in drawing" : `Show ${formatNumber(total)} places`}
                      </button>
                    )}
                  </div>
                </div>
                {current !== null && (
                  <div className="mt-1 flex items-center gap-1 pl-6 text-sm">
                    {total > 1 && (
                      <>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Previous place"
                          onClick={() => onShow(issue, (current + total - 1) % total)}
                        >
                          <Icon name="left" />
                        </Button>
                        <span className="tabular-nums" aria-live="polite">
                          {current + 1} of {formatNumber(total)}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Next place"
                          onClick={() => onShow(issue, (current + 1) % total)}
                        >
                          <Icon name="right" />
                        </Button>
                      </>
                    )}
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={onClear}>
                      Done
                    </Button>
                  </div>
                )}
                {current !== null && total < issue.count && (
                  <p className="pl-6 text-xs text-muted">
                    The first {formatNumber(total)} of {formatNumber(issue.count)} are marked.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
