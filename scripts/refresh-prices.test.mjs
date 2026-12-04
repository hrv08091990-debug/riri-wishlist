import assert from "node:assert/strict";
import test from "node:test";
import { refreshPrices } from "./refresh-prices.mjs";

const config = { apiBase: "https://project.example.test/functions/v1/wishlist-api", token: "fixture-maintenance-capability" };

test("monthly runner follows every aggregate page and uses only the maintenance capability", async () => {
  const offsets = [], results = [
    { checked: 1, updated: 1, failed: 0, nextOffset: 1 },
    { checked: 1, updated: 0, failed: 1, nextOffset: 2 },
    { checked: 1, updated: 1, failed: 0, nextOffset: null },
  ];
  const totals = await refreshPrices({ ...config, fetchImpl: async (url, init) => {
    assert.equal(url.pathname, "/functions/v1/wishlist-api/api/maintenance/refresh-prices");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers["X-Wishlist-Maintenance"], config.token);
    assert.equal("Authorization" in init.headers, false);
    const input = JSON.parse(init.body);
    assert.equal(input.limit, 1);
    offsets.push(input.offset);
    return Response.json(results[offsets.length - 1]);
  } });
  assert.deepEqual(offsets, [0, 1, 2]);
  assert.deepEqual(totals, { pages: 3, checked: 3, updated: 2, failed: 1 });
});

test("monthly runner stops on bad pagination instead of looping or skipping products", async () => {
  for (const nextOffset of [0, 2, -1, "1", undefined, 10001]) {
    let requests = 0;
    await assert.rejects(refreshPrices({ ...config, fetchImpl: async () => {
      requests++;
      return Response.json({ checked: 1, updated: 1, failed: 0, nextOffset });
    } }), /invalid pagination/u);
    assert.equal(requests, 1);
  }
});

test("monthly runner does not retry unknown outcomes or reveal upstream bodies", async () => {
  let requests = 0;
  await assert.rejects(refreshPrices({ ...config, fetchImpl: async () => {
    requests++;
    throw new Error("private-source-url-and-secret");
  } }), error => /outcome is uncertain/u.test(error.message) && !error.message.includes("private-source"));
  assert.equal(requests, 1);
  await assert.rejects(refreshPrices({ ...config, fetchImpl: async () => new Response("private-source-url-and-secret", { status: 503 }) }), error => error.message.includes("HTTP 503") && !error.message.includes("private-source"));
});

test("monthly runner validates configuration before networking and handles empty catalog", async () => {
  for (const apiBase of ["", "http://example.test/api", "https://user:secret@example.test/api", "https://example.test/api?secret=1"]) {
    await assert.rejects(refreshPrices({ ...config, apiBase, fetchImpl: () => { throw new Error("Must not fetch"); } }));
  }
  const result = await refreshPrices({ ...config, fetchImpl: async () => Response.json({ checked: 0, updated: 0, failed: 0, nextOffset: null }) });
  assert.deepEqual(result, { pages: 1, checked: 0, updated: 0, failed: 0 });
});
