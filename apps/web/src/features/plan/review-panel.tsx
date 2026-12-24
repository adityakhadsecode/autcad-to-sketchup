"use client";

import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { Section } from "@/features/drawing/section";
import { formatNumber } from "@/lib/format";
import type { ReviewItem } from "./review";

interface Props {
  items: readonly ReviewItem[];
  active: { key: string; index: number } | null;
  onShow: (item: ReviewItem, index: number) => void;
  /** Selects the elements of all places, to change them together. */
  onSelectAll: (item: ReviewItem) => void;
  onClear: () => void;
}

const COLORS = { error: "text-danger", warning: "text-warn", info: "text-muted" };

/** What to check in the plan, most important first. */
export function ReviewPanel({ items, active, onShow, onSelectAll, onClear }: Props) {
  return (
    <Section title="To check" aside={items.length > 0 && <span className="text-sm text-muted">{items.length}</span>}>
      {items.length === 0 ? (
        <p className="flex gap-2 text-sm">
          <Icon name="check" className="mt-0.5 size-4 text-ok" />
          <span>Nothing stands out. Compare the plan with the drawing before you go on.</span>
        </p>
      ) : (
        <ul className="-mx-1.5 flex flex-col gap-0.5">
          {items.map((item) => {
            const total = item.places.length;
            const current = active?.key === item.key ? Math.min(active.index, total - 1) : null;
            return (
              <li key={item.key} className={`rounded-sm px-1.5 py-1.5 ${current !== null ? "bg-raised" : ""}`}>
                <div className="flex gap-2 text-sm">
                  <Icon name={item.severity} className={`mt-0.5 size-4 ${COLORS[item.severity]}`} />
                  <div className="min-w-0 flex-1">
                    <p>{item.message}</p>
                    {total > 0 && current === null && (
                      <button type="button" className="text-accent hover:underline" onClick={() => onShow(item, 0)}>
                        {total === 1 ? "Show in plan" : `Show ${formatNumber(total)} places`}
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
                          onClick={() => onShow(item, (current + total - 1) % total)}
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
                          onClick={() => onShow(item, (current + 1) % total)}
                        >
                          <Icon name="right" />
                        </Button>
                      </>
                    )}
                    {total > 1 && item.places.every(({ elementIds }) => elementIds.length > 0) && (
                      <Button size="sm" variant="ghost" className="ml-auto" onClick={() => onSelectAll(item)}>
                        Select all
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className={total > 1 ? "" : "ml-auto"} onClick={onClear}>
                      Done
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
