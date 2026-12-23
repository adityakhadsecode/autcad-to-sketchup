"use client";

import { useState } from "react";
import { Button } from "@/components/button";
import { FilePicker } from "./file-picker";
import { UploadStatus } from "./upload-status";
import { useUpload } from "./use-upload";

/** Uploads a drawing to an existing project, for the first time or in place of the current one. */
export function ReplaceDrawing({ projectId, onDone }: { projectId: string; onDone?: () => void }) {
  const upload = useUpload();
  const [file, setFile] = useState<File | null>(null);
  const busy = upload.state.status === "uploading";
  return (
    <div className="flex flex-col gap-4">
      <FilePicker file={file} onChange={setFile} disabled={busy} />
      <UploadStatus state={upload.state} onCancel={upload.cancel} />
      <div>
        <Button
          variant="primary"
          disabled={!file || busy}
          onClick={async () => {
            if (file && (await upload.start(file, async () => projectId))) onDone?.();
          }}
        >
          Upload drawing
        </Button>
      </div>
    </div>
  );
}
