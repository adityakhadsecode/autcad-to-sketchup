/** What the API relies on. Both stores have to pass: R2 shows that the tests are right. */
import { expect, it } from "vitest";
import type { FileStore } from "../src/services/file-store";
import { sha256 } from "./helpers";

const MB = 1_048_576;
const bytesOf = async (body: ReadableStream | undefined) => new Uint8Array(await new Response(body).arrayBuffer());
/** `toEqual` takes seconds for a megabyte. */
const same = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);

/** Different at every place, so that pieces in the wrong order are noticed. */
const content = (size: number) => Uint8Array.from({ length: size }, (_, index) => (index * 31 + (index >> 8)) % 251);

/** Arrives in parts of any size, as from a network. */
function streamOf(bytes: Uint8Array, part = 700_001): ReadableStream {
  const { readable, writable } = new FixedLengthStream(bytes.byteLength);
  void (async () => {
    const writer = writable.getWriter();
    for (let at = 0; at < bytes.byteLength; at += part) await writer.write(bytes.slice(at, at + part));
    await writer.close();
  })().catch(() => undefined);
  return readable;
}

export function describeFileStore(use: (test: (files: FileStore) => Promise<void>) => Promise<void>): void {
  const check = (name: string, test: (files: FileStore) => Promise<void>) => it(name, () => use(test));

  check("gives back what was stored", async (files) => {
    for (const size of [1, MB - 1, MB, MB + 1, 3 * MB + 5]) {
      const bytes = content(size);
      expect((await files.put("a", streamOf(bytes)))?.size).toBe(size);
      const file = await files.get("a");
      expect(file?.size).toBe(size);
      expect(same(await bytesOf(file?.body), bytes)).toBe(true);
    }
  });

  check("stores and reads JSON", async (files) => {
    await files.put("a", JSON.stringify({ name: "Küche" }), { httpMetadata: { contentType: "application/json" } });
    expect(await (await files.get("a"))?.json()).toEqual({ name: "Küche" });
    expect(await files.get("b")).toBeNull();
  });

  check("sends a part of a file", async (files) => {
    const bytes = content(2 * MB + 100);
    await files.put("a", streamOf(bytes));
    for (const [offset, length] of [[0, 10], [MB - 5, 10], [MB, MB], [2 * MB - 1, 101]] as const) {
      const file = await files.get("a", { onlyIf: new Headers(), range: { offset, length } });
      expect(same(await bytesOf(file?.body), bytes.slice(offset, offset + length))).toBe(true);
    }
  });

  check("sends nothing to those who have the current version", async (files) => {
    await files.put("a", "one");
    const first = await files.get("a");
    await first?.body.cancel();
    const known = { onlyIf: new Headers({ "If-None-Match": first?.httpEtag ?? "" }) };
    const again = await files.get("a", known);
    expect(again).toMatchObject({ size: 3, httpEtag: first?.httpEtag });
    expect(again?.body).toBeUndefined();

    await files.put("a", "two");
    expect(await bytesOf((await files.get("a", known))?.body)).toEqual(new TextEncoder().encode("two"));
  });

  check("remembers the hash, and refuses a file with another one", async (files) => {
    await files.put("a", streamOf(new TextEncoder().encode("one")), { sha256: await sha256("one") });
    await expect(
      files.put("a", streamOf(new TextEncoder().encode("two")), { sha256: await sha256("three") }),
    ).rejects.toThrow();
    const file = await files.get("a");
    expect(file?.checksums.toJSON().sha256).toBe(await sha256("one"));
    expect(await bytesOf(file?.body)).toEqual(new TextEncoder().encode("one"));
  });

  check("keeps the old file when an upload breaks off", async (files) => {
    await files.put("a", "one");
    const { readable, writable } = new FixedLengthStream(2 * MB);
    const sent = (async () => {
      const writer = writable.getWriter();
      await writer.write(content(MB + 10));
      await writer.abort(new Error("connection lost"));
    })().catch(() => undefined);
    await expect(files.put("a", readable)).rejects.toThrow();
    await sent;
    expect(await bytesOf((await files.get("a"))?.body)).toEqual(new TextEncoder().encode("one"));
  });

  check("lists and deletes files by the start of their key", async (files) => {
    for (const key of ["p/1/a", "p/1/b", "p/10/a", "p/1%/a"]) await files.put(key, key);
    const keys = async (prefix: string) => (await files.list({ prefix })).objects.map(({ key }) => key);
    expect(await keys("p/1/")).toEqual(["p/1/a", "p/1/b"]);
    await files.delete(await keys("p/1/"));
    await files.delete("missing");
    expect(await keys("p/")).toEqual(["p/1%/a", "p/10/a"]);
    expect(await files.get("p/1/a")).toBeNull();
  });
}
