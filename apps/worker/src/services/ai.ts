/**
 * Talks to a language model. Works with DeepSeek and every other service that has the same chat
 * completions API. What the AI may be asked, and what may be done with its answers, is decided in
 * `ai-roles.ts` and `ai-edits.ts`.
 */
import { z } from "zod";
import type { Env } from "../env";
import { logError } from "../errors";

const MAX_ANSWER_TOKENS = 8000;

export interface AiRequest<T> {
  system: string;
  /** Sent as JSON. */
  input: unknown;
  /** The outer form of the answer. An answer without it is asked for again. */
  answer: z.ZodType<T>;
  /** For one attempt, and for all of them with the time between. */
  timeoutMs: number;
  totalMs: number;
  retryDelaysMs: readonly number[];
}

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string().nullish() }),
      }),
    )
    .min(1),
});

export const aiHost = (env: Env): string | null =>
  env.AI_API_KEY && env.AI_BASE_URL ? new URL(env.AI_BASE_URL).host : null;

class Temporary extends Error {}

/** Throws when the service cannot be used, or gives no answer in the right form. */
export async function askAi<T>(env: Env, request: AiRequest<T>): Promise<T> {
  const end = Date.now() + request.totalMs;
  for (let attempt = 0; ; attempt++) {
    try {
      return await tryOnce(env, request, Math.min(request.timeoutMs, end - Date.now()));
    } catch (error) {
      const delay = request.retryDelaysMs[attempt];
      const over = delay === undefined || Date.now() + 2 * delay >= end;
      if (!(error instanceof Temporary) || over) throw error;
      logError("the AI service failed, trying again", error);
      await scheduler.wait(delay);
    }
  }
}

async function tryOnce<T>(env: Env, { system, input, answer }: AiRequest<T>, timeoutMs: number): Promise<T> {
  const url = `${env.AI_BASE_URL.replace(/\/+$/, "")}/chat/completions`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.AI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: env.AI_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(input) },
        ],
        response_format: { type: "json_object" },
        // These tasks need no long reasoning, and this keeps the same input close to the same answer.
        thinking: { type: "disabled" },
        temperature: 0,
        max_tokens: MAX_ANSWER_TOKENS,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Temporary("no connection");
  }
  if (!response.ok) {
    // Never the body: it may repeat the request.
    await response.body?.cancel();
    const temporary = response.status === 408 || response.status === 429 || response.status >= 500;
    throw new (temporary ? Temporary : Error)(`status ${response.status}`);
  }

  const completion = completionSchema.safeParse(await response.json().catch(() => null));
  const choice = completion.data?.choices[0];
  if (!choice) throw new Temporary("unexpected answer");
  if (choice.finish_reason === "length") throw new Error("the answer was cut off");
  try {
    return answer.parse(JSON.parse(choice.message.content ?? ""));
  } catch {
    // The service sometimes returns nothing but blanks; the next try usually works.
    throw new Temporary("the answer is not the requested JSON");
  }
}
