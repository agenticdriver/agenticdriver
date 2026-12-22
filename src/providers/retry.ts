import { setTimeout as delay } from "node:timers/promises";
import type { RetryPolicy } from "../types.js";

/** Milliseconds asked for by `Retry-After`; undefined when absent, null when unreadable. */
export function retryAfter(headers: Headers): number | null | undefined {
  const raw = headers.get("retry-after")?.trim();
  if (raw === undefined) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw) * 1000;
  const date = Date.parse(raw);
  return Number.isFinite(date) && new Date(date).toUTCString() === raw
    ? Math.max(0, date - Date.now())
    : null;
}

/** Returns undefined when another attempt is forbidden. Never shortens a provider's hint. */
export function retryDelay(
  headers: Headers,
  attempt: number,
  policy?: RetryPolicy,
): number | undefined {
  if (!policy || attempt >= policy.maxAttempts) return undefined;
  const hint = retryAfter(headers);
  if (hint === null) return undefined;
  const wait = Math.max(
    hint ?? 0,
    (policy.baseDelayMs ?? 500) * 2 ** (attempt - 1),
  );
  if (!Number.isFinite(wait) || wait > (policy.maxDelayMs ?? 30_000))
    return undefined;
  return Math.ceil(wait);
}

/** A 429 response before streaming is a rejected request. Ambiguous network/5xx failures are never replayed. */
export async function fetchWithSafeRetries(
  fetcher: typeof fetch,
  url: URL,
  init: RequestInit & { signal: AbortSignal },
  policy?: RetryPolicy,
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    init.signal.throwIfAborted();
    const response = await fetcher(url, init);
    if (response.status !== 429) return response;
    const wait = retryDelay(response.headers, attempt, policy);
    if (wait === undefined) return response;
    await response.body?.cancel();
    // Waiting for quota is not model/tool progress and does not reset the run's idle timer.
    await delay(wait, undefined, { signal: init.signal });
  }
}
