import assert from "node:assert/strict";
import test from "node:test";
import { CATALOG_PAGE_SIZE, CatalogIntegrityError, collectCatalogPages, isPlausibleCatalogPage } from "./catalog-segments.ts";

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
