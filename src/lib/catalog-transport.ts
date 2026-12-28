import type { XhrJsonResult } from "./xhr-json";

export class CatalogTransportAccessError extends Error {}
export class CatalogTransportClientError extends Error {}

export class CatalogTransportHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Catalog transport returned HTTP ${status}.`);
    this.status = status;
  }
}

/** Only a valid 2xx payload may win; one failed transport cannot revoke access. */
export async function firstValidCatalogResponse<T>(
  first: Promise<XhrJsonResult<T>>,
  second: Promise<XhrJsonResult<T>> | (() => Promise<XhrJsonResult<T>>),
  validPayload: (payload: T | null) => boolean,
  onConfirmedAccessDenied: () => void,
  signal?: AbortSignal,
  backupDelayMs = 700,
): Promise<XhrJsonResult<T>> {
  const check = (result: XhrJsonResult<T>) => {
    if (result.status < 200 || result.status >= 300) throw new CatalogTransportHttpError(result.status);
    if (!validPayload(result.payload)) throw new SyntaxError("Incomplete private catalog segment.");
    return result;
  };
  const primary = first.then(check);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Healthy connections need only one request. A failed or slow read starts
  // the other transport while the first can still finish.
  const backup = typeof second !== "function" ? second : new Promise<XhrJsonResult<T>>((resolve, reject) => {
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      if (signal?.aborted) { reject(new DOMException("Request cancelled.", "AbortError")); return; }
      try { resolve(second()); } catch (error) { reject(error); }
    };
    timer = setTimeout(start, backupDelayMs);
    void primary.catch(start);
  });
  try {
    return await Promise.any([primary, backup.then(check)]);
  } catch (error) {
    if (signal?.aborted) throw new DOMException("Request cancelled.", "AbortError");
    if (!(error instanceof AggregateError)) throw error;
    const failures = error.errors as unknown[];
    const statuses = failures.filter((failure): failure is CatalogTransportHttpError => failure instanceof CatalogTransportHttpError).map(failure => failure.status);
    if (statuses.length === 2 && statuses.every(status => status === 401 || status === 403)) {
      onConfirmedAccessDenied();
      throw new CatalogTransportAccessError("Access required.");
    }
    if (statuses.length === 2 && statuses.every(status => status >= 400 && status < 500 && status !== 429)) {
      throw new CatalogTransportClientError(`Catalog segment returned HTTP ${statuses[0]}.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
