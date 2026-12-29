import assert from "node:assert/strict";
import test from "node:test";
import { hydrateCatalogImages, mergeCatalogImages, loadMissingImages, validImageBatch } from "./catalog-images.ts";
import { CatalogAccessError } from "./catalog-retry.ts";
import { CatalogTransportHttpError } from "./catalog-transport.ts";
import { rememberSignedImageUrls } from "./image-identity.ts";

const now = 1_800_000_000_000;
const host = "https://example.supabase.co";
const root = host + "/storage/v1/object/sign/wishlist-images/";
const ref = "catalog/cards/card_1-test.png";
const signed = (path = ref, seconds = 3600) =>
  root + path + "?token=x." + Buffer.from(JSON.stringify({ exp: now / 1000 + seconds })).toString("base64url") + ".sample";
const item = Object.freeze({ id: "one", imageRef: ref, imageUrl: null, availability: { state: "reserved" } });
const image = { id: "one", imageRef: ref, imageUrl: signed() };
const cacheOf = (...rows) => ({ getItem: () => JSON.stringify(rows) });

test("photo responses cannot contain duplicate or unrelated IDs", () => {
  assert.equal(validImageBatch([image], ["one"]), true);
  assert.equal(validImageBatch([image, image], ["one", "two"]), false);
  assert.equal(validImageBatch([image], ["two"]), false);
  assert.equal(validImageBatch([{ ...image, imageUrl: null }], ["one"]), false);
});

test("only missing signed photos retry; a stalled batch can recover in pairs", async () => {
  const missing = ["a","b","c","d","e","f"].map(id => ({ ...item, id }));
  const batches = [], published = [];
  await loadMissingImages([image, ...missing, { id: "external" }], false, new AbortController().signal,
    async ids => {
      batches.push(ids);
      if (ids.length > 2) throw new AggregateError([Error("timeout"), Error("timeout")]);
      return { ownerPrivacy: false, images: ids.map(id => ({ ...image, id })) };
    }, batch => published.push(...batch));
  assert.deepEqual(batches.map(ids => ids.length), [6, 2, 2, 2]);
  assert.deepEqual(published.map(row => row.id).sort(), missing.map(row => row.id));
});

test("unavailable Storage does not fail the index or repeat all failed requests", async () => {
  let calls = 0;
  await loadMissingImages([item], false, new AbortController().signal, async () => {
    calls++;
    throw new AggregateError([new CatalogTransportHttpError(503), new CatalogTransportHttpError(503)]);
  }, assert.fail);
  assert.equal(calls, 1);
});

test("a stale, wrong-role or revoked photo request never publishes", async () => {
  const controller = new AbortController();
  const load = read => loadMissingImages([item], true, controller.signal, read, assert.fail);
  await load(async () => ({ ownerPrivacy: false, images: [image] }));
  await load(async () => ({ ownerPrivacy: true, images: [{ ...image, imageRef: "old.png" }] }));
  await assert.rejects(load(async () => { throw new CatalogAccessError(); }), CatalogAccessError);
  await assert.rejects(load(async () => {
    controller.abort();
    return { ownerPrivacy: true, images: [image] };
  }), { name: "AbortError" });
});

test("hydrate reads the existing image-only cache without persisting or accepting item data", () => {
  const store = new Map();
  const cache = { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) };
  rememberSignedImageUrls([{ ...image, title: "before", availability: { state: "available" } }], cache, now);
  const before = new Map(store);
  const hydrated = hydrateCatalogImages([item], host + "/", cache, now);
  assert.deepEqual(hydrated, [{ ...item, imageUrl: signed() }]);
  assert.deepEqual(store, before);
  assert.equal(item.imageUrl, null);
  assert.deepEqual(hydrateCatalogImages([], host, cache, now), []);
});

