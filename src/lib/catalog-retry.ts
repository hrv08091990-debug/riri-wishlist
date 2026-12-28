export class CatalogHttpError extends Error {}

export class CatalogAccessError extends CatalogHttpError {}

export function shouldRetryCatalog(error: unknown): boolean {
  if (error instanceof CatalogHttpError || error instanceof RangeError || error instanceof SyntaxError) return false;
  if (error instanceof Error && error.name === "AbortError") return false;
  return true;
}

function cancelled(): DOMException {
  return new DOMException("Catalog request cancelled.", "AbortError");
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, delayMs);
    const onAbort = () => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); reject(cancelled()); };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

/** Retry transient catalog failures without replaying access or validation errors. */
export async function retryCatalog<T>(
  request: (attempt: number) => Promise<T>,
  signal: AbortSignal,
  delaysMs: readonly number[],
  shouldRetry: (error: unknown) => boolean = shouldRetryCatalog,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw cancelled();
    try { return await request(attempt); }
    catch (error) {
      if (signal.aborted) throw cancelled();
      if (attempt >= delaysMs.length || !shouldRetry(error)) throw error;
      await waitForRetry(delaysMs[attempt], signal);
    }
  }
}
