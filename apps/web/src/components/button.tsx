import Link from "next/link";
import type { ComponentProps } from "react";

const BASE =
  "inline-flex items-center justify-center gap-1.5 rounded-sm font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50";

const VARIANTS = {
  primary: "bg-action text-white enabled:hover:bg-action-hover [a]:hover:bg-action-hover",
  secondary: "border border-edge text-ink enabled:hover:bg-raised [a]:hover:bg-raised",
  ghost: "text-muted enabled:hover:bg-raised enabled:hover:text-ink [a]:hover:bg-raised [a]:hover:text-ink",
  danger: "bg-danger text-base font-semibold enabled:hover:brightness-110",
};

const SIZES = {
  md: "min-h-9 px-3.5 text-[0.9375rem]",
  sm: "min-h-7 px-2 text-sm",
  icon: "size-8",
};

interface Style {
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
}

const styles = ({ variant = "secondary", size = "md" }: Style, className = "") =>
  `${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`;

export function Button({ variant, size, className, type = "button", ...props }: ComponentProps<"button"> & Style) {
  return <button type={type} className={styles({ variant, size }, className)} {...props} />;
}

export function ButtonLink({ variant, size, className, ...props }: ComponentProps<typeof Link> & Style) {
  return <Link className={styles({ variant, size }, className)} {...props} />;
}

/** A plain link that downloads a file. */
export function DownloadLink({ variant, size, className, ...props }: ComponentProps<"a"> & Style) {
  return <a download className={styles({ variant, size }, className)} {...props} />;
}
