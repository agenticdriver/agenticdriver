import type { ErrorInfo } from "./types.js";

export class DriverError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = false,
    public readonly outcome?: "uncertain",
    /** Only with `RATE_LIMITED`. See `ErrorInfo`. */
    public readonly limit?: Pick<ErrorInfo, "resetsAt" | "alternatives">,
  ) {
    super(message);
    this.name = "DriverError";
  }
  static from({ code, message, retryable, outcome, ...limit }: ErrorInfo) {
    return new DriverError(
      code,
      message,
      retryable,
      outcome,
      Object.keys(limit).length ? limit : undefined,
    );
  }
  toJSON(): ErrorInfo {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.outcome ? { outcome: this.outcome } : {}),
      ...this.limit,
    };
  }
}

export function publicError(error: unknown, signal?: AbortSignal): DriverError {
  if (signal?.aborted) {
    return signal.reason instanceof DriverError
      ? signal.reason
      : new DriverError("CANCELLED", "The run was cancelled.");
  }
  if (error instanceof DriverError) return error;
  // Provider bodies, child stderr, and thrown tool errors can contain credentials or user data.
  return new DriverError(
    "INTERNAL_ERROR",
    "The operation failed. Inspect the host's private diagnostics.",
  );
}

/** Stop waiting even if an adapter or tool neglects to observe cancellation. */
export function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    void operation.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

/** Async-generator return/throw normally queue behind a pending read. Abort that read first. */
export function cancelOnClose<T>(
  events: AsyncGenerator<T>,
  controller: AbortController,
): AsyncGenerator<T> {
  const close = events.return.bind(events),
    fail = events.throw.bind(events);
  events.return = (value) => {
    controller.abort();
    return close(value);
  };
  events.throw = (error) => {
    controller.abort();
    return fail(error);
  };
  return events;
}
