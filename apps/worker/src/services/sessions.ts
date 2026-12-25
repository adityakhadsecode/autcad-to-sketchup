/**
 * Guest sessions: each browser gets a random token that owns its projects. The database only holds the
 * token's hash, so a leaked database does not give access. See D8 in docs/architecture.md.
 */
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { AppContext, Env } from "../env";
import { ApiError } from "../errors";
import { limitWork } from "./limits";

export const SESSION_COOKIE = "planform_session";
const SESSION_DAYS = 180;
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

const toHex = (buffer: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");

const hashToken = async (token: string) =>
  toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));

const expiry = () => new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();

async function findUser(env: Env, token: string | undefined): Promise<string | null> {
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  return env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?")
    .bind(await hashToken(token), new Date().toISOString())
    .first<string>("user_id");
}

/** Renews the caller's session, or starts a new one. */
export async function ensureSession(c: Context<AppContext>): Promise<void> {
  let token = getCookie(c, SESSION_COOKIE);
  if (token && (await findUser(c.env, token))) {
    await c.env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
      .bind(expiry(), await hashToken(token))
      .run();
  } else {
    await limitWork(c);
    token = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const userId = crypto.randomUUID();
    const now = new Date().toISOString();
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").bind(userId, now),
      c.env.DB.prepare(
        "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      ).bind(await hashToken(token), userId, now, expiry()),
    ]);
  }
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== "development",
    sameSite: "Lax",
    path: "/api",
    maxAge: SESSION_DAYS * 86_400,
  });
}

export const requireSession = createMiddleware<AppContext>(async (c, next) => {
  const userId = await findUser(c.env, getCookie(c, SESSION_COOKIE));
  if (!userId) throw new ApiError("unauthenticated", "Your session has ended. Reload the page.");
  c.set("userId", userId);
  await next();
});

export const isOwnOrigin = (c: Context<AppContext>, origin: string) =>
  [new URL(c.req.url).origin, ...(c.env.APP_ORIGINS?.split(",") ?? [])].includes(origin);

/** Refuses writes sent by other sites. Requests without an Origin header do not come from a page. */
export const requireSameOrigin = createMiddleware<AppContext>(async (c, next) => {
  const origin = c.req.header("Origin");
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  if (isWrite && origin && !isOwnOrigin(c, origin)) {
    throw new ApiError("forbidden_origin", "This request came from another site.");
  }
  await next();
});
