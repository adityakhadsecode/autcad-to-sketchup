"use client";

import type { ViewName } from "./camera";

const VIEWS: Record<ViewName, { label: string; hint: string }> = {
  overview: { label: "Overview", hint: "From above, at an angle" },
  top: { label: "Top", hint: "From straight above, like the plan" },
  front: { label: "Front", hint: "From the lower edge of the plan" },
  right: { label: "Right", hint: "From the right side of the plan" },
  back: { label: "Back", hint: "From the upper edge of the plan" },
  left: { label: "Left", hint: "From the left side of the plan" },
};

/** Sides to look from. */
export function ViewButtons({ onLook }: { onLook: ((view: ViewName) => void) | null }) {
  return (
    <div role="group" aria-label="Look from" className="flex items-center gap-0.5">
      {(Object.entries(VIEWS) as [ViewName, { label: string; hint: string }][]).map(([name, { label, hint }]) => (
        <button
          key={name}
          type="button"
          title={hint}
          disabled={!onLook}
          onClick={() => onLook?.(name)}
          className="h-8 shrink-0 rounded-sm px-2 text-sm text-muted focus-visible:-outline-offset-2 enabled:hover:bg-raised enabled:hover:text-ink disabled:cursor-not-allowed disabled:text-faint max-md:h-9"
        >
          {label}
        </button>
      ))}
    </div>
  );
}
