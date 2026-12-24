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
  select: "M4 2.25l8.25 6.5-3.75.6 2 4-1.75.85-2-4L4 12.75z",
  wall: "M1.75 5.25h12.5v5.5H1.75zM6 5.25v5.5M10 5.25v5.5",
  door: "M3 13.5V2.5M3 2.5a11 11 0 0111 11M1.5 13.5h13",
  window: "M1.75 5.25h12.5v5.5H1.75zM1.75 8h12.5",
  opening: "M1.5 5.25H5v5.5H1.5M14.5 5.25H11v5.5h3.5M6.75 8h.5M8.75 8h.5",
  column: "M4 4h8v8H4zM4 4l8 8M12 4l-8 8",
  stair: "M2 13.5h3v-3h3v-3h3v-3h3v-2",
  furniture:
    "M3.75 7V4.25a1.5 1.5 0 011.5-1.5h5.5a1.5 1.5 0 011.5 1.5V7M2 8.25a1.25 1.25 0 012.5 0V10h7V8.25a1.25 1.25 0 012.5 0v4.25H2zM4 12.5v1.25M12 12.5v1.25",
  room: "M2.5 2.5h11v11h-11zM5.5 6h5M8 6v4.75",
  undo: "M5.5 3L2.5 6l3 3M2.75 6H10a3.5 3.5 0 010 7H6.5",
  redo: "M10.5 3l3 3-3 3M13.25 6H6a3.5 3.5 0 000 7h3.5",
  eye: "M1.5 8S4 3.75 8 3.75 14.5 8 14.5 8 12 12.25 8 12.25 1.5 8 1.5 8zM8 6.25a1.75 1.75 0 100 3.5 1.75 1.75 0 000-3.5z",
  cube: "M8 1.75l5.5 3.1v6.3L8 14.25l-5.5-3.1v-6.3zM2.5 4.85L8 8l5.5-3.15M8 8v6.25",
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
