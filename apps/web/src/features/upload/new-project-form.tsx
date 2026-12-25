"use client";

import { projectNameSchema } from "@planform/shared";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/button";
import { api } from "@/lib/api";
import { projectPath } from "@/lib/paths";
import { suggestedName } from "./check-file";
import { FilePicker } from "./file-picker";
import { UploadStatus } from "./upload-status";
import { useUpload } from "./use-upload";

export function NewProjectForm() {
  const router = useRouter();
  const nameId = useId();
  const upload = useUpload();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  /** Kept when an upload fails, so that trying again does not create a second project. */
  const created = useRef<{ id: string; name: string } | null>(null);
  const busy = upload.state.status === "uploading";

  const submit = async () => {
    if (!file || busy) return;
    const parsed = projectNameSchema.safeParse(name);
    setNameProblem(parsed.success ? null : (parsed.error.issues[0]?.message ?? null));
    if (!parsed.success) return;
    const projectId = await upload.start(file, async () => {
      if (!created.current) {
        const project = await api.createProject(parsed.data);
        created.current = { id: project.id, name: project.name };
      } else if (created.current.name !== parsed.data) {
        await api.renameProject(created.current.id, parsed.data);
        created.current.name = parsed.data;
      }
      return created.current.id;
    });
    if (projectId) router.push(projectPath(projectId));
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <FilePicker
        file={file}
        disabled={busy}
        onChange={(chosen) => {
          setFile(chosen);
          if (chosen && !nameEdited) setName(suggestedName(chosen.name));
        }}
      />
      <div>
        <label htmlFor={nameId} className="mb-1 block font-medium">
          Project name
        </label>
        <input
          id={nameId}
          value={name}
          maxLength={120}
          disabled={busy}
          autoComplete="off"
          aria-invalid={nameProblem !== null}
          aria-describedby={nameProblem ? `${nameId}-problem` : undefined}
          onChange={(event) => {
            setName(event.target.value);
            setNameEdited(true);
          }}
          className="h-10 w-full rounded-sm border border-edge bg-canvas px-3 disabled:opacity-60"
        />
        {nameProblem && (
          <p id={`${nameId}-problem`} role="alert" className="mt-1 text-danger">
            {nameProblem}
          </p>
        )}
      </div>
      <UploadStatus state={upload.state} onCancel={upload.cancel} />
      <div>
        <Button type="submit" variant="primary" disabled={!file || busy}>
          {upload.state.status === "failed" ? "Upload again" : "Create project"}
        </Button>
      </div>
    </form>
  );
}
