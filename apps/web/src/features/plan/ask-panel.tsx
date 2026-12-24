"use client";

import { type BuildingModel, EDIT_LIMITS, type PlanEdit, type Resolution } from "@planform/shared";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/button";
import { Icon, Spinner } from "@/components/icons";
import { Section } from "@/features/drawing/section";
import { api } from "@/lib/api";
import { plural } from "@/lib/format";
import type { PlanEditor } from "./editor";
import { type SuggestedChange, applyEdits } from "./suggestion";

interface Suggested {
  edits: PlanEdit[];
  note: string | null;
  dropped: number;
  /** The plan before the suggestion. */
  base: BuildingModel;
  resolution: Resolution;
  /** Entries that the user does not want. */
  skipped: ReadonlySet<number>;
  changes: SuggestedChange[];
}

interface Message {
  tone: "error" | "note" | "done";
  text: string;
  /** The message is about this state of the plan and disappears with it. */
  plan?: BuildingModel;
}

const NOTHING: ReadonlySet<number> = new Set();

/** Says what the AI should change, shows what it suggests, and changes the plan once the user agrees. */
export function AskPanel({ editor, open, projectId, host, in3d, onShow }: {
  editor: PlanEditor;
  /** Whether the editor still shows the suggestion. The Escape key takes it back, too. */
  open: boolean;
  projectId: string;
  /** Where the request is sent. */
  host: string;
  /** The 3D model is on screen, which does not show suggestions. */
  in3d: boolean;
  /** Brings the selected elements into view. */
  onShow: () => void;
}) {
  const [text, setText] = useState("");
  /** Small until it is used for the first time. Not closed again, because that would move what is below it. */
  const [opened, setOpened] = useState(false);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [suggested, setSuggested] = useState<Suggested | null>(null);
  const request = useRef<AbortController | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);

  // Whatever is not decided when the plan is closed was not accepted.
  useEffect(
    () => () => {
      request.current?.abort();
      editor.endSuggestion(false);
    },
    [editor],
  );

  const show = (next: Omit<Suggested, "changes">) => {
    const { model, changes } = applyEdits(next.base, next.resolution, next.edits, next.skipped);
    editor.suggest(
      () => model,
      changes.flatMap(({ ids }, index) => (next.skipped.has(index) ? [] : ids)),
    );
    setSuggested({ ...next, changes });
  };

  const ask = async () => {
    const instruction = text.trim();
    if (!instruction || asking) return;
    const controller = new AbortController();
    request.current = controller;
    setAsking(true);
    setMessage(null);
    try {
      // The AI is told about the saved plan.
      if (!(await editor.settle())) throw new Error("The last change has to be saved first.");
      if (controller.signal.aborted) return;
      const { revision, selection } = editor.getState();
      const { edits, note, dropped } = await api.suggestEdits(
        projectId,
        { instruction, revision, selection: [...selection].slice(0, EDIT_LIMITS.selection) },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (edits.length) {
        const { resolution } = editor.getState();
        show({ edits, note, dropped, base: editor.plan, resolution, skipped: NOTHING });
      } else {
        setMessage(
          note
            ? { tone: "note", text: note }
            : { tone: "error", text: "The AI had no usable suggestion. Say it in other words, or select what you mean." },
        );
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage({ tone: "error", text: error instanceof Error ? error.message : "Something went wrong. Try again." });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setAsking(false);
      }
    }
  };

  if (suggested && open) {
    const { changes, note, dropped, skipped } = suggested;
    const wanted = changes.filter(({ details }, index) => details.length > 0 && !skipped.has(index)).length;
    const discard = () => {
      editor.endSuggestion(false);
      setSuggested(null);
      requestAnimationFrame(() => field.current?.focus());
    };
    return (
      // Takes the focus, because the field that had it is gone.
      <div ref={focusOnce} tabIndex={-1} className="outline-none">
        <Section title="Suggested changes">
          <p className="mb-2 text-sm text-muted">“{text.trim()}”</p>
          {note && <p className="mb-2 text-sm break-words">{note}</p>}
          <ul className="-mx-1.5 flex flex-col gap-0.5">
            {changes.map((change, index) => (
              <ChangeRow
                key={index}
                change={change}
                wanted={!skipped.has(index)}
                onWanted={(yes) => {
                  const next = new Set(skipped);
                  if (yes) next.delete(index);
                  else next.add(index);
                  show({ ...suggested, skipped: next });
                }}
                onShow={() => {
                    editor.selectAll(change.ids);
                  onShow();
                }}
              />
            ))}
          </ul>
          {dropped > 0 && (
            <p className="mt-2 flex gap-2 text-sm text-warn">
              <Icon name="warning" className="mt-0.5 size-4" />
              {dropped === 1 ? "One part of the answer was" : `${dropped} parts of the answer were`} not usable and left out.
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={wanted === 0}
              onClick={() => {
                editor.endSuggestion(true);
                setSuggested(null);
                setText("");
                const text = `${plural(wanted, "change")} made. Undo takes ${wanted === 1 ? "it" : "them"} back.`;
                setMessage({ tone: "done", text, plan: editor.plan });
              }}
            >
              <Icon name="check" /> Apply
            </Button>
            <Button size="sm" onClick={discard}>
              Discard
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted">
            {in3d
              ? "The plan shows the result already. The 3D model follows once you apply it."
              : "The plan shows the result. Nothing is changed until you apply it."}
          </p>
        </Section>
      </div>
    );
  }

  return (
    <Section title="Change with AI">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void ask();
        }}
      >
        <textarea
          ref={field}
          value={text}
          rows={1}
          maxLength={EDIT_LIMITS.instruction}
          aria-label="What should change?"
          aria-describedby="ask-notice"
          placeholder="For example: all bedroom doors 90 cm wide"
          readOnly={asking}
          onFocus={() => setOpened(true)}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void ask();
            }
            if (event.key === "Escape") event.currentTarget.blur();
          }}
          className="block field-sizing-content max-h-40 w-full resize-none rounded-sm border border-edge bg-canvas px-2 py-1.5 text-sm placeholder:text-faint read-only:opacity-60"
        />
        <div className={`mt-2 flex items-center gap-2 ${opened ? "" : "hidden"}`}>
          <Button type="submit" size="sm" variant="primary" disabled={asking || !text.trim()}>
            Suggest changes
          </Button>
          {asking && (
            <>
              <Button size="sm" onClick={() => request.current?.abort()}>
                Cancel
              </Button>
              <span role="status" className="flex items-center gap-1.5 text-sm text-muted">
                <Spinner className="size-3.5" /> Asking…
              </span>
            </>
          )}
        </div>
      </form>
      {message && (!message.plan || message.plan === editor.plan) && (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={`mt-2 flex gap-2 text-sm break-words ${message.tone === "error" ? "text-danger" : ""}`}
        >
          <Icon
            name={message.tone === "error" ? "error" : message.tone === "note" ? "info" : "check"}
            className={`mt-0.5 size-4 ${message.tone === "done" ? "text-ok" : message.tone === "note" ? "text-accent" : ""}`}
          />
          <span className="min-w-0">{message.text}</span>
        </p>
      )}
      <p id="ask-notice" className={`mt-2 text-xs text-muted ${opened ? "" : "hidden"}`}>
        You see the result before anything changes. Your text and a description of the plan are sent to {host}: names of
        rooms and materials, and the kind, size and rough place of each element. The drawing itself is not sent.
      </p>
    </Section>
  );
}