test("hydrate ignores expired, nearly expired, unreadable and replaced images", () => {
  for (const imageUrl of [signed(ref, -5), signed(ref, 300), signed("other.png"), root + ref + "?token=bad"]) {
    assert.equal(hydrateCatalogImages([item], host, cacheOf({ ...image, imageUrl }), now)[0], item);
  }
  assert.equal(hydrateCatalogImages([item], host, cacheOf({ ...image, id: "another" }), now)[0], item);
  assert.equal(hydrateCatalogImages([item], host, cacheOf({ ...image, imageUrl: signed(ref, 301) }), now)[0].imageUrl, signed(ref, 301));
});

test("blocked, invalid and oversized caches do not interrupt a new index", () => {
  for (const cache of [null, { getItem() { throw Error("blocked"); } }, { getItem: () => "{" },
    cacheOf(...Array(501).fill(image)), cacheOf({ ...image, unused: "x".repeat(500_000) })]) {
    assert.equal(hydrateCatalogImages([item], host, cache, now)[0], item);
  }
});

test("only the configured HTTPS host, bucket and exact signed object path can supply a photo", () => {
  for (const imageUrl of [
    signed().replace(host, "https://example.supabase.co.invalid"),
    signed().replace(host, "https://example.supabase.co:444"),
    signed().replace(host, "https://other.invalid@example.supabase.co"),
    signed().replace("https:", "http:"), signed().replace(host, ""),
    signed().replace("wishlist-images/", "other/"),
    signed().replace("object/sign", "object/public"),
    signed(ref + ".old"), signed("other/../" + ref), signed(ref.replace("/", "%2F")),
    signed(ref.replace("/", "\\")), signed() + "#fragment", signed() + "&token=another",
    root + ref, root + ref + "?token=", "invalid",
  ]) {
    const wrong = { ...image, imageUrl };
    assert.equal(hydrateCatalogImages([item], host, cacheOf(wrong), now)[0], item);
    assert.equal(mergeCatalogImages([item], [wrong], host)[0], item);
  }
  for (const base of ["invalid", "http://example.supabase.co", "https://other.invalid"]) {
    assert.equal(hydrateCatalogImages([item], base, cacheOf(image), now)[0], item);
    assert.equal(mergeCatalogImages([item], [image], base)[0], item);
  }
});

test("nested and flat object refs work but invalid refs are never treated as storage paths", () => {
  for (const path of ["file.webp", "mobile/20/thing.a-2_b.png", "/path", "abc//x", "abc/../x", "a/./b", "abc/", "a%2fb"]) {
    const row = { ...item, imageRef: path };
    const link = { ...image, imageRef: path, imageUrl: signed(path) };
    const expected = path === "file.webp" || path === "mobile/20/thing.a-2_b.png" ? link.imageUrl : null;
    assert.equal(mergeCatalogImages([row], [link], host)[0].imageUrl, expected);
    assert.equal(hydrateCatalogImages([row], host, cacheOf(link), now)[0].imageUrl, expected);
  }
});

test("merging a late batch updates only matching links and preserves current state and order", () => {
  const external = { id: "two", imageRef: null, imageUrl: "https://example.org/picture" };
  const changed = { id: "three", imageRef: "replacement.png", imageUrl: signed("replacement.png") };
  const active = { ...item, imageUrl: signed(ref, 301) };
  const result = mergeCatalogImages([external, active, changed], [
    { ...image, id: "three" }, { ...image, id: "two" }, { ...image, id: "deleted" },
    { ...image, availability: { state: "available" } },
  ], host);
  assert.deepEqual(result, [external, { ...item, imageUrl: image.imageUrl }, changed]);
  assert.equal(result[0], external);
  assert.equal(result[2], changed);
  assert.equal(mergeCatalogImages([active], [{ ...image, imageUrl: null }], host)[0], active);
  assert.equal(mergeCatalogImages([item], [{ ...image, id: "other" }], host)[0], item);
  assert.equal(hydrateCatalogImages([external], host, cacheOf({ ...image, id: "two" }), now)[0], external);
});
