/** What the API needs from a store of files. R2 offers all of it, and `SqliteFiles` does the same. */

export interface StoredFile {
  size: number;
  httpEtag: string;
  checksums: { toJSON(): { sha256?: string } };
  /** Missing when the caller already has this version, see `onlyIf`. */
  body?: ReadableStream;
  json?<T>(): Promise<T>;
}

export type StoredFileBody = StoredFile & Required<Pick<StoredFile, "body" | "json">>;

export interface FileStore {
  /** Replaces a file as a whole, or not at all: when the content breaks off or has another hash, it fails. */
  put(
    key: string,
    value: ReadableStream | string,
    options?: { httpMetadata?: { contentType?: string }; sha256?: string },
  ): Promise<{ size: number } | null>;
  /** With `onlyIf`, the body is only sent if the version named in If-None-Match is not the current one. */
  get(
    key: string,
    options: { onlyIf: Headers; range?: { offset: number; length: number } },
  ): Promise<StoredFile | null>;
  get(key: string): Promise<StoredFileBody | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options: { prefix: string }): Promise<{ objects: { key: string }[]; truncated: boolean }>;
  /** All that is stored, if the store knows it. */
  used?(): number;
}
