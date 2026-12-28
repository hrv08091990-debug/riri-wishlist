export const MAX_CATALOG_JSON_BYTES = 1_000_000;

export type XhrJsonResult<T> = { status: number; payload: T | null };
export type XhrTransport = { method: "GET" | "POST"; body?: string; timeoutMessage?: string };

/** Read a single JSON response without depending on the XHR load event. */
export function getJsonViaXhr<T>(
  url: string,
  headers: Headers,
  signal: AbortSignal,
  timeoutMs: number,
  xhrFactory: () => XMLHttpRequest = () => new XMLHttpRequest(),
  transport: XhrTransport = { method: "GET" },
): Promise<XhrJsonResult<T>> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new RangeError("Invalid XHR timeout.");

  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException("Request cancelled.", "AbortError")); return; }

    const xhr = xhrFactory();
    const encoder = new TextEncoder();
    let settled = false;
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (watchdog !== null) clearTimeout(watchdog);
      signal.removeEventListener("abort", onSignalAbort);
      xhr.onreadystatechange = null;
      xhr.onprogress = null;
      xhr.onload = null;
      xhr.onerror = null;
      xhr.ontimeout = null;
      xhr.onabort = null;
    };
    const finish = (result: XhrJsonResult<T>) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
      // Some proxies deliver a complete object but never close the response.
      try { xhr.abort(); } catch { /* The response has already ended. */ }
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
      try { xhr.abort(); } catch { /* The request has already ended. */ }
    };
    const onSignalAbort = () => fail(new DOMException("Request cancelled.", "AbortError"));
    const inspect = (complete: boolean) => {
      if (settled) return;
      if (xhr.status === 0) {
        if (complete) fail(new Error("Не удалось получить ответ от сервера."));
        return;
      }
      let text: string;
      try { text = xhr.responseText; }
      catch (error) { if (complete) fail(error instanceof Error ? error : new Error("Не удалось прочитать ответ.")); return; }
      if (encoder.encode(text).byteLength > MAX_CATALOG_JSON_BYTES) {
        fail(new RangeError("Ответ сервера слишком большой."));
        return;
      }
      const trimmed = text.trim();
      if (!complete && !((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]")))) return;
      try { finish({ status: xhr.status, payload: JSON.parse(text) as T }); }
      catch (error) { if (complete) fail(error instanceof Error ? error : new Error("Некорректный ответ сервера.")); }
    };

    xhr.onreadystatechange = () => {
      // Access loss should never wait for an incomplete error body.
      if (xhr.readyState >= 2 && (xhr.status === 401 || xhr.status === 403 || xhr.status >= 500)) {
        finish({ status: xhr.status, payload: null });
      } else if (xhr.readyState === 3) inspect(false);
      // Some browsers finish the response without dispatching a separate load
      // event (or another progress event containing the final bytes).
      else if (xhr.readyState === 4) inspect(true);
    };
    xhr.onprogress = () => inspect(false);
    xhr.onload = () => inspect(true);
    xhr.onerror = () => fail(new Error("Не удалось получить ответ от сервера."));
    xhr.ontimeout = () => fail(new Error(transport.timeoutMessage ?? `Запасная загрузка не завершилась за ${Math.ceil(timeoutMs / 1000)} секунд.`));
    xhr.onabort = () => fail(new DOMException("Request cancelled.", "AbortError"));

    try {
      xhr.open(transport.method, url, true);
      xhr.responseType = "text";
      xhr.withCredentials = false;
      xhr.timeout = timeoutMs;
      headers.forEach((value, name) => xhr.setRequestHeader(name, value));
      signal.addEventListener("abort", onSignalAbort, { once: true });
      if (signal.aborted) { onSignalAbort(); return; }
      watchdog = setTimeout(() => fail(new Error(transport.timeoutMessage ?? "Резервная загрузка списка превысила лимит времени.")), timeoutMs);
      if (transport.method === "GET") xhr.send();
      else xhr.send(transport.body);
    } catch (error) { fail(error instanceof Error ? error : new Error("Не удалось начать загрузку.")); }
  });
}
