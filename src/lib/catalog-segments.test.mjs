import assert from "node:assert/strict";
import test from "node:test";
import { CatalogAccessError, CatalogHttpError } from "./catalog-retry.ts";
import { CATALOG_PAGE_SIZE, CatalogIntegrityError, collectCatalogPages, inBatches, isCatalogSnapshot, isPlausibleCatalogPage, readAdaptivePage } from "./catalog-segments.ts";

const rows = Array.from({ length: 31 }, (_, index) => ({ id: `item-${index}` }));
const load = async (offset) => ({ items: rows.slice(offset, offset + CATALOG_PAGE_SIZE), total: rows.length, offset, ownerPrivacy: false });

test("assembles checked catalogue pages in offset order", async () => {
  const result = await collectCatalogPages(load);
  assert.deepEqual(result, { items: rows, ownerPrivacy: false });
});

test("empty catalogue is valid and needs one page", async () => {
  let calls = 0;
  const result = await collectCatalogPages(async offset => { calls++; return { items: [], total: 0, offset, ownerPrivacy: true }; });
  assert.equal(calls, 1);
  assert.deepEqual(result, { items: [], ownerPrivacy: true });
});

test("rejects missing and duplicate wishes instead of showing an incomplete list", async () => {
  await assert.rejects(collectCatalogPages(async offset => ({
    ...await load(offset),
    items: offset === 8 ? rows.slice(8, 15) : rows.slice(offset, offset + CATALOG_PAGE_SIZE),
  })), CatalogIntegrityError);
  await assert.rejects(collectCatalogPages(async offset => ({
    ...await load(offset),
    items: offset === 8 ? [rows[0], ...rows.slice(9, 16)] : rows.slice(offset, offset + CATALOG_PAGE_SIZE),
  })), CatalogIntegrityError);
});

test("rejects changed totals, privacy flags and offsets", async () => {
  for (const patch of [{ total: 32 }, { ownerPrivacy: true }, { offset: 9 }]) {
    await assert.rejects(collectCatalogPages(async offset => offset === 8 ? { ...await load(offset), ...patch } : load(offset)), CatalogIntegrityError);
  }
});

test("rejects impossible catalogue sizes", async () => {
  await assert.rejects(collectCatalogPages(async offset => ({ items: [], total: 301, offset, ownerPrivacy: false })), CatalogIntegrityError);
});

test("validates each transport payload before it can win the race", async () => {
  const valid = await load(8);
  assert.equal(isPlausibleCatalogPage(valid, 8), true);
  assert.equal(isPlausibleCatalogPage({ ...valid, offset: 0 }, 8), false);
  assert.equal(isPlausibleCatalogPage({ ...valid, items: valid.items.slice(1) }, 8), false);
  assert.equal(isPlausibleCatalogPage({ ...valid, items: valid.items.map(() => ({ id: "same" })) }, 8), false);
  assert.equal(isPlausibleCatalogPage({ ...valid, total: 301 }, 8), false);
  assert.equal(isPlausibleCatalogPage({ ...valid, ownerPrivacy: undefined }, 8), false);
});

const collection = Array.from({ length: 39 }, (_, i) => ({ id: `wish-${i}` }));
const page = (offset, limit) => ({
  items: collection.slice(offset, offset + limit), total: collection.length, offset, ownerPrivacy: false,
});
const bothTimedOut = () => new AggregateError([new Error("XHR timeout"), new Error("Fetch timeout")]);

test("a snapshot must contain exactly the full bounded set of unique cards with privacy metadata", () => {
  const full = page(0, 39);
  assert.equal(isCatalogSnapshot(full), true);
  assert.equal(isCatalogSnapshot({ ...full, ownerPrivacy: true, items: [], total: 0 }), true);
  const many = Array.from({ length: 301 }, (_, i) => ({ id: `item-${i}` }));
  assert.equal(isCatalogSnapshot({ ...full, items: many.slice(0, 300), total: 300 }), true);
  for (const invalid of [
    null, page(0, 8), { ...full, offset: 1 }, { ...full, ownerPrivacy: "false" },
    { ...full, total: "39" }, { ...full, items: many, total: 301 },
    ...[collection[1], { id: "" }, { id: 1 }, null].map(item => ({ ...full, items: [item, ...collection.slice(1)] })),
  ]) assert.equal(isCatalogSnapshot(invalid), false);
});

function pauseSecondPage() {
  let release, fail;
  const second = new Promise((resolve, reject) => { release = () => resolve(page(8, 8)); fail = reject; });
  const progress = [];
  const done = collectCatalogPages(async offset => offset === 8 ? second : page(offset, 8), 8, value => progress.push(value));
  return { done, progress, release, fail };
}
const withoutSecond = [...collection.slice(0, 8), ...collection.slice(16)];

test("progress shows 31 ordered unique wishes before the second page and the result restores all 39", async () => {
  const { done, progress, release } = pauseSecondPage();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(progress[0], { items: collection.slice(0, 8), ownerPrivacy: false, total: 39 });
  assert.deepEqual(progress.at(-1), { items: withoutSecond, ownerPrivacy: false, total: 39 });
  release();
  assert.deepEqual(await done, { items: collection, ownerPrivacy: false });
});

