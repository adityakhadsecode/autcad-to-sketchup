# API

Schemas: [`packages/shared/src/schemas/api.ts`](../packages/shared/src/schemas/api.ts). They are the
source of truth; this page explains behaviour.

## Worker API

Base path `/api`, same origin as the web app. All bodies are JSON except the upload.

| Method and path | Purpose | Success |
|---|---|---|
| `GET /health` | Liveness | 200 |
| `GET /config` | Upload limit, accepted extensions, the host of the AI service or null, and whether the CAD engine runs in the `browser` or on the `server` | 200 |
| `POST /session` | Starts a guest session, or keeps the current one | 204 and cookie |
| `GET /projects` | The user's projects, last changed first | 200 |
| `POST /projects` `{name}` | Creates a project (at most 100 per user) | 201 |
| `GET /projects/:id` | Project with drawing, current job and its log, the revision of the plan, and the last 3D model | 200 |
| `PATCH /projects/:id` `{name}` | Renames | 200 |
| `DELETE /projects/:id` | Deletes the project and all its files | 204 |
| `PUT /projects/:id/drawing` | Uploads a DXF and starts parsing it | 202 |
| `POST /projects/:id/drawing/parse` | Parses the current drawing again | 202 |
| `PUT /projects/:id/drawing/unit` `{unit}` | Stores the unit confirmed by the user, and detects again if it changed | 200 |
| `GET /projects/:id/drawing/source` | The uploaded file | 200 |
| `GET /projects/:id/drawing/ir` | The parsed drawing. `?download` sets a file name | 200, 304 |
| `POST /projects/:id/detection` `{user_roles}` | Stores what layers and blocks hold, and detects again. Replaces the plan | 202 |
| `GET /projects/:id/model` | The plan: building model, resolution, detection report, open questions | 200 |
| `PUT /projects/:id/model` `{revision, model}` | Saves an edited building model. Answers with the new revision and resolution | 200 |
| `POST /projects/:id/suggestions` `{instruction, revision, selection}` | Asks the AI for changes to the plan. Changes nothing | 200 |
| `POST /projects/:id/solid` | Builds the 3D model from the saved plan | 202 |
| `GET /projects/:id/solid` | The last 3D model, see [The files](geometry.md#the-files). `?format=` is `glb` (default), `dae` or `obj`; `&download` adds a file name | 200, 304 |
| `GET /engine` | WebSocket for the page that does the CAD work. Only when `engine` is `browser`, see [below](#cad-engine-in-the-browser) | 101 |
| `GET /engine/tasks/:id` | What to work on | 200 |
| `POST /engine/tasks/:id` | The answer | 204 |

**Session.** Every endpoint under `/projects` and `/engine` needs the `planform_session` cookie (HttpOnly,
SameSite=Lax). Without it the answer is 401 `unauthenticated`; the client then calls `POST /session`
once and repeats the request. Something that belongs to another user answers 404, exactly like something
that does not exist.

**Origin.** Write requests from another website are refused (403). `APP_ORIGINS` can allow more origins; development
needs it for the port of the web app.

**Limits.** New sessions, uploads, parsing, detection and building are limited to 60 in a minute for each network address.
Beyond that, the answer is 429 `too_many_requests`. Uploads answer 409 `limit_reached` when all drawings on the server together
would exceed `MAX_STORED_BYTES`. In the free setup, plans and 3D models count as well.

**Upload.** The body is the raw file. `Content-Length` is required. `X-Filename` carries the
percent-encoded file name. The Worker checks the extension, the declared and the real size, and the
leading bytes, and stores the file under a generated key.

**Job.** `queued → processing → succeeded | failed`. Poll `GET /projects/:id` while it is one of the
first two. `job.events` is the user-readable log, `job.error` the reason for a failure. `job.type` is
`parse`, `detect` or `build`. When the unit is certain, a detection job takes the place of the parse job in the
same transaction, so there is no moment in between that looks finished. If the unit is not certain, the
detection starts when the user confirms it.

**Saving a plan.** `revision` names the version that the change is based on. If the stored one is newer,
the answer is 409 `conflict` and nothing is saved. The model is checked against its schema by the Worker
and resolved again by the processor before it is stored, so a stored plan always has a matching
resolution. A plan cannot be saved while it is about to be replaced by a detection, or in a unit other than
that of the drawing.

**Suggested changes.** `revision` must be the saved one, otherwise the answer is 409 `conflict`. `selection` holds the IDs
that "this" means. The answer has `edits` from a fixed list ([`edits.ts`](../packages/shared/src/schemas/edits.ts)), a
`note` with a question or an explanation, and `dropped`, the number of entries that were not usable. Sizes are in the
unit of the plan. The browser applies the edits and saves the plan like any other change. Errors: `bad_request` when a number
in the text can be read in two ways, `too_many_requests` (429) after ten requests in a minute, and `ai_unavailable`
(503) without a key or when the AI gave no usable answer in 50 seconds.

**Building a 3D model.** The job is in `build`, not in `job`, because it leaves the drawing and the plan as
they are. Only one job runs per drawing; another request answers 409. `solid` describes the last finished
model: its size, the number and volume of each kind of element, what was left out, the formats with their
sizes, and the `revision` of the plan that it shows. It is out of date when `model.revision` is a different one. A failed build leaves the last model in
place. The reasons to refuse a plan are `model_incomplete` (heights are missing, or the plan has errors),
`too_complex` and `geometry_failed`; repeating the request does not help until the plan has changed.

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
| `POST /v1/parse` | DXF bytes in, `DrawingIR` JSON out. Its hash is in `X-Content-SHA256`, a digest in `X-Summary` (base64url JSON) |
| `POST /v1/detect` | `DetectionOptions` JSON directly followed by a `DrawingIR` in, `DetectionResult` out |
| `POST /v1/resolve` | `BuildingModel` in, its `Resolution` out |
| `POST /v1/build` | `BuildingModel` in, all formats out, one after another. The hash of all is in `X-Content-SHA256`, a `SolidSummary` in `X-Summary` |

Signed headers: `X-Timestamp` (Unix seconds, at most 300 s off), `X-Content-SHA256` (hex digest of the
document in the body) and `X-Signature`, the hex HMAC-SHA256 of

```
v2\n{timestamp}\n{METHOD}\n{path}\n{content sha256}\n{options sha256}
```

`/v1/detect` also takes `X-Options-Length` and `X-Options-SHA256`, always together. The options come
first in the body and have their own hash. That way the Worker can stream a large IR from storage under
the hash that it already knows, without reading it into memory. Without options, the last line is empty.

Errors add `retryable`. It is `false` when the same file would fail again; the queue then fails the job
at once. Otherwise it retries after 5, 20 and 60 seconds.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `CAD_PROCESSOR_SECRET` | none, required | Shared with the Worker, at least 24 characters |
| `CAD_PROCESSOR_MAX_UPLOAD_BYTES` | 50 MB | |
| `CAD_PROCESSOR_MAX_ENTITIES` | 250,000 | After blocks are expanded |
| `CAD_PROCESSOR_MAX_IR_BYTES` | 200 MB | Input of a detection |
| `CAD_PROCESSOR_MAX_MODEL_BYTES` | 10 MB | Input of `/v1/resolve` and `/v1/build` |
| `CAD_PROCESSOR_PARSE_TIMEOUT_SECONDS` | 120 | |
| `CAD_PROCESSOR_DETECT_TIMEOUT_SECONDS` | 60 | |
| `CAD_PROCESSOR_RESOLVE_TIMEOUT_SECONDS` | 20 | |
| `CAD_PROCESSOR_BUILD_TIMEOUT_SECONDS` | 60 | |
| `CAD_PROCESSOR_MEMORY_LIMIT_MB` | 2048 | Per process |
| `CAD_PROCESSOR_MAX_CONCURRENT_JOBS` | 2 | Parses, detections and builds. More answer `processor_busy`, which is retried |
| `CAD_PROCESSOR_MAX_CONCURRENT_CHECKS` | 4 | Slots of `/v1/resolve`, because someone waits for those |

The upload limit exists in three places: `MAX_UPLOAD_BYTES` (Worker, enforced), the processor's own
limit, and `proxyClientMaxBodySize` in `apps/web/next.config.ts`, which must stay above the other two.

## CAD engine in the browser

In the free setup ([D29](architecture.md#d29-in-the-free-setup-the-browser-of-the-user-is-the-cad-processor)) the page takes the place of
the CAD processor. The contract is in [`contracts/engine.ts`](../packages/shared/src/contracts/engine.ts):

1. The page opens the WebSocket `/api/engine`, from the same origin and with its session. A user can have 8 of them.
2. The server sends `{id, path}` when there is a task. `path` is one of the endpoints of the CAD processor.
3. The page gets the body with `GET /api/engine/tasks/:id`. Body and headers are those the CAD processor would get, without a signature.
4. It sends the answer with `POST` to the same address, with the status in `X-Engine-Status`. The status 409 `limit_reached`
   says that there is no room for it.

The page sends `ping` every 30 seconds and connects again when no `pong` comes. While it works, it also sends `busy`, which
keeps the task in the memory of the server. A task that does not exist, or belongs to another user, answers 404. The engine
gives up after 300 seconds for reading, 150 for detecting and building, and 50 for resolving.

## AI service

Optional. Any service with the chat completions API works; the default is DeepSeek. It has two uses:

- **Names.** It is asked about layers and blocks whose names the rules do not know. Accepted answers are kept with the
  drawing, so detecting again does not ask about them again.
- **Changes in words.** It turns what a person writes under "Change with AI" into suggested changes (D26).

| Setting of the Worker | Default | Meaning |
|---|---|---|
| `AI_API_KEY` | none | Secret. Without it, no AI is used: unclear names are left to the user, and "Change with AI" is not shown |
| `AI_BASE_URL` | `https://api.deepseek.com` | |
| `AI_MODEL` | `deepseek-flash` | |
| `AI_LIMIT` | 10 in 60 seconds | Rate limit binding in `wrangler.jsonc`, for each user and each Cloudflare location. Only for changes in words |

Set the key with `npx wrangler secret put AI_API_KEY` in `apps/worker`, or in `.dev.vars` for local use. The other settings
can be changed in `wrangler.jsonc`, or for local use in `.dev.vars` as well. For another provider, set all three: its
address without `/chat/completions`, such as `https://models.jarvislabs.net/v1`, the name of a model that it offers, and a
key of it.

To compare models, start the app with one and run `node evaluation/requests.mjs` in `apps/worker`. It asks 56 questions with
known answers about the sample flat, which costs a little money, and lists every answer that is not right.

### Names of layers and blocks

Sent: the names, how often each is used, the number of lines, arcs and texts in it, and the size of blocks
in metres. Not sent: coordinates, texts, the file, its name, or anything about the user. The upload page
names the host when a key is set.

The answer is a role from a fixed list and a confidence for each name. Answers that do not fit the schema,
that name something that was not asked, or that are below 0.6 are ignored. If the walls found with the
answers are less than half as long as those found without, all answers are dropped. A detection never
fails because of the AI; `ai.status` in the plan says what happened.

### Changes in words

Sent: the text of the person, names of rooms and materials, the heights and the roof, and for each element its kind, size,
neighbouring rooms and place on a scale of 0 to 100. In a plan with more than 600
elements, only those that are selected are described, and the others are counted. Not sent: coordinates, the drawing, its name, names of layers, or anything about the user. The panel says so and names the host.

The Worker waits up to 50 seconds. `proxyTimeout` in `apps/web/next.config.ts`, for development, must stay above that.
