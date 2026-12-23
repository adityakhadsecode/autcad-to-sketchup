/** Drawing upload with progress. `fetch` cannot report upload progress, so this uses XMLHttpRequest. */
import { type Project, projectSchema } from "@planform/shared";
import { ApiRequestError, startSession, toRequestError } from "./api";

export interface UploadOptions {
  onProgress: (fraction: number) => void;
  signal: AbortSignal;
}

function put(projectId: string, file: File, { onProgress, signal }: UploadOptions) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    request.open("PUT", `/api/projects/${projectId}/drawing`);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    // Header values are limited to Latin-1, file names are not.
    request.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onload = () => resolve({ status: request.status, body: request.responseText });
    request.onerror = () =>
      reject(
        new ApiRequestError(
          "network_error",
          "The upload was interrupted. Check your connection and try again.",
        ),
      );
    request.onabort = () => reject(new ApiRequestError("cancelled", "The upload was cancelled."));
    request.onloadend = () => signal.removeEventListener("abort", abort);
    if (signal.aborted) {
      reject(new ApiRequestError("cancelled", "The upload was cancelled."));
      return;
    }
    signal.addEventListener("abort", abort);
    request.send(file);
  });
}

export async function uploadDrawing(
  projectId: string,
  file: File,
  options: UploadOptions,
): Promise<Project> {
  let result = await put(projectId, file, options);
  if (result.status === 401) {
    await startSession();
    result = await put(projectId, file, options);
  }
  if (result.status < 200 || result.status >= 300) throw toRequestError(result.status, result.body);
  return projectSchema.parse(JSON.parse(result.body));
}
