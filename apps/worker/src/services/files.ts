import type { Env } from "../env";
import type { ProcessedFile } from "./processor";

/** Refused by the store when the hash is wrong. It is stored, so the file can be sent back as it is. */
export async function storeStream(
  env: Env,
  key: string,
  file: Pick<ProcessedFile<unknown>, "body" | "size" | "sha256">,
  contentType: string,
): Promise<void> {
  const fixed = new FixedLengthStream(file.size);
  await Promise.all([
    env.FILES.put(key, fixed.readable, { httpMetadata: { contentType }, sha256: file.sha256 }),
    file.body.pipeTo(fixed.writable),
  ]);
}
