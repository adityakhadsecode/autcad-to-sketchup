# API

Schemas: [`packages/shared/src/schemas/api.ts`](../packages/shared/src/schemas/api.ts). They are the
source of truth; this page explains behaviour.

## Worker API

Base path `/api`, same origin as the web app. All bodies are JSON except the upload.

| Method and path | Purpose | Success |
|---|---|---|
| `GET /health` | Liveness | 200 |
| `GET /config` | Upload limit and accepted extensions | 200 |
| `POST /session` | Starts a guest session, or keeps the current one | 204 and cookie |
| `GET /projects` | The user's projects, last changed first | 200 |
| `POST /projects` `{name}` | Creates a project (at most 100 per user) | 201 |
| `GET /projects/:id` | Project with drawing, current job and its log | 200 |
| `PATCH /projects/:id` `{name}` | Renames | 200 |
| `DELETE /projects/:id` | Deletes the project and all its files | 204 |
| `PUT /projects/:id/drawing` | Uploads a DXF and starts parsing it | 202 |
| `POST /projects/:id/drawing/parse` | Parses the current drawing again | 202 |
| `PUT /projects/:id/drawing/unit` `{unit}` | Stores the unit confirmed by the user | 200 |
| `GET /projects/:id/drawing/source` | The uploaded file | 200 |
| `GET /projects/:id/drawing/ir` | The parsed drawing. `?download` sets a file name | 200, 304 |

**Session.** Every endpoint under `/projects` needs the `planform_session` cookie (HttpOnly,
SameSite=Lax). Without it the answer is 401 `unauthenticated`; the client then calls `POST /session`
once and repeats the request. Something that belongs to another user answers 404, exactly like something
that does not exist.

**Origin.** Write requests with an `Origin` header that is not in `APP_ORIGINS` are refused (403).

**Upload.** The body is the raw file. `Content-Length` is required. `X-Filename` carries the
percent-encoded file name. The Worker checks the extension, the declared and the real size, and the
leading bytes, and stores the file under a generated key.

**Job.** `queued → processing → succeeded | failed`. Poll `GET /projects/:id` while it is one of the
first two. `job.events` is the user-readable log, `job.error` the reason for a failure.

### Errors

```json
{ "error": { "code": "file_too_large", "message": "Written for the user, and safe to show." } }
```

Codes are listed in `errorCodeSchema`. Messages never contain storage keys, paths or stack traces.

## CAD processor

Only the Worker calls it. Contract:
[`packages/shared/src/contracts/processor.ts`](../packages/shared/src/contracts/processor.ts), Python side
in `app/security.py`.

| Method and path | Purpose |
|---|---|
| `GET /healthz` | Liveness, unsigned |
| `POST /v1/parse` | DXF bytes in, `DrawingIR` JSON out. A digest is in the `X-Drawing-Summary` header (base64url JSON) |

Signed headers: `X-Timestamp` (Unix seconds, at most 300 s off), `X-Content-SHA256` (hex digest of the
body) and `X-Signature`, the hex HMAC-SHA256 of

```
v1\n{timestamp}\n{METHOD}\n{path}\n{content sha256}
```

Errors add `retryable`. It is `false` when the same file would fail again; the queue then fails the job
at once. Otherwise it retries after 5, 20 and 60 seconds.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `CAD_PROCESSOR_SECRET` | none, required | Shared with the Worker, at least 24 characters |
| `CAD_PROCESSOR_MAX_UPLOAD_BYTES` | 50 MB | |
| `CAD_PROCESSOR_MAX_ENTITIES` | 250,000 | After blocks are expanded |
| `CAD_PROCESSOR_PARSE_TIMEOUT_SECONDS` | 120 | |
| `CAD_PROCESSOR_MEMORY_LIMIT_MB` | 2048 | Per parse |
| `CAD_PROCESSOR_MAX_CONCURRENT_JOBS` | 2 | More answer `processor_busy`, which is retried |

The upload limit exists in three places: `MAX_UPLOAD_BYTES` (Worker, enforced), the processor's own
limit, and `proxyClientMaxBodySize` in `apps/web/next.config.ts`, which must stay above the other two.
