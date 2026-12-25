/**
 * Gives the work of the CAD processor to the browser of the user it belongs to. That costs nothing, and a user can
 * only ever get their own drawings and harm their own results. See D29 in docs/architecture.md, and
 * packages/shared/src/contracts/engine.ts for the messages.
 *
 * Tasks only live in memory. If they are lost, the backend starts the job again that waits for them.
 */
import {
  ENGINE_PING,
  ENGINE_PONG,
  ENGINE_STATUS_HEADER,
  type EngineTask,
  PROCESSOR_HEADERS,
  PROCESSOR_RESOLVE_PATH,
} from "@planform/shared";
import { ApiError, notFound } from "../errors";
import { ProcessorFailure } from "./processor";

/** How long a user waits who saves a change while the page connects again. Jobs wait until the user is back. */
const CONNECT_MS = 30_000;
/** Tabs of one user. The oldest one gives way. */
const MAX_CONNECTIONS = 8;
const ANSWER_HEADERS = ["Content-Type", PROCESSOR_HEADERS.summary, PROCESSOR_HEADERS.contentSha256];

interface Task extends EngineTask {
  userId: string;
  headers: Headers;
  /** Null when the page has fetched it. */
  body: BodyInit | null;
  resolve: (response: Response) => void;
  reject: (reason: ProcessorFailure) => void;
  /** For the work of the page, in milliseconds. */
  timeout: number;
  timer?: ReturnType<typeof setTimeout>;
  /** The connection that got the task. */
  socket?: WebSocket;
}

const unavailable = (message: string) => new ProcessorFailure("processor_unavailable", message, true);

export class BrowserEngines {
  private readonly tasks = new Map<string, Task>();

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly onConnect: (userId: string) => void,
  ) {
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(ENGINE_PING, ENGINE_PONG));
  }

  /** Who is connected. */
  users(): Set<string> {
    return new Set(this.ctx.getWebSockets().flatMap((socket) => this.ctx.getTags(socket)));
  }

  /** Answers the page that wants to work for its user. */
  connect(userId: string): Response {
    const open = this.ctx.getWebSockets(userId);
    for (const socket of open.slice(0, Math.max(0, open.length + 1 - MAX_CONNECTIONS))) {
      socket.close(1000, "too many tabs");
    }
    const { 0: client, 1: server } = new WebSocketPair();
    // Kept by the runtime, so that this object can sleep while nothing happens.
    this.ctx.acceptWebSocket(server, [userId]);
    for (const task of this.tasks.values()) {
      if (task.userId === userId && !task.socket) this.offer(task);
    }
    this.onConnect(userId);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** A tab was closed or lost its connection. What it was working on is not going to arrive. */
  disconnected(socket: WebSocket): void {
    for (const task of this.tasks.values()) {
      if (task.socket === socket) {
        const message = "Planform was closed or reloaded in the meantime.";
        task.reject(new ProcessorFailure("processor_unavailable", message, true, true));
      }
    }
  }

  /** Takes the place of a request to the CAD processor. */
  async call(
    userId: string,
    path: EngineTask["path"],
    { body, headers, timeout }: { body: BodyInit; headers: Headers; timeout: number },
  ): Promise<Response> {
    const { promise, resolve, reject } = Promise.withResolvers<Response>();
    const task: Task = { id: crypto.randomUUID(), userId, path, headers, body, timeout, resolve, reject };
    this.tasks.set(task.id, task);
    if (!this.offer(task) && path === PROCESSOR_RESOLVE_PATH) {
      task.timer = setTimeout(
        () => reject(unavailable("The connection was lost. Try again in a moment, or reload the page.")),
        CONNECT_MS,
      );
    }
    try {
      return await promise;
    } finally {
      if (task.timer) clearTimeout(task.timer);
      this.tasks.delete(task.id);
    }
  }

  /** What the page needs for a task. It can be fetched once. */
  open(userId: string, id: string): Response {
    const task = this.find(userId, id);
    const { body, headers } = task;
    if (!body) throw notFound("This task");
    task.body = null;
    return new Response(body, {
      headers: {
        "Content-Type": "application/octet-stream",
        [PROCESSOR_HEADERS.optionsLength]: headers.get(PROCESSOR_HEADERS.optionsLength) ?? "0",
      },
    });
  }

  /** Hands over the answer of the page. Returns when all of it was used. */
  async answer(userId: string, id: string, size: number, { headers, body }: Request): Promise<void> {
    const task = this.find(userId, id);
    const status = Number(headers.get(ENGINE_STATUS_HEADER));
    if (!body || !(status === 200 || (status >= 400 && status <= 599))) {
      throw new ApiError("bad_request", "This is not an answer of the CAD engine.");
    }
    const answer = new Headers({ "Content-Length": String(size) });
    for (const name of ANSWER_HEADERS) {
      const value = headers.get(name);
      if (value) answer.set(name, value);
    }
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    this.tasks.delete(id);
    task.resolve(new Response(readable, { status, headers: answer }));
    // It breaks off when the receiver does not want the rest. The receiver then says why.
    await body.pipeTo(writable).catch(() => undefined);
  }

  /** Ends a task whose answer cannot be taken. Another try would end the same way. */
  refuse(userId: string, id: string, { code, message }: ApiError): void {
    this.find(userId, id).reject(new ProcessorFailure(code, message, false));
  }

  /** To the tab that has the least to do. Without a tab the task waits for one, see `connect`. */
  private offer(task: Task): boolean {
    const load = (socket: WebSocket) =>
      [...this.tasks.values()].filter((other) => other.socket === socket).length;
    const sockets = this.ctx.getWebSockets(task.userId).sort((a, b) => load(a) - load(b));
    for (const socket of sockets) {
      try {
        socket.send(JSON.stringify({ id: task.id, path: task.path } satisfies EngineTask));
        task.socket = socket;
        if (task.timer) clearTimeout(task.timer);
        const giveUp = () => task.reject(unavailable("The browser did not answer in time."));
        task.timer = setTimeout(giveUp, task.timeout);
        return true;
      } catch {
        // It is being closed.
      }
    }
    return false;
  }

  private find(userId: string, id: string): Task {
    const task = this.tasks.get(id);
    if (task?.userId !== userId) throw notFound("This task");
    return task;
  }
}
