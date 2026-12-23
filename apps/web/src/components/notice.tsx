import { Icon } from "./icons";

const TONES = {
  error: { icon: "error", border: "border-danger/60", text: "text-danger" },
  warning: { icon: "warning", border: "border-warn/60", text: "text-warn" },
} as const;

interface Props {
  tone: keyof typeof TONES;
  title: string;
  children?: React.ReactNode;
  actions?: React.ReactNode;
}

export function Notice({ tone, title, children, actions }: Props) {
  const { icon, border, text } = TONES[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`rounded-sm border bg-panel p-3.5 ${border}`}>
      <div className="flex gap-2.5">
        <Icon name={icon} className={`mt-0.5 size-4 ${text}`} />
        <div className="min-w-0">
          <p className="font-medium">{title}</p>
          {children && <div className="mt-0.5 text-muted">{children}</div>}
          {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
        </div>
      </div>
    </div>
  );
}
