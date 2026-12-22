import assert from "node:assert/strict";
import test from "node:test";
import { readCompleteJson } from "./read-complete-json.ts";

const encoder = new TextEncoder();

test("returns complete JSON before a stalled stream closes and cancels it", async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode('{"items":[{"id":"wish-1"}]}')); },
    cancel() { cancelled = true; return new Promise(() => {}); },
  });
  let timeoutId;
  const timeout = new Promise((_, reject) => { timeoutId = setTimeout(() => reject(new Error("stream did not resolve")), 200); });
  const value = await Promise.race([readCompleteJson(new Response(stream)), timeout]).finally(() => clearTimeout(timeoutId));
  assert.deepEqual(value, { items: [{ id: "wish-1" }] });
  assert.equal(cancelled, true);
});

test("decodes Unicode split across byte chunks", async () => {
  const bytes = encoder.encode('{"title":"ёжик ✨"}');
  const stream = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  assert.deepEqual(await readCompleteJson(new Response(stream)), { title: "ёжик ✨" });
});

test("rejects a truncated response and an oversized response", async () => {
  const truncated = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode('{"items":[')); controller.close(); } });
  await assert.rejects(readCompleteJson(new Response(truncated)), SyntaxError);
  const large = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode('{"value":"too long"}')); controller.close(); } });
  await assert.rejects(readCompleteJson(new Response(large), 10), RangeError);
});

test("propagates a stream failure", async () => {
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode('{"items":')); controller.error(new Error("broken response")); },
  });
  await assert.rejects(readCompleteJson(new Response(stream)), /broken response/);
});
