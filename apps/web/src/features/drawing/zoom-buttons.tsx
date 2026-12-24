import { Button } from "@/components/button";
import { Icon } from "@/components/icons";

interface Zoomable {
  zoom: (factor: number) => void;
  fit: () => void;
}

/** In the corner of the plan and of the 3D view. */
export function ZoomButtons({ view }: { view: Zoomable }) {
  return (
    <div className="absolute top-3 left-3 flex overflow-hidden rounded-sm border border-line bg-panel">
      <Tool icon="plus" label="Zoom in" hint="+" onClick={() => view.zoom(1.25)} />
      <Tool icon="minus" label="Zoom out" hint="−" onClick={() => view.zoom(0.8)} />
      <Tool icon="fit" label="Show everything" hint="F" onClick={() => view.fit()} />
    </div>
  );
}

function Tool({ icon, label, hint, onClick }: {
  icon: "plus" | "minus" | "fit";
  label: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="rounded-none focus-visible:-outline-offset-2"
      aria-label={label}
      title={`${label} (${hint})`}
      onClick={onClick}
    >
      <Icon name={icon} />
    </Button>
  );
}
