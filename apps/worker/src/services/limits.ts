/** Limits that keep one visitor from using up what everybody shares. There are no accounts yet, see D8. */
import type { Context } from "hono";
import type { AppContext, Env } from "../env";
import { ApiError } from "../errors";

/** Call it before anything that costs processing time or storage. */
export async function limitWork(c: Context<AppContext>): Promise<void> {
  // Browser tests and developers send everything from one address.
  if (c.env.ENVIRONMENT === "development") return;
  const { success } = await c.env.WORK_LIMIT.limit({ key: network(c.req.header("CF-Connecting-IP")) });
  if (!success) {
    throw new ApiError("too_many_requests", "Too many requests in a short time. Wait a minute and try again.");
  }
}

/** One connection usually has a whole /64 network of IPv6 addresses, so only that part counts. */
export function network(address = "unknown"): string {
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("::");
  const groups = head.split(":").filter(Boolean);
  if (tail !== undefined) {
    const rest = tail.split(":").filter(Boolean);
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return groups.slice(0, 4).join(":");
}

/** Storage is limited or costs money, and guests can start as many sessions as they like. */
export async function assertRoomFor(env: Env, bytes: number): Promise<void> {
  // R2 does not say how much it holds, so there only the uploaded drawings count.
  const stored =
    env.FILES.used?.() ??
    (await env.DB.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS stored FROM drawings").first<number>("stored"));
  if ((stored ?? 0) + bytes > Number(env.MAX_STORED_BYTES)) {
    throw new ApiError("limit_reached", "There is no room for more drawings on this server at the moment.");
  }
}
