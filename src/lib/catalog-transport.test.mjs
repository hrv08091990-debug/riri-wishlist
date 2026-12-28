import assert from "node:assert/strict";
import test from "node:test";
import { CatalogTransportAccessError, firstValidCatalogResponse } from "./catalog-transport.ts";
import { retryCatalog } from "./catalog-retry.ts";

const ok = { status: 200, payload: { items: [] } };
const invalid = { status: 503, payload: null };
const validPayload = value => Array.isArray(value?.items);

test("a responsive primary never sends a duplicate request", async () => {
  let calls = 0;
  const result = await firstValidCatalogResponse(Promise.resolve(ok), async () => { calls++; return ok; },
    validPayload, () => assert.fail("must not revoke"), undefined, 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(result, ok);
  assert.equal(calls, 0);
});

test("a stalled primary starts a backup, an invalid primary starts it immediately", async () => {
  for (const primary of [new Promise(() => {}), Promise.resolve(invalid)]) {
    let calls = 0;
    const result = await firstValidCatalogResponse(primary, async () => { calls++; return ok; },
      validPayload, () => assert.fail("must not revoke"), undefined, 5);
    assert.equal(result, ok);
    assert.equal(calls, 1);
  }
});

test("cancelled reads do not start a backup or invalidate a later session", async () => {
  const controller = new AbortController();
  const denial = { status: 401, payload: null };
  const result = firstValidCatalogResponse(Promise.resolve(denial), () => assert.fail("unexpected backup"),
    validPayload, () => assert.fail("must not revoke"), controller.signal);
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
});

test("a fast 503 cannot beat a later valid catalog segment", async () => {
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const result = firstValidCatalogResponse(Promise.resolve(invalid), delayed, validPayload, () => assert.fail("must not revoke"));
  release(ok);
  assert.deepEqual(await result, ok);
});

test("two 503 responses are retryable but bounded", async () => {
  let attempts = 0;
  const result = await retryCatalog(async () => {
    attempts++;
    return firstValidCatalogResponse(Promise.resolve(invalid), Promise.resolve(attempts === 2 ? ok : invalid), validPayload, () => assert.fail("must not revoke"));
  }, new AbortController().signal, [1]);
  assert.deepEqual(result, ok);
  assert.equal(attempts, 2);
});

test("two access denials revoke once and enter the gate", async () => {
  let revoked = 0;
  await assert.rejects(firstValidCatalogResponse(
    Promise.resolve({ status: 401, payload: null }),
    Promise.resolve({ status: 403, payload: null }),
    validPayload,
    () => { revoked++; },
  ), CatalogTransportAccessError);
  assert.equal(revoked, 1);
});

test("one denial and one failed transport cannot revoke access", async () => {
  let revoked = 0;
  await assert.rejects(firstValidCatalogResponse(
    Promise.resolve({ status: 401, payload: null }),
    Promise.reject(new TypeError("network")),
    validPayload,
    () => { revoked++; },
  ), AggregateError);
  assert.equal(revoked, 0);
});
