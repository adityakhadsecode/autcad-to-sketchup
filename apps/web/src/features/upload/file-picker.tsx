"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { formatBytes } from "@/lib/format";
import { useConfig } from "@/lib/queries";
import { checkFile } from "./check-file";

interface Props {
  file: File | null;
  onChange: (file: File | null) => void;
  disabled?: boolean;
}

/** Drop area and file button. Only passes on files that look like a usable DXF. */
export function FilePicker({ file, onChange, disabled }: Props) {
  const { data: config, error: configError, refetch } = useConfig();
  const [problem, setProblem] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const choose = async (chosen: File | undefined) => {
    if (!chosen || !config || disabled) return;
    const found = await checkFile(chosen, config);
    setProblem(found);
    onChange(found ? null : chosen);
  };

  return (
    <div>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          void choose(event.dataTransfer.files[0]);
        }}
        className={`flex min-h-44 flex-col items-center justify-center gap-1 rounded-sm border border-dashed px-5 py-7 text-center transition-colors ${
          over ? "border-accent bg-action/15" : "border-edge bg-panel"
        }`}
      >
        <input
          ref={input}
          type="file"
          accept=".dxf,.dwg"
          aria-label="Drawing file"
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            void choose(event.target.files?.[0]);
            // Lets the same file be chosen again after it was changed on disk.
            event.target.value = "";
          }}
        />
        {file ? (
          <>
            <Icon name="file" className="mb-1 size-6 text-accent" />
            <p className="max-w-full truncate font-medium">{file.name}</p>
            <p className="mb-3 text-sm text-muted">{formatBytes(file.size)}</p>
          </>
        ) : (
          <>
            <Icon name="upload" className="mb-1 size-6 text-muted" />
            <p className="font-medium">Drop a DXF file here</p>
            <p className="mb-3 text-sm text-muted">
              {config ? `Up to ${formatBytes(config.max_upload_bytes)}` : "\u00a0"}
            </p>
          </>
        )}
        <Button disabled={disabled || !config} onClick={() => input.current?.click()}>
          {file ? "Choose another file" : "Choose file"}
        </Button>
      </div>
      {config?.ai_host && (
        <p className="mt-2 text-sm text-muted">
          If the name of a layer or block does not tell what it holds, that name and the number of lines,
          arcs and texts in it are sent to {config.ai_host} to be explained. The drawing itself is not sent.
        </p>
      )}
      <div role="alert" className="empty:hidden">
        {(problem || configError) && (
          <p className="mt-2.5 flex gap-2 text-danger">
            <Icon name="error" className="mt-0.5 size-4" />
            <span>
              {problem ?? configError?.message}{" "}
              {configError && !problem && (
                <button className="underline" onClick={() => void refetch()} type="button">
                  Try again
                </button>
              )}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
