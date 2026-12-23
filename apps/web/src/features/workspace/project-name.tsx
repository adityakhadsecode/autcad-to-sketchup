"use client";

import { type Project, projectNameSchema } from "@planform/shared";
import { useState } from "react";
import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { useRenameProject } from "@/lib/queries";

export function ProjectName({ project }: { project: Project }) {
  const rename = useRenameProject(project.id);
  const [draft, setDraft] = useState<string | null>(null);

  const save = () => {
    if (draft === null || rename.isPending) return;
    const parsed = projectNameSchema.safeParse(draft);
    if (!parsed.success || parsed.data === project.name) {
      setDraft(null);
      return;
    }
    rename.mutate(parsed.data, { onSuccess: () => setDraft(null) });
  };

  if (draft === null) {
    return (
      <>
        <h1 className="truncate font-medium">{project.name}</h1>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Rename project"
          title="Rename project"
          onClick={() => {
            rename.reset();
            setDraft(project.name);
          }}
        >
          <Icon name="edit" />
        </Button>
      </>
    );
  }
  return (
    <form
      className="flex min-w-0 items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <input
        value={draft}
        autoFocus
        maxLength={120}
        aria-label="Project name"
        disabled={rename.isPending}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key === "Escape") setDraft(null);
        }}
        className="h-8 w-64 min-w-0 rounded-sm border border-edge bg-canvas px-2"
      />
      <Button type="submit" size="sm" disabled={rename.isPending}>
        Save
      </Button>
      {rename.error && (
        <span role="alert" className="truncate text-sm text-danger">
          {rename.error.message}
        </span>
      )}
    </form>
  );
}
