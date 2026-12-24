"use client";

import type { Unit } from "@planform/shared";
import { type ComponentProps, useId, useRef, useState } from "react";
import { lengthInput, parseLength, parseSlope } from "@/lib/format";

const CONTROL =
  "h-8 w-full min-w-0 rounded-sm border bg-canvas px-2 text-sm tabular-nums placeholder:text-faint disabled:opacity-60";

/** A label with its control next to it, and an optional explanation below. */
export function Field({ label, htmlFor, hint, children }: {
  label: string;
  htmlFor: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 py-1">
      <label htmlFor={htmlFor} className="text-sm text-muted">
        {label}
      </label>
      {children}
      {hint && <p className="col-start-2 mt-0.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}

interface LengthFieldProps {
  label: string;
  /** Null shows `empty` instead of a number. */
  value: number | null;
  unit: Unit;
  /** What it means that there is no value. Without it, the field cannot be cleared. */
  empty?: string;
  allowZero?: boolean;
  /** The most that is possible. */
  max?: number;
  min?: number;
  /** Why there is a limit, if not for lack of room. */
  because?: string;
  hint?: React.ReactNode;
  onChange: (value: number | null) => void;
}

/** A length in drawing units. Other units can be typed as well, for example "9 in" or "0.23 m". */
export function LengthField(props: LengthFieldProps) {
  const { label, value, unit, empty, hint, onChange } = props;
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const dropped = useRef(false);
  const shown = value === null ? "" : lengthInput(value, unit);
  const problem = draft === null ? null : problemWith(draft, props);

  const commit = () => {
    if (draft === null || problem) return;
    setDraft(null);
    // Comparing the text keeps decimals that the field does not show.
    if (draft.trim() !== shown) onChange(draft.trim() ? parseLength(draft, unit) : null);
  };

  return (
    <Field
      label={label}
      htmlFor={id}
      hint={problem ? <span role="alert" className="text-danger">{problem}</span> : hint}
    >
      <span className="relative">
        <input
          id={id}
          value={draft ?? shown}
          placeholder={empty}
          inputMode="decimal"
          autoComplete="off"
          aria-invalid={problem !== null}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => event.target.select()}
          onBlur={() => {
            if (!dropped.current) commit();
            dropped.current = false;
            // A value that cannot be used is dropped, not kept in secret.
            setDraft(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
            if (event.key === "Escape") {
              // Leaves the field without a change. The next Esc is for the plan.
              event.stopPropagation();
              dropped.current = true;
              event.currentTarget.blur();
            }
          }}
          className={`${CONTROL} pr-9 ${problem ? "border-danger" : "border-edge"}`}
        />
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-2 text-sm leading-8 text-faint">
          {unit}
        </span>
      </span>
    </Field>
  );
}

function problemWith(text: string, limits: LengthFieldProps): string | null {
  const { unit, empty, allowZero = false, max = Infinity, min = 0, because } = limits;
  if (!text.trim()) return empty === undefined ? "Enter a length." : null;
  const value = parseLength(text, unit);
  if (value === null) return /\d,\d{3}/.test(text) ? "Write it without the comma." : `Enter a length, such as 100 ${unit}.`;
  // What the message says can be typed, although it is rounded.
  const beyond = (limit: number) => lengthInput(value, unit) !== lengthInput(limit, unit);
  if (value > max && beyond(max)) {
    const most = `${lengthInput(max, unit)} ${unit}`;
    return because ? `At most ${most}: ${because}.` : `There is only room for ${most}.`;
  }
  if (value < min && beyond(min)) return `At least ${lengthInput(min, unit)} ${unit}${because ? `: ${because}` : ""}.`;
  return value > 0 || allowZero ? null : "Enter a length above 0.";
}

interface NumberFieldProps {
  label: string;
  value: number | null;
  min: number;
  max: number;
  empty: string;
  hint?: React.ReactNode;
  onChange: (value: number) => void;
}

/** A whole number that can be unknown, but not made unknown again. */
export const CountField = (props: NumberFieldProps) => (
  <NumberField
    {...props}
    read={(text) => (Number.isInteger(Number(text)) ? Number(text) : null)}
    problem={`Enter a number from ${props.min} to ${props.max}.`}
  />
);

/** The angle of a slope in degrees. Other ways to say it can be typed as well, for example "6:12" or "50%". */
export const SlopeField = (props: NumberFieldProps) => (
  <NumberField
    {...props}
    read={parseSlope}
    problem={`Enter an angle from ${props.min} to ${props.max}°.`}
    sign="°"
  />
);

function NumberField({ label, value, min, max, empty, hint, read, problem, sign, onChange }: NumberFieldProps & {
  read: (text: string) => number | null;
  problem: string;
  sign?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const dropped = useRef(false);
  const shown = value === null ? "" : String(Number(value.toFixed(3)));
  const text = draft?.trim();
  const number = text ? read(text) : null;
  const wrong = Boolean(text) && (number === null || number < min || number > max);
  const commit = () => {
    if (number === null || wrong) return;
    setDraft(null);
    // Comparing the text keeps decimals that the field does not show.
    if (text !== shown && number !== value) onChange(number);
  };
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={wrong ? <span role="alert" className="text-danger">{problem}</span> : hint}
    >
      <span className="relative">
        <input
          id={id}
          value={draft ?? shown}
          placeholder={empty}
          inputMode={sign ? "text" : "numeric"}
          autoComplete="off"
          aria-invalid={wrong}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => event.target.select()}
          onBlur={() => {
            if (!dropped.current) commit();
            dropped.current = false;
            setDraft(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
            if (event.key === "Escape") {
              event.stopPropagation();
              dropped.current = true;
              event.currentTarget.blur();
            }
          }}
          className={`${CONTROL} ${sign ? "pr-9" : ""} ${wrong ? "border-danger" : "border-edge"}`}
        />
        {sign && (
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-2 text-sm leading-8 text-faint">
            {sign}
          </span>
        )}
      </span>
    </Field>
  );
}

export function SelectField({ label, hint, className = "", ...props }: {
  label: string;
  hint?: React.ReactNode;
} & ComponentProps<"select">) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <select id={id} className={`${CONTROL} border-edge ${className}`} {...props} />
    </Field>
  );
}

/** A small set of choices that are all visible. */
export function ChoiceField<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 py-1">
      <span id={id} className="text-sm text-muted">
        {label}
      </span>
      <Choice labelledBy={id} value={value} options={options} onChange={onChange} />
    </div>
  );
}

export function Choice<T extends string>({ label, labelledBy, value, options, onChange }: {
  label?: string;
  labelledBy?: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <span
      role="group"
      aria-label={label}
      aria-labelledby={labelledBy}
      className="flex min-w-0 divide-x divide-edge overflow-hidden rounded-sm border border-edge"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          // Four words only fit when the longer ones get more room.
          className={`h-7.5 min-w-0 ${options.length > 3 ? "flex-auto" : "flex-1"} truncate px-1 text-sm focus-visible:-outline-offset-2 ${
            option.value === value ? "bg-action text-white" : "text-muted hover:bg-raised hover:text-ink"
          }`}
        >
          {option.label}
        </button>
      ))}
    </span>
  );
}
