"use client";

export type View = "drawing" | "plan" | "solid";

const VIEWS: { name: View; label: string }[] = [
  { name: "drawing", label: "Drawing" },
  { name: "plan", label: "Plan" },
  { name: "solid", label: "3D" },
];

/** Three ways to look at the project. The last two need a plan. */
export function ViewSwitch({ view, ready, onChange }: { view: View; ready: boolean; onChange: (view: View) => void }) {
  return (
    <div role="group" aria-label="View" className="flex shrink-0 self-stretch">
      {VIEWS.map(({ name, label }) => (
        <button
          key={name}
          type="button"
          aria-pressed={view === name}
          disabled={name !== "drawing" && !ready}
          onClick={() => onChange(name)}
          className={`-mb-px min-h-8 border-b-2 px-3 font-medium focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:text-faint ${
            view === name ? "border-accent text-ink" : "border-transparent text-muted enabled:hover:text-ink"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
