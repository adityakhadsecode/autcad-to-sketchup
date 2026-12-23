import Link from "next/link";

/** Header of every page. `children` name the current page, `actions` sit on the right. */
export function TopBar({ children, actions }: { children?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line bg-panel px-3 sm:px-4">
      <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold" aria-label="Planform, all projects">
        <svg viewBox="0 0 32 32" className="size-6" aria-hidden="true">
          <rect width="32" height="32" rx="5" className="fill-action" />
          <path d="M7 25V7h18v11h-7" fill="none" stroke="#fff" strokeWidth="3" />
          <path d="M7 25h5M18 25a7 7 0 0 1 7-7" fill="none" stroke="#fff" strokeWidth="2" />
        </svg>
        <span className={children ? "hidden sm:inline" : ""}>Planform</span>
      </Link>
      {children && (
        <>
          <span aria-hidden="true" className="text-edge">
            /
          </span>
          <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
        </>
      )}
      {actions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
    </header>
  );
}
