import assert from "node:assert/strict";
import test from "node:test";
import { getJsonViaXhr, MAX_CATALOG_JSON_BYTES } from "./xhr-json.ts";

class FakeXhr {
  status = 0;
  readyState = 0;
  responseText = "";
  responseType = "";
  withCredentials = true;
  timeout = 0;
  requestHeaders = new Map();
  aborted = false;
  onreadystatechange = null;
  onprogress = null;
  onload = null;
  onerror = null;
  ontimeout = null;
  onabort = null;

  open(method, url, async) { this.method = method; this.url = url; this.async = async; this.readyState = 1; }
  setRequestHeader(name, value) { this.requestHeaders.set(name, value); }
  send(body) { this.sent = true; this.body = body; }
  abort() { this.aborted = true; this.onabort?.(); }
  push(text, status = 200) {
    this.status = status;
    this.readyState = 3;
    this.responseText = text;
    this.onreadystatechange?.();
    this.onprogress?.();
  }
  finish(text = this.responseText, status = 200) {
    this.status = status;
    this.readyState = 4;
    this.responseText = text;
    this.onreadystatechange?.();
    this.onload?.();
  }
}

function request(xhr, signal = new AbortController().signal) {
  return getJsonViaXhr("https://example.test/api/items", new Headers({ apikey: "public", Authorization: "Bearer example" }), signal, 12_000, () => xhr);
}

test("parses a complete catalog before XHR closes and keeps auth headers out of the URL", async () => {
  const xhr = new FakeXhr();
  const pending = request(xhr);
  assert.equal(xhr.method, "GET");
  assert.equal(xhr.responseType, "text");
  assert.equal(xhr.withCredentials, false);
  assert.equal(xhr.requestHeaders.get("authorization"), "Bearer example");
  assert.equal(xhr.url, "https://example.test/api/items");
  xhr.push('{"items":[{"id":"wish-1"}]}');
  assert.deepEqual(await pending, { status: 200, payload: { items: [{ id: "wish-1" }] } });
  assert.equal(xhr.aborted, true);
});

test("posts a text/plain catalog request without authorization headers or query tokens", async () => {
  const xhr = new FakeXhr();
  const body = JSON.stringify({ accessToken: "signed-access", guestToken: "signed-guest" });
  const pending = getJsonViaXhr(
    "https://example.test/api/items",
    new Headers({ "Content-Type": "text/plain" }),
    new AbortController().signal,
    12_000,
    () => xhr,
    { method: "POST", body },
  );
  assert.equal(xhr.method, "POST");
  assert.equal(xhr.url, "https://example.test/api/items");
  assert.equal(xhr.body, body);
  assert.deepEqual([...xhr.requestHeaders], [["content-type", "text/plain"]]);
  assert.equal(xhr.withCredentials, false);
  xhr.finish('{"items":[]}');
  assert.deepEqual(await pending, { status: 200, payload: { items: [] } });
});

test("waits for complete JSON when progress arrives in parts", async () => {
  const xhr = new FakeXhr();
  const pending = request(xhr);
  xhr.push('{"items":[{"id":"wish-1"}');
  assert.equal(xhr.aborted, false);
  xhr.push('{"items":[{"id":"wish-1"}]}');
  assert.deepEqual(await pending, { status: 200, payload: { items: [{ id: "wish-1" }] } });
});

test("parses a completed response when readyState 4 arrives without load", async () => {
  const xhr = new FakeXhr();
  const pending = request(xhr);
  xhr.status = 200;
  xhr.readyState = 4;
  xhr.responseText = '{"items":[{"id":"wish-1"}]}';
  xhr.onreadystatechange();
  assert.deepEqual(await pending, { status: 200, payload: { items: [{ id: "wish-1" }] } });
  assert.equal(xhr.aborted, true);
});

test("rejects an incomplete final response without relying on load", async () => {
  const xhr = new FakeXhr();
  const pending = request(xhr);
  xhr.status = 200;
  xhr.readyState = 4;
  xhr.responseText = '{"items":';
  xhr.onreadystatechange();
  await assert.rejects(pending, SyntaxError);
  assert.equal(xhr.aborted, true);
});

test("returns access loss or server failure at headers without waiting for a body", async () => {
  for (const status of [401, 403, 503]) {
    const xhr = new FakeXhr();
    const pending = request(xhr);
    xhr.status = status;
    xhr.readyState = 2;
    xhr.onreadystatechange();
    assert.deepEqual(await pending, { status, payload: null });
    assert.equal(xhr.aborted, true);
  }
});

test("propagates cancellation and timeout", async () => {
  const controller = new AbortController();
  const cancelled = new FakeXhr();
  const pending = request(cancelled, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(cancelled.aborted, true);

  const timedOut = new FakeXhr();
  const timeoutPending = request(timedOut);
  timedOut.ontimeout();
  await assert.rejects(timeoutPending, /12 секунд/);
  assert.equal(timedOut.aborted, true);
});

test("independent watchdog stops XHR when the browser emits no timeout event", async () => {
  const xhr = new FakeXhr();
  const pending = getJsonViaXhr("https://example.test/api/items", new Headers(), new AbortController().signal, 10, () => xhr);
  await assert.rejects(pending, /лимит времени/);
  assert.equal(xhr.aborted, true);
});

test("the invitation-code watchdog reports a code timeout instead of a catalog timeout", async () => {
  const xhr = new FakeXhr();
  const pending = getJsonViaXhr(
    "https://example.test/api/access",
    new Headers({ "Content-Type": "text/plain" }),
    new AbortController().signal,
    10,
    () => xhr,
    { method: "POST", body: '{"code":"example"}', timeoutMessage: "Проверка кода не завершилась." },
  );
  await assert.rejects(pending, /Проверка кода не завершилась/);
  assert.equal(xhr.aborted, true);
});

test("rejects malformed or oversized JSON", async () => {
  const malformed = new FakeXhr();
  const malformedPending = request(malformed);
  malformed.finish('{"items":');
  await assert.rejects(malformedPending, SyntaxError);

  const oversized = new FakeXhr();
  const oversizedPending = request(oversized);
  oversized.push("x".repeat(MAX_CATALOG_JSON_BYTES + 1));
  await assert.rejects(oversizedPending, RangeError);
});