const focusOnce = (element: HTMLElement | null) => element?.focus({ preventScroll: true });

function ChangeRow({ change, wanted, onWanted, onShow }: {
  change: SuggestedChange;
  wanted: boolean;
  onWanted: (wanted: boolean) => void;
  onShow: () => void;
}) {
  const { title, details, problems, ids, color, removes } = change;
  const possible = details.length > 0;
  return (
    <li className="flex gap-2 rounded-sm px-1.5 py-1.5 text-sm">
      <input
        type="checkbox"
        aria-label={`${title}: ${details.join(", ") || "no change"}`}
        checked={possible && wanted}
        disabled={!possible}
        onChange={(event) => onWanted(event.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-action"
      />
      <div className={`min-w-0 flex-1 break-words ${wanted ? "" : "opacity-60"}`}>
        <p className="flex justify-between gap-2">
          <span className="font-medium">{title}</span>
          {ids.length > 0 && (
            <button type="button" className="shrink-0 text-accent hover:underline" onClick={onShow}>
              Show
            </button>
          )}
        </p>
        {details.map((detail) => (
          <p key={detail} className={`flex items-center gap-1.5 tabular-nums ${removes ? "text-danger" : "text-muted"}`}>
            {detail}
            {color && <span aria-hidden="true" className="size-3 shrink-0 rounded-sm border border-edge" style={{ background: color }} />}
          </p>
        ))}
        {!possible && !problems.length && <p className="text-muted">Already so.</p>}
        {problems.map((problem) => (
          <p key={problem} className="text-warn">
            {problem}
          </p>
        ))}
      </div>
    </li>
  );
}
