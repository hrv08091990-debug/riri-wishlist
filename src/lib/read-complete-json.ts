const MAX_JSON_BYTES = 1_000_000;

/** Read one JSON object or array without waiting for a stalled HTTP stream to close. */
export async function readCompleteJson<T>(response: Response, maxBytes = MAX_JSON_BYTES): Promise<T> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("Invalid JSON size limit.");

  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new RangeError("JSON response is too large.");
    return JSON.parse(text) as T;
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let byteCount = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        byteCount += value.byteLength;
        if (byteCount > maxBytes) throw new RangeError("JSON response is too large.");
        text += decoder.decode(value, { stream: !done });
        // The catalog is one object. A complete parse is enough even if a
        // browser or proxy never sends the final end-of-stream signal.
        const trimmed = text.trim();
        if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
          try { return JSON.parse(trimmed) as T; }
          catch (error) { if (!(error instanceof SyntaxError)) throw error; }
        }
      }
      if (done) {
        text += decoder.decode();
        return JSON.parse(text) as T;
      }
    }
  } finally {
    // Do not await cancellation: a broken stream's cancel promise may also hang.
    try { void reader.cancel().catch(() => {}); }
    catch { /* The response is already closed or invalid. */ }
  }
}
