/**
 * Files in the SQLite database of a Durable Object. The free plan of Cloudflare includes it, while R2 asks for a
 * payment method. A row holds at most 2 MB, so files are cut into pieces. See D29 in docs/architecture.md.
 */
import type { FileStore, StoredFile, StoredFileBody } from "./file-store";

const PIECE_BYTES = 1_048_576;

interface FileRow extends Record<string, SqlStorageValue> {
  id: number;
  size: number;
  sha256: string;
}

export class SqliteFiles implements FileStore {
  private readonly sql: SqlStorage;

  constructor(private readonly storage: DurableObjectStorage) {
    this.sql = storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS files (
        key TEXT PRIMARY KEY, id INTEGER NOT NULL UNIQUE, size INTEGER NOT NULL, sha256 TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS pieces (
        file_id INTEGER NOT NULL, number INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY (file_id, number)
      );
      -- Left over from uploads that were cut off by a restart.
      DELETE FROM pieces WHERE file_id NOT IN (SELECT id FROM files);
    `);
  }

  async put(
    key: string,
    value: ReadableStream | string,
    options: { sha256?: string } = {},
  ): Promise<{ size: number }> {
    // Not a counter: several files can arrive at the same time.
    const id = crypto.getRandomValues(new Uint32Array(1))[0]! + Date.now() * 2 ** 10;
    const digest = new crypto.DigestStream("SHA-256");
    const hashed = digest.getWriter();
    let size = 0;
    let number = 0;
    const store = async (piece: Uint8Array) => {
      this.sql.exec("INSERT INTO pieces (file_id, number, content) VALUES (?, ?, ?)", id, number++, piece);
      size += piece.byteLength;
      await hashed.write(piece);
    };
    try {
      const stream = typeof value === "string" ? new Blob([value]).stream() : value;
      const pending = new Uint8Array(PIECE_BYTES);
      let filled = 0;
      for await (const chunk of stream as ReadableStream<Uint8Array>) {
        for (let start = 0; start < chunk.byteLength; ) {
          const part = chunk.subarray(start, start + PIECE_BYTES - filled);
          pending.set(part, filled);
          filled += part.byteLength;
          start += part.byteLength;
          if (filled === PIECE_BYTES) {
            await store(pending.slice());
            filled = 0;
          }
        }
      }
      if (filled) await store(pending.slice(0, filled));
      await hashed.close();
      const sha256 = toHex(await digest.digest);
      if (options.sha256 && options.sha256 !== sha256) throw new Error("the file has another hash than expected");
      this.storage.transactionSync(() => {
        this.remove(key);
        this.sql.exec("INSERT INTO files (key, id, size, sha256) VALUES (?, ?, ?, ?)", key, id, size, sha256);
      });
    } catch (error) {
      this.sql.exec("DELETE FROM pieces WHERE file_id = ?", id);
      throw error;
    }
    return { size };
  }

  get(
    key: string,
    options: { onlyIf: Headers; range?: { offset: number; length: number } },
  ): Promise<StoredFile | null>;
  get(key: string): Promise<StoredFileBody | null>;
  async get(
    key: string,
    { onlyIf, range }: { onlyIf?: Headers; range?: { offset: number; length: number } } = {},
  ): Promise<StoredFile | null> {
    const row = this.sql.exec<FileRow>("SELECT id, size, sha256 FROM files WHERE key = ?", key).toArray()[0];
    if (!row) return null;
    const { id, size, sha256 } = row;
    const httpEtag = `"${sha256}"`;
    const file = { size, httpEtag, checksums: { toJSON: () => ({ sha256 }) } };
    // A proxy that compresses the answer marks the tag as weak.
    const known = onlyIf?.get("If-None-Match")?.split(",").map((tag) => tag.trim().replace(/^W\//, ""));
    if (known?.includes(httpEtag) || known?.includes("*")) return file;
    const { offset, length } = range ?? { offset: 0, length: size };
    return {
      ...file,
      body: this.read(id, offset, offset + length),
      json: <T>() => new Response(this.read(id, 0, size)).json<T>(),
    };
  }

  async delete(keys: string | string[]): Promise<void> {
    this.storage.transactionSync(() => {
      for (const key of typeof keys === "string" ? [keys] : keys) this.remove(key);
    });
  }

  async list({ prefix }: { prefix: string }): Promise<{ objects: { key: string }[]; truncated: boolean }> {
    const objects = this.sql
      .exec<{ key: string }>("SELECT key FROM files WHERE substr(key, 1, ?) = ? ORDER BY key", prefix.length, prefix)
      .toArray();
    return { objects, truncated: false };
  }

  used(): number {
    return this.sql.databaseSize;
  }

  private remove(key: string): void {
    this.sql.exec("DELETE FROM pieces WHERE file_id IN (SELECT id FROM files WHERE key = ?)", key);
    this.sql.exec("DELETE FROM files WHERE key = ?", key);
  }

  /** One piece at a time, when the receiver is ready for it. */
  private read(id: number, start: number, end: number): ReadableStream {
    let at = start;
    return new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (at >= end) {
          controller.close();
          return;
        }
        const number = Math.floor(at / PIECE_BYTES);
        const row = this.sql
          .exec<{ content: ArrayBuffer }>("SELECT content FROM pieces WHERE file_id = ? AND number = ?", id, number)
          .toArray()[0];
        if (!row) throw new Error("the file was replaced while it was read");
        const first = number * PIECE_BYTES;
        controller.enqueue(new Uint8Array(row.content).subarray(at - first, end - first));
        at = Math.min(end, first + PIECE_BYTES);
      },
    });
  }
}

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
