/** Checks an upload while streaming it to R2. The file is never held in memory as a whole. */
import { SIGNATURE_BYTES, detectSignature } from "@planform/shared";
import type { Env } from "../env";
import { ApiError } from "../errors";
import { assertRoomFor } from "./limits";

export const ACCEPTED_EXTENSIONS = [".dxf"];
const MAX_FILENAME_LENGTH = 200;

export interface StoredUpload {
  filename: string;
  size: number;
  sha256: string;
}

export const maxUploadBytes = (env: Env) => Number.parseInt(env.MAX_UPLOAD_BYTES, 10);

/** The name is shown to the user and used for downloads, but never for storage. */
export function cleanFilename(header: string | undefined): string {
  let name = "";
  try {
    name = decodeURIComponent(header ?? "");
  } catch {
    // Not valid percent-encoding: handled as a missing name.
  }
  name = (name.split(/[\\/]/).pop() ?? "").replace(/\p{C}/gu, "").trim();
  if (!name) throw new ApiError("bad_request", "The file name is missing.");

  const extension = /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? "";
  if (extension === ".dwg") {
    throw new ApiError(
      "dwg_not_supported",
      "DWG is not supported yet. In your CAD program, save the drawing as DXF and upload that.",
    );
  }
  if (!ACCEPTED_EXTENSIONS.includes(extension)) {
    throw new ApiError("unsupported_extension", "Only DXF files can be uploaded.");
  }
  return name.length <= MAX_FILENAME_LENGTH
    ? name
    : name.slice(0, MAX_FILENAME_LENGTH - extension.length) + extension;
}

export async function storeUpload(
  env: Env,
  key: string,
  request: { body: ReadableStream<Uint8Array> | null; filename?: string; contentLength?: string },
): Promise<StoredUpload> {
  const filename = cleanFilename(request.filename);
  const size = Number(request.contentLength);
  const limit = maxUploadBytes(env);
  if (!request.contentLength || !Number.isSafeInteger(size) || size < 0) {
    throw new ApiError("length_required", "The file size is missing from the request.");
  }
  if (size === 0 || !request.body) throw new ApiError("file_empty", "The file is empty.");
  if (size > limit) {
    throw new ApiError(
      "file_too_large",
      `The file is larger than the limit of ${Math.floor(limit / 1_048_576)} MB.`,
    );
  }

  await assertRoomFor(env, size);

  const reader = request.body.getReader();
  const head = await readHead(reader);
  assertDxf(head);

  // FixedLengthStream fails when the body is shorter or longer than announced.
  const fixed = new FixedLengthStream(size);
  const digest = new crypto.DigestStream("SHA-256");
  try {
    const [object] = await Promise.all([
      env.FILES.put(key, fixed.readable, {
        httpMetadata: { contentType: "application/octet-stream" },
      }),
      copy(head, reader, fixed.writable, digest),
    ]);
    if (object?.size !== size) throw new Error("size mismatch");
  } catch {
    await env.FILES.delete(key);
    throw new ApiError("upload_incomplete", "The upload was interrupted. Try again.");
  }
  const sha256 = Array.from(new Uint8Array(await digest.digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return { filename, size, sha256 };
}

async function readHead(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<Uint8Array> {
  let head = new Uint8Array();
  while (head.byteLength < SIGNATURE_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    const joined = new Uint8Array(head.byteLength + value.byteLength);
    joined.set(head);
    joined.set(value, head.byteLength);
    head = joined;
  }
  return head;
}

function assertDxf(head: Uint8Array): void {
  const signature = detectSignature(head);
  if (signature === "dwg") {
    throw new ApiError(
      "dwg_not_supported",
      "This is a DWG file with a .dxf name. In your CAD program, save it as DXF.",
    );
  }
  if (signature === "unknown") {
    throw new ApiError("not_a_dxf", "This file does not contain a DXF drawing.");
  }
}

async function copy(
  head: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  target: WritableStream<Uint8Array>,
  digest: WritableStream<ArrayBuffer | ArrayBufferView>,
): Promise<void> {
  const writers = [target.getWriter(), digest.getWriter()];
  const write = (chunk: Uint8Array) => Promise.all(writers.map((writer) => writer.write(chunk)));
  try {
    await write(head);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await write(value);
    }
    await Promise.all(writers.map((writer) => writer.close()));
  } catch (error) {
    await Promise.allSettled(writers.map((writer) => writer.abort(error)));
    throw error;
  }
}
