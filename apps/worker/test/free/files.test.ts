import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SqliteFiles } from "../../src/services/sqlite-files";
import { describeFileStore } from "../file-store";
import { env } from "./helpers";

const withStorage = (test: (storage: DurableObjectStorage) => Promise<void>) =>
  runInDurableObject(env.BACKEND.get(env.BACKEND.newUniqueId()), (_, state) => test(state.storage));

describe("files in SQLite", () => {
  describeFileStore((test) => withStorage((storage) => test(new SqliteFiles(storage))));

  it("frees the space of files that are gone", () =>
    withStorage(async (storage) => {
      const files = new SqliteFiles(storage);
      const before = files.used();
      await files.put("a", "x".repeat(5_000_000));
      await files.put("a", "y".repeat(5_000_000));
      expect(files.used() - before).toBeGreaterThan(5_000_000);
      expect(files.used() - before).toBeLessThan(6_000_000);
      await files.delete("a");
      expect(files.used() - before).toBeLessThan(100_000);
    }));

  it("removes what an upload left behind that a restart cut off", () =>
    withStorage(async (storage) => {
      const files = new SqliteFiles(storage);
      await files.put("a", "kept");
      storage.sql.exec("INSERT INTO pieces (file_id, number, content) VALUES (1, 0, x'00')");
      const restarted = new SqliteFiles(storage);
      expect(storage.sql.exec("SELECT COUNT(*) AS n FROM pieces").one()).toEqual({ n: 1 });
      expect(await (await restarted.get("a"))?.body.pipeThrough(new TextDecoderStream()).getReader().read()).toMatchObject({
        value: "kept",
      });
    }));
});
