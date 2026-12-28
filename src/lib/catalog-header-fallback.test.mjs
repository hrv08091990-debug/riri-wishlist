import assert from "node:assert/strict";
import test from "node:test";
import { catalogHeadersOrXhr } from "./catalog-header-fallback.ts";

function options(overrides = {}) {
  return {
    response: Promise.resolve(new Response('{"items":[]}', { status: 200 })),
    fallback: async () => ({ status: 200, payload: { items: [] } }),
    abortResponse: () => {},
    signal: new AbortController().signal,
    startedAt: Date.now(),
    totalTimeoutMs: 500,
    headerTimeoutMs: 8,
    fallbackTimeoutMs: 100,
    timeoutMessage: "Header timed out",
    ...overrides,
  };
}

test("uses the original response when headers arrive", async () => {
  let fallbackCalls = 0;
  const response = new Response('{"items":[]}', { status: 200 });
  const result = await catalogHeadersOrXhr(options({
    response: Promise.resolve(response),
    fallback: async () => { fallbackCalls++; throw new Error("Fallback must not run"); },
  }));
  assert.deepEqual(result, { kind: "fetch", response });
  assert.equal(fallbackCalls, 0);
});

test("switches to XHR when Fetch headers stall, with only the remaining time", async () => {
  let aborted = false;
  let fallbackTimeout = 0;
  const result = await catalogHeadersOrXhr(options({
    response: new Promise(() => {}),
    abortResponse: () => { aborted = true; },
    fallback: async timeoutMs => { fallbackTimeout = timeoutMs; return { status: 200, payload: { items: [{ id: "wish-1" }] } }; },
    totalTimeoutMs: 500,
    headerTimeoutMs: 8,
    fallbackTimeoutMs: 800,
  }));
  assert.equal(aborted, true);
  assert.equal(result.kind, "xhr");
  assert.deepEqual(result.payload, { items: [{ id: "wish-1" }] });
  assert.ok(fallbackTimeout > 0 && fallbackTimeout < 500);
});

test("switches to XHR after an early Fetch network TypeError", async () => {
  let fallbackCalls = 0;
  let fallbackTimeout = 0;
  const result = await catalogHeadersOrXhr(options({
    response: Promise.reject(new TypeError("Network failure")),
    fallback: async timeoutMs => {
      fallbackCalls++;
      fallbackTimeout = timeoutMs;
      return { status: 200, payload: { items: [{ id: "wish-1" }] } };
    },
  }));
  assert.deepEqual(result, { kind: "xhr", status: 200, payload: { items: [{ id: "wish-1" }] } });
  assert.equal(fallbackCalls, 1);
  assert.ok(fallbackTimeout > 0 && fallbackTimeout <= 100);
});

test("does not use XHR for HTTP errors, aborts, or configuration errors", async () => {
  for (const status of [401, 403, 503]) {
    const response = new Response(null, { status });
    const result = await catalogHeadersOrXhr(options({
      response: Promise.resolve(response),
      fallback: async () => { throw new Error("Fallback must not run"); },
    }));
    assert.equal(result.kind, "fetch");
    assert.equal(result.response.status, status);
  }
  for (const error of [new DOMException("Cancelled", "AbortError"), new Error("Invalid API configuration")]) {
    await assert.rejects(catalogHeadersOrXhr(options({
      response: Promise.reject(error),
      fallback: async () => { throw new Error("Fallback must not run"); },
    })), error);
  }
});

test("cancellation prevents XHR after an early Fetch TypeError", async () => {
  const controller = new AbortController();
  let fallbackCalls = 0;
  const response = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new TypeError("Fetch stopped")), { once: true });
  });
  const pending = catalogHeadersOrXhr(options({
    response,
    signal: controller.signal,
    fallback: async () => { fallbackCalls++; return { status: 200, payload: { items: [] } }; },
  }));
  controller.abort();
  await assert.rejects(pending, /Fetch stopped/);
  assert.equal(fallbackCalls, 0);
});

test("does not start XHR after the request was cancelled", async () => {
  const controller = new AbortController();
  let fallbackCalls = 0;
  const response = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
  });
  const pending = catalogHeadersOrXhr(options({
    response,
    signal: controller.signal,
    fallback: async () => { fallbackCalls++; return { status: 200, payload: { items: [] } }; },
  }));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(fallbackCalls, 0);
});

test("a late Fetch result cannot replace the XHR result", async () => {
  let resolveFetch;
  const response = new Promise(resolve => { resolveFetch = resolve; });
  const result = await catalogHeadersOrXhr(options({
    response,
    fallback: async () => ({ status: 200, payload: { items: ["xhr"] } }),
  }));
  resolveFetch(new Response('{"items":["fetch"]}'));
  assert.deepEqual(result, { kind: "xhr", status: 200, payload: { items: ["xhr"] } });
});
