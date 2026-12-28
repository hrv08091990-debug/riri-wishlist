import assert from "node:assert/strict";
import test from "node:test";
import { CatalogAccessError, CatalogHttpError, retryCatalog } from "./catalog-retry.ts";

test("a transient failure retries and returns the successful catalog", async () => {
  const attempts = [];
  const result = await retryCatalog(async attempt => {
    attempts.push(attempt);
    if (attempt === 0) throw new TypeError("Network failure");
    return { items: ["wish-1"] };
  }, new AbortController().signal, [1, 1]);
  assert.deepEqual(result, { items: ["wish-1"] });
  assert.deepEqual(attempts, [0, 1]);
});

test("persistent temporary failures stop after the configured attempts", async () => {
  const attempts = [];
  await assert.rejects(retryCatalog(async attempt => {
    attempts.push(attempt);
    throw new Error("Temporary service failure");
  }, new AbortController().signal, [1, 1]), /Temporary service failure/);
  assert.deepEqual(attempts, [0, 1, 2]);
});

test("access and other HTTP client errors are never retried", async () => {
  for (const error of [new CatalogAccessError("401"), new CatalogAccessError("403"), new CatalogHttpError("400")]) {
    let attempts = 0;
    await assert.rejects(retryCatalog(async () => { attempts++; throw error; }, new AbortController().signal, [1, 1]), error);
    assert.equal(attempts, 1);
  }
});

test("malformed and oversized catalog responses are not retried", async () => {
  for (const error of [new SyntaxError("Invalid JSON"), new RangeError("Too large")]) {
    let attempts = 0;
    await assert.rejects(retryCatalog(async () => { attempts++; throw error; }, new AbortController().signal, [1]), error);
    assert.equal(attempts, 1);
  }
});

test("cancelling during retry delay stops the next request", async () => {
  const controller = new AbortController();
  let attempts = 0;
  const pending = retryCatalog(async () => { attempts++; throw new TypeError("Network failure"); }, controller.signal, [100]);
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(attempts, 1);
});

test("an already cancelled request never starts", async () => {
  const controller = new AbortController();
  controller.abort();
  let attempts = 0;
  await assert.rejects(retryCatalog(async () => { attempts++; }, controller.signal, [1]), { name: "AbortError" });
  assert.equal(attempts, 0);
});
