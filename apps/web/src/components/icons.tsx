/** Line icons on a 16-pixel grid. Decorative: the control around them carries the label. */
const PATHS = {
  plus: "M8 3v10M3 8h10",
  minus: "M3 8h10",
  fit: "M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10M6 6h4v4H6z",
  close: "M4 4l8 8M12 4l-8 8",
  left: "M10 3L5 8l5 5",
  right: "M6 3l5 5-5 5",
  check: "M3 8.5l3.5 3.5L13 4.5",
  warning: "M8 2.5L14.5 13.5h-13zM8 6.5v3.5M8 11.6v.4",
  error: "M8 1.75a6.25 6.25 0 100 12.5 6.25 6.25 0 000-12.5zM8 4.75V8.75M8 10.9v.4",
  info: "M8 1.75a6.25 6.25 0 100 12.5 6.25 6.25 0 000-12.5zM8 7.25v4M8 4.7v.4",
  upload: "M8 10.5V2.5M4.75 5.5L8 2.25 11.25 5.5M2.5 10v3.5h11V10",
  download: "M8 2.5v8M4.75 7.25L8 10.5l3.25-3.25M2.5 10v3.5h11V10",
  trash: "M2.5 4.25h11M6 4V2.5h4V4M4 4.5l.5 9h7l.5-9M6.75 7v4M9.25 7v4",
  edit: "M10.5 2.75l2.75 2.75L5.5 13.25H2.75V10.5z",
  layers: "M8 2L14 5.25 8 8.5 2 5.25zM2.5 8L8 11l5.5-3M2.5 10.75l5.5 3 5.5-3",
  file: "M3.5 1.75h6l3 3v9.5h-9zM9.25 2v3h3",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Spinner({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={`shrink-0 animate-spin ${className}`}>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M8 2a6 6 0 016 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