test("a failed second page does not erase previously verified progress", async () => {
  const { done, progress, fail } = pauseSecondPage();
  await new Promise(resolve => setImmediate(resolve));
  const before = structuredClone(progress.at(-1));
  assert.deepEqual(before, { items: withoutSecond, ownerPrivacy: false, total: 39 });
  const error = new Error("timeout");
  fail(error);
  await assert.rejects(done, failure => failure === error);
  assert.deepEqual(progress.at(-1), before);
});

test("progress never exposes pages with changed totals, mixed privacy or duplicate wishes", async () => {
  for (const patch of [
    { total: 40 }, { ownerPrivacy: true },
    { items: [collection[0], ...collection.slice(9, 16)] },
    { items: [collection[9], ...collection.slice(9, 16)] },
  ]) {
    const progress = [];
    await assert.rejects(collectCatalogPages(async offset => offset === 8 ? { ...page(8, 8), ...patch } : page(offset, 8),
      8, value => progress.push(value)), CatalogIntegrityError);
    assert.ok(progress.length > 0);
    for (const { items, ownerPrivacy, total } of progress) {
      assert.equal(ownerPrivacy, false);
      assert.equal(total, 39);
      assert.deepEqual(items, withoutSecond.filter(item => items.some(row => row.id === item.id)));
    }
  }
});

test("the first page recovers from two stalled transports with smaller non-overlapping reads", async () => {
  const calls = [];
  const result = await readAdaptivePage(0, async (offset, limit) => {
    calls.push([offset, limit]);
    if (limit === 8) throw bothTimedOut();
    return page(offset, limit);
  }, new AbortController().signal);
  assert.deepEqual(calls, [[0, 8], [0, 2], [2, 2], [4, 2], [6, 2]]);
  assert.deepEqual(result, page(0, 8));
});

test("a split final page stops at the last wish and rejects a missing final item", async () => {
  const calls = [];
  const read = async (offset, limit) => {
    calls.push([offset, limit]);
    if (limit === 8) throw bothTimedOut();
    return page(offset, limit);
  };
  const signal = new AbortController().signal;
  assert.deepEqual(await readAdaptivePage(32, read, signal), page(32, 7));
  assert.deepEqual(calls, [[32, 8], [32, 2], [34, 2], [36, 2], [38, 2]]);
  await assert.rejects(readAdaptivePage(32, async (offset, limit) => {
    const result = await read(offset, limit);
    return offset === 38 ? { ...result, items: [] } : result;
  }, signal), CatalogIntegrityError);
});

test("a split page cannot mix totals, privacy modes, offsets or duplicate IDs across chunks", async () => {
  for (const patch of [
    { total: 40 }, { ownerPrivacy: true }, { offset: 11 },
    { items: [collection[8], collection[11]] }, { items: [collection[10]] },
  ]) {
    await assert.rejects(readAdaptivePage(8, async (offset, limit) => {
      if (limit === 8) throw bothTimedOut();
      const current = page(offset, limit);
      return offset === 10 ? { ...current, ...patch } : current;
    }, new AbortController().signal), CatalogIntegrityError);
  }
});

test("access denial and non-retryable HTTP errors never trigger smaller requests", async () => {
  for (const failure of [new CatalogAccessError("denied"), new CatalogHttpError("bad request")]) {
    let calls = 0;
    await assert.rejects(readAdaptivePage(0, async () => {
      calls++;
      throw failure;
    }, new AbortController().signal), error => error === failure);
    assert.equal(calls, 1);
  }
  const calls = [];
  await assert.rejects(readAdaptivePage(0, async (offset, limit) => {
    calls.push([offset, limit]);
    if (limit === 8) throw bothTimedOut();
    if (offset > 0) throw new CatalogAccessError("revoked");
    return page(offset, limit);
  }, new AbortController().signal), CatalogAccessError);
  assert.deepEqual(calls, [[0, 8], [0, 2], [2, 2]]);
});

test("a cancelled page cannot start or accept a late response from a split read", async () => {
  const controller = new AbortController(), calls = [];
  const read = async (offset, limit) => {
    calls.push([offset, limit]);
    if (limit === 8) throw bothTimedOut();
    controller.abort();
    return page(offset, limit);
  };
  await assert.rejects(readAdaptivePage(0, read, controller.signal), { name: "AbortError" });
  await assert.rejects(readAdaptivePage(8, read, controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, [[0, 8], [0, 2]]);
});

test("39 wishes stay in order with at most three active reads despite a slow second page", async () => {
  const signal = new AbortController().signal;
  let release, active = 0, peak = 0;
  const slow = new Promise(resolve => { release = resolve; });
  const finished = [];
  const result = await collectCatalogPages(offset => readAdaptivePage(offset, async (start, limit) => {
    peak = Math.max(peak, ++active);
    try {
      if (start === 0 && limit === 8) throw bothTimedOut();
      // Keep every simulated request in flight until this scheduling turn ends.
      if (start === 8) await slow;
      else await Promise.resolve();
      if (start === 32) release();
      finished.push(start);
      return page(start, limit);
    } finally { active--; }
  }, signal));
  assert.ok(finished.indexOf(32) < finished.indexOf(8));
  assert.equal(peak, 3);
  assert.deepEqual(result, { items: collection, ownerPrivacy: false });
});

test("batch workers stop scheduling new requests after one fails", async () => {
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const started = [];
  const result = inBatches(6, 2, async index => {
    started.push(index);
    if (index === 1) throw new CatalogAccessError("revoked");
    await slow;
    return index;
  });
  await assert.rejects(result, CatalogAccessError);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, [0, 1]);
});
