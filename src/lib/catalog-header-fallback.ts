import type { XhrJsonResult } from "./xhr-json";

export function withDeadline<T>(task: Promise<T>, timeoutMs: number, message: string, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error(message)); onTimeout(); }, timeoutMs);
  });
  return Promise.race([task, deadline]).finally(() => clearTimeout(timer));
}

type HeaderOptions<T> = {
  response: Promise<Response>;
  fallback: (timeoutMs: number) => Promise<XhrJsonResult<T>>;
  abortResponse: () => void;
  signal: AbortSignal;
  startedAt: number;
  totalTimeoutMs: number;
  headerTimeoutMs: number;
  fallbackTimeoutMs: number;
  timeoutMessage: string;
};

export type CatalogHeaders<T> =
  | { kind: "fetch"; response: Response }
  | ({ kind: "xhr" } & XhrJsonResult<T>);

/** Use XHR if Fetch headers stall or Fetch fails before exposing headers. */
export async function catalogHeadersOrXhr<T>(options: HeaderOptions<T>): Promise<CatalogHeaders<T>> {
  let headerTimedOut = false;
  try {
    const remaining = Math.max(1, options.totalTimeoutMs - (Date.now() - options.startedAt));
    const response = await withDeadline(
      options.response,
      Math.min(options.headerTimeoutMs, remaining),
      options.timeoutMessage,
      () => { headerTimedOut = true; options.abortResponse(); },
    );
    return { kind: "fetch", response };
  } catch (error) {
    // A rejected Fetch can be browser-specific even when XHR can read the same
    // endpoint. Only TypeError represents this early network failure here;
    // never replay an explicit abort, configuration failure, or HTTP response.
    if ((!headerTimedOut && !(error instanceof TypeError)) || options.signal.aborted) throw error;
    const remaining = options.totalTimeoutMs - (Date.now() - options.startedAt);
    if (remaining <= 0) throw error;
    const result = await options.fallback(Math.min(options.fallbackTimeoutMs, remaining));
    return { kind: "xhr", ...result };
  }
}
