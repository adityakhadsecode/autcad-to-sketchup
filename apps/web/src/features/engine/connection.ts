/** Takes tasks from the server, one connection per tab. See packages/shared/src/contracts/engine.ts. */
import {
  ENGINE_BUSY,
  ENGINE_PING,
  ENGINE_PONG,
  ENGINE_STATUS_HEADER,
  type EngineTask,
  PROCESSOR_HEADERS,
  engineTaskSchema,
} from "@planform/shared";
import { startSession } from "@/lib/api";
import type { Engine } from "./engine";
import type { EngineAnswer } from "./python";

const PING_MS = 30_000;
const BUSY_MS = 20_000;
const RETRY_MS = [1000, 2000, 5000, 15_000];

/** Connects, and connects again whenever the connection is lost. Returns what ends it. */
export function connect(engine: Pick<Engine, "run">): () => void {
  const address = new URL("/api/engine", window.location.href);
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  let failures = 0;
  let ended = false;
  let socket: WebSocket | undefined;
  let again: ReturnType<typeof setTimeout>;

  const open = async () => {
    // Without a session the connection is refused, and a WebSocket does not say why.
    await startSession().catch(() => undefined);
    if (ended) return;
    const current = new WebSocket(address);
    socket = current;
    // The answer shows that the server is still there. Without one, the connection only seems to be open.
    let answered = true;
    const ping = setInterval(() => {
      if (!answered) current.close();
      else if (current.readyState === WebSocket.OPEN) {
        answered = false;
        current.send(ENGINE_PING);
      }
    }, PING_MS);
    current.onopen = () => {
      failures = 0;
    };
    current.onmessage = ({ data }) => {
      answered = true;
      if (data === ENGINE_PONG) return;
      const busy = setInterval(() => {
        if (current.readyState === WebSocket.OPEN) current.send(ENGINE_BUSY);
      }, BUSY_MS);
      void work(engine, engineTaskSchema.parse(JSON.parse(String(data)))).finally(() => clearInterval(busy));
    };
    current.onclose = () => {
      clearInterval(ping);
      if (!ended) again = setTimeout(() => void open(), RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
    };
  };
  void open();
  return () => {
    ended = true;
    clearTimeout(again);
    socket?.close();
  };
}

async function work(engine: Pick<Engine, "run">, { id, path }: EngineTask): Promise<void> {
  const address = `/api/engine/tasks/${id}`;
  try {
    const request = await fetch(address);
    // The server does not wait for it any more.
    if (request.status === 404) return;
    if (!request.ok) throw new Error(`the task could not be fetched: ${request.status}`);
    const optionsLength = Number(request.headers.get(PROCESSOR_HEADERS.optionsLength));
    await send(address, await engine.run(path, { body: await request.arrayBuffer(), optionsLength }));
  } catch (error) {
    console.error("A task of the CAD engine failed", error);
    const problem = { code: "processor_error", message: "The drawing did not reach the CAD engine.", retryable: true };
    const body = new TextEncoder().encode(JSON.stringify({ error: problem })).buffer;
    // If this does not work either, the server gives up after a while and tries again.
    await send(address, { status: 500, headers: {}, body }).catch(() => undefined);
  }
}

async function send(address: string, { status, headers, body }: EngineAnswer): Promise<void> {
  const response = await fetch(address, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", ...headers, [ENGINE_STATUS_HEADER]: String(status) },
    body,
  });
  // The server says itself what is wrong with an answer, for example that there is no room for it.
  if (!response.ok && response.status >= 500) throw new Error(`the answer was refused: ${response.status}`);
}
