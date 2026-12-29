import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest, type RuntimeEnv } from "./index.ts";
import { signToken } from "./_shared/security.ts";

const env: RuntimeEnv = {
  ALLOWED_ORIGINS: "https://example.github.io", OWNER_EMAIL: "owner@example.test",
  GUEST_ACCESS_CODE: "fixture-access-code", WISHLIST_SESSION_SECRET: "fixture-only-hmac-key-not-for-deployment",
  PII_ENCRYPTION_KEY: "fixture-only-pii-key-not-for-deployment", WISHLIST_MAINTENANCE_TOKEN: "fixture-only-refresh-key",
  PUBLIC_SITE_URL: "https://example.github.io/wishlist/",
};
const guestId = "00000000-0000-4000-8000-000000000001";
const sample = { id: "fixture-item", title: "Fixture wish", brand: null, description: null, category: "Fixture", source_url: "https://example.test/product", image_url: null, image_storage_path: "catalog/opaque.webp", price_exact: 1499, currency: "RUB", size: null, color: null, variant: null, desired_quantity: 1, priority: 0, allow_alternatives: false, lifecycle: "active", card_size: "standard", sort_order: 1, price_checked_at: 1000, created_at: 1000, updated_at: 1000 };

function fakeDb(options: { generation?: string; owner?: boolean; ownerPasswordGeneration?: string; composition?: unknown; rows?: Record<string, unknown>[]; signingError?: boolean; missingImages?: string[]; uploadError?: boolean } = {}) {
  const state = { rpcNames: [] as string[], savedItems: [] as Record<string, unknown>[], priceUpdates: [] as Record<string, unknown>[], signedImages: 0, signedBatches: 0, signedPaths: [] as string[], uploads: [] as { path: string; bytes: Uint8Array; options: Record<string, unknown> }[], authCalls: 0, tables: [] as string[] };
  const rows: Record<string, unknown>[] = options.rows ?? [{ ...sample }];
  function builder(table: string) {
    const filters: Record<string, unknown> = {};
    const query = {
      select() { return query; }, order() { return query; }, range() { return query; },
      eq(key: string, value: unknown) { filters[key] = value; return query; },
      maybeSingle() {
        const ownerPassword = options.ownerPasswordGeneration ? JSON.stringify({
          version: 1, salt: Buffer.alloc(16).toString("base64url"), hash: Buffer.alloc(32).toString("base64url"),
          iterations: 210000, generation: options.ownerPasswordGeneration,
        }) : null;
        return Promise.resolve({ data: table === "wishlist_settings" && filters.key === "guest_access_generation" ? { value: options.generation ?? "1" } :
          table === "wishlist_settings" && filters.key === "owner_password_v1" && ownerPassword ? { value: ownerPassword } :
          table === "wishlist_settings" && filters.key === "composition_v1" && options.composition ? { value: JSON.stringify({ revision: "fixture-revision", composition: options.composition }), updated_at: 1000 } : null, error: null });
      },
      insert() { return Promise.resolve({ data: null, error: null }); },
      then(resolve: (result: unknown) => unknown) {
        const data = table === "wishlist_items" ? rows.filter(row => Object.entries(filters).every(([key, value]) => row[key] === value)) : [];
        return Promise.resolve({ data, count: data.length, error: null }).then(resolve);
      },
    };
    return query;
  }
  const db = {
    from(table: string) { state.tables.push(table); return builder(table); },
    auth: { getUser() { state.authCalls++; return Promise.resolve({ data: { user: options.owner ? { email: "owner@example.test", email_confirmed_at: "2026-01-01", user_metadata: { full_name: "Fixture owner" } } : null }, error: null }); } },
    storage: { from(bucket: string) { assert.equal(bucket, "wishlist-images"); return {
      upload(path: string, bytes: Uint8Array, uploadOptions: Record<string, unknown>) {
        state.uploads.push({ path, bytes, options: uploadOptions });
        return Promise.resolve({ data: options.uploadError ? null : { path }, error: options.uploadError ? { message: "Storage unavailable" } : null });
      },
      createSignedUrl() { state.signedImages++; return Promise.resolve({ data: { signedUrl: "https://storage.example.test/private-image" }, error: null }); },
      createSignedUrls(paths: string[], expiresIn: number) {
        assert.equal(expiresIn, 3600);
        state.signedBatches++; state.signedImages += paths.length; state.signedPaths.push(...paths);
        return Promise.resolve({ data: options.signingError ? null : [...paths].reverse().map(path => options.missingImages?.includes(path) ? { path, signedUrl: "", error: "Object not found" } : { path, signedUrl: `https://storage.example.test/${path}`, error: null }), error: options.signingError ? { message: "Storage unavailable" } : null });
      },
    }; } },
    rpc(name: string, args: Record<string, unknown>) {
      state.rpcNames.push(name);
      if (name === "wishlist_access_attempt") return Promise.resolve({ data: 1, error: null });
      if (name === "wishlist_public_items") return Promise.resolve({ data: rows.map(row => ({ ...row, reserved_quantity: 1, purchased_quantity: 0, mine_quantity: 0, mine_status_rank: 0 })), error: null });
      if (name === "wishlist_update_price") {
        const index = rows.findIndex(row => row.id === args.p_item_id);
        if (index < 0) return Promise.resolve({ data: { ok: false, code: "NOT_FOUND" }, error: null });
        rows[index] = { ...rows[index], price_exact: args.p_price, price_note: args.p_price_note, price_checked_at: args.p_checked_at };
        state.priceUpdates.push(args);
        return Promise.resolve({ data: { ok: true }, error: null });
      }
      if (name === "wishlist_save_item") {
        const patch = args.p_item as Record<string, unknown>, index = rows.findIndex(row => row.id === patch.id);
        const item = { ...(index < 0 ? sample : rows[index]), ...patch };
        if (index < 0) rows.push(item); else rows[index] = item;
        state.savedItems.push(item);
        return Promise.resolve({ data: { ok: true, item }, error: null });
      }
      if (name === "wishlist_reserve") return Promise.resolve({ data: { ok: true, title: "Fixture wish", reservation: { id: "fixture-reservation", itemId: args.p_item_id, quantity: args.p_quantity, status: "reserved" } }, error: null });
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  };
  return { db: db as never, state };
}
function request(path: string, method = "GET", headers: Record<string, string> = {}, value?: unknown) {
  return new Request(`https://project.example.test/functions/v1/wishlist-api${path}`, { method, headers: { Origin: "https://example.github.io", ...headers, ...(value === undefined ? {} : { "Content-Type": "application/json" }) }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) });
}
function plainRequest(path: string, value: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://project.example.test/functions/v1/wishlist-api${path}`, {
    method: "POST", headers: { Origin: "https://example.github.io", "Content-Type": "text/plain;charset=UTF-8", ...headers },
    body: JSON.stringify(value),
  });
}
async function guestHeaders(generation = "1") {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { Authorization: `Bearer ${await signToken({ v: 1, purpose: "access", aud: "private-wishlist", generation, exp }, env.WISHLIST_SESSION_SECRET!)}`, "X-Wishlist-Guest": await signToken({ v: 1, purpose: "guest", aud: "private-wishlist", guestId, exp }, env.WISHLIST_SESSION_SECRET!) };
}
// Valid 64 × 64 transparent RGBA PNG, kept inline so the upload contract has no external fixture.
const transparentPng = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAJ0lEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAIB3A0BAAAGP8slRAAAAAElFTkSuQmCC", "base64"));
function imageRequest(bytes: Uint8Array, mime = "image/png", headers: Record<string, string> = {}) {
  return new Request("https://project.example.test/functions/v1/wishlist-api/api/owner/images", {
    method: "POST",
    headers: { Origin: "https://example.github.io", Authorization: "Bearer verified-owner-fixture", "Content-Type": mime, ...headers },
    body: new Blob([Uint8Array.from(bytes)]),
  });
}

test("CORS fails closed before touching data", async () => {
  const { db, state } = fakeDb();
  const response = await handleRequest(request("/api/items", "GET", { Origin: "https://unapproved.example" }), env, db);
  assert.equal(response.status, 403);
  assert.equal(response.headers.has("Access-Control-Allow-Origin"), false);
  assert.equal(state.tables.length, 0); assert.equal(state.signedImages, 0);
});
test("preflight allows browser cache directives without widening the allowed origin", async () => {
  const response = await handleRequest(request("/api/items", "OPTIONS", {
    "Access-Control-Request-Method": "GET",
    "Access-Control-Request-Headers": "apikey,authorization,cache-control,pragma,x-wishlist-guest",
  }), env);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://example.github.io");
  assert.equal(response.headers.has("Access-Control-Allow-Credentials"), false);
  const allowed = new Set((response.headers.get("Access-Control-Allow-Headers") ?? "").split(",").map(value => value.trim().toLowerCase()));
  for (const header of ["apikey", "authorization", "cache-control", "pragma", "x-wishlist-guest"]) assert.equal(allowed.has(header), true);

  const rejected = await handleRequest(request("/api/items", "OPTIONS", { Origin: "https://unapproved.example" }), env);
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.has("Access-Control-Allow-Origin"), false);
});
test("anonymous access and spoofed owner headers reveal nothing", async () => {
  const { db, state } = fakeDb();
  assert.equal((await handleRequest(request("/api/items"), env, db)).status, 401);
  assert.equal((await handleRequest(request("/api/owner/items", "GET", { "oai-authenticated-user-email": "owner@example.test" }), env, db)).status, 403);
  assert.equal(state.rpcNames.length, 0); assert.equal(state.signedImages, 0);
});
test("code gate returns separate tokens without cookies and preserves identity", async () => {
  const { db } = fakeDb(), headers = await guestHeaders();
  const response = await handleRequest(request("/api/access", "POST", { "X-Wishlist-Guest": headers["X-Wishlist-Guest"] }, { code: env.GUEST_ACCESS_CODE }), env, db);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(typeof result.accessToken, "string"); assert.equal(typeof result.guestToken, "string");
  assert.equal(response.headers.has("Set-Cookie"), false);
  assert.equal(JSON.parse(Buffer.from(result.guestToken.split(".")[0], "base64url").toString()).guestId, guestId);
});
test("simple code request preserves a signed guest identity without custom headers", async () => {
  const { db, state } = fakeDb(), old = await guestHeaders();
  const response = await handleRequest(plainRequest("/api/access", { code: env.GUEST_ACCESS_CODE, guestToken: old["X-Wishlist-Guest"] }), env, db);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control")!, /private, no-store/u);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://example.github.io");
  assert.equal(response.headers.has("Set-Cookie"), false);
  assert.equal(JSON.parse(Buffer.from((await response.json()).guestToken.split(".")[0], "base64url").toString()).guestId, guestId);
  assert.deepEqual(state.rpcNames, ["wishlist_access_attempt", "wishlist_access_attempt"]);

  const wrong = await handleRequest(plainRequest("/api/access", { code: "incorrect", guestToken: old["X-Wishlist-Guest"] }), env, db);
  assert.equal(wrong.status, 401);
  assert.equal((await wrong.json()).code, "WRONG_CODE");
});
test("simple code request never trusts a forged or expired guest token", async () => {
  const { db } = fakeDb();
  const expired = await signToken({ v: 1, purpose: "guest", aud: "private-wishlist", guestId, exp: Math.floor(Date.now() / 1000) - 1 }, env.WISHLIST_SESSION_SECRET!);
  for (const guestToken of [expired, "forged.token"]) {
    const response = await handleRequest(plainRequest("/api/access", { code: env.GUEST_ACCESS_CODE, guestToken }), env, db);
    assert.equal(response.status, 200);
    assert.notEqual(JSON.parse(Buffer.from((await response.json()).guestToken.split(".")[0], "base64url").toString()).guestId, guestId);
  }
});
test("simple catalogue request reads signed capabilities from the body without preflight headers", async () => {
  const { db, state } = fakeDb(), headers = await guestHeaders();
  const response = await handleRequest(plainRequest("/api/items", {
    accessToken: headers.Authorization.slice("Bearer ".length), guestToken: headers["X-Wishlist-Guest"],
  }), env, db);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control")!, /private, no-store/u);
  assert.equal(response.headers.has("Set-Cookie"), false);
  const result = await response.json();
  assert.equal(result.ownerPrivacy, false);
  assert.equal(result.items[0].availability.state, "reserved");
  assert.equal(result.items[0].imageUrl, "https://storage.example.test/catalog/opaque.webp");
  assert.equal(result.composition.version, 1);
  assert.equal(state.signedBatches, 1);
});
test("simple catalogue request rejects missing, tampered, expired and rotated access before cataloguing", async () => {
  const headers = await guestHeaders(), validGuest = headers["X-Wishlist-Guest"];
  const expired = await signToken({ v: 1, purpose: "access", aud: "private-wishlist", generation: "1", exp: Math.floor(Date.now() / 1000) - 1 }, env.WISHLIST_SESSION_SECRET!);
  for (const accessToken of ["", "forged.token", expired]) {
    const { db, state } = fakeDb();
    const response = await handleRequest(plainRequest("/api/items", { accessToken, guestToken: validGuest }), env, db);
    assert.equal(response.status, 401);
    assert.equal(state.rpcNames.includes("wishlist_public_items"), false);
    assert.equal(state.signedImages, 0);
  }
  const rotated = fakeDb({ generation: "2" });
  const response = await handleRequest(plainRequest("/api/items", { accessToken: headers.Authorization.slice(7), guestToken: validGuest }), env, rotated.db);
  assert.equal(response.status, 401);
  assert.equal(rotated.state.signedImages, 0);
});
test("simple catalogue request preserves owner privacy and denies foreign origins", async () => {
  const owner = fakeDb({ ownerPasswordGeneration: "owner-v1" });
  const issued = Math.floor(Date.now() / 1000);
  const ownerToken = await signToken({ v: 1, purpose: "owner", aud: "private-wishlist", generation: "owner-v1", iat: issued, exp: issued + 3600 }, env.WISHLIST_SESSION_SECRET!);
  const response = await handleRequest(plainRequest("/api/items", { accessToken: ownerToken }), env, owner.db);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ownerPrivacy, true);
  assert.equal(owner.state.rpcNames.includes("wishlist_public_items"), false);
  assert.equal(owner.state.authCalls, 0);

  const rejected = fakeDb();
  const forbidden = await handleRequest(plainRequest("/api/items", { accessToken: ownerToken }, { Origin: "https://foreign.example" }), env, rejected.db);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers.has("Access-Control-Allow-Origin"), false);
  assert.equal(rejected.state.tables.length, 0);
});
test("simple catalogue request bounds and validates its text body", async () => {
  const { db, state } = fakeDb();
  const invalid = await handleRequest(plainRequest("/api/items", { accessToken: 123 }), env, db);
  assert.equal(invalid.status, 400);
  const oversized = await handleRequest(plainRequest("/api/items", { accessToken: "x".repeat(33 * 1024) }), env, db);
  assert.equal(oversized.status, 413);
  const wrongType = await handleRequest(request("/api/items", "POST", {}, { accessToken: "not-a-token" }), env, db);
  assert.equal(wrongType.status, 415);
  assert.equal(state.rpcNames.includes("wishlist_public_items"), false);
  assert.equal(state.signedImages, 0);
});
test("catalogue item segments sign only the requested page and report a stable total", async () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ ...sample, id: `page-${index}`, image_storage_path: `catalog/page-${index}.webp`, sort_order: index }));
  const { db, state } = fakeDb({ rows }), headers = await guestHeaders();
  const credentials = { accessToken: headers.Authorization.slice(7), guestToken: headers["X-Wishlist-Guest"] };
  const first = await handleRequest(plainRequest("/api/items", { ...credentials, segment: "items", offset: 0, limit: 8 }), env, db);
  assert.equal(first.status, 200);
  assert.match(first.headers.get("Cache-Control")!, /private, no-store/u);
  const firstPage = await first.json();
  assert.deepEqual({ total: firstPage.total, offset: firstPage.offset, ownerPrivacy: firstPage.ownerPrivacy }, { total: 10, offset: 0, ownerPrivacy: false });
  assert.deepEqual(firstPage.items.map((item: { id: string }) => item.id), rows.slice(0, 8).map(row => row.id));
  assert.deepEqual(state.signedPaths, rows.slice(0, 8).map(row => row.image_storage_path));
  const second = await handleRequest(plainRequest("/api/items", { ...credentials, segment: "items", offset: 8, limit: 8 }), env, db);
  assert.equal(second.status, 200);
  const secondPage = await second.json();
  assert.equal(secondPage.total, 10);
  assert.deepEqual(secondPage.items.map((item: { id: string }) => item.id), rows.slice(8).map(row => row.id));
  assert.deepEqual(state.signedPaths, rows.map(row => row.image_storage_path));
  assert.equal(state.signedBatches, 2);
  const afterEnd = await handleRequest(plainRequest("/api/items", { ...credentials, segment: "items", offset: 16, limit: 8 }), env, db);
  assert.equal(afterEnd.status, 200);
  assert.deepEqual((await afterEnd.json()).items, []);
  assert.equal(state.signedBatches, 2);
});
test("the card index paginates only active public fields and never contacts Storage", async () => {
  const rows = [
    { ...sample, lifecycle: "received", id: "archive" },
    { ...sample, description: "Not for the index", image_url: "https://example.test/no-fallback" },
    { ...sample, id: "external", image_storage_path: null, image_url: "https://example.test/photo" },
    ...Array.from({ length: 15 }, (_, index) => ({ ...sample, id: `wish-${index}` })),
  ];
  const { db, state } = fakeDb({ rows, signingError: true }), headers = await guestHeaders();
  const page = (offset: number) => handleRequest(plainRequest("/api/items", {
    accessToken: headers.Authorization.slice(7), guestToken: headers["X-Wishlist-Guest"], segment: "index", offset, limit: 16,
  }), env, db);
  const response = await page(0);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control")!, /private, no-store/u);
  const first = await response.json();
  assert.deepEqual({ ...first, items: first.items.length }, { total: 17, offset: 0, ownerPrivacy: false, items: 16 });
  assert.deepEqual(first.items[0], {
    id: sample.id, title: sample.title, brand: null, category: sample.category, sourceUrl: sample.source_url,
    imageRef: sample.image_storage_path, imageUrl: null, imageStyle: "organic", imageZoom: 1.45, imagePosition: "50% 50%", imageCrop: null,
    size: null, color: null, variant: null, desiredQuantity: 1, priority: 0, allowAlternatives: false, updatedAt: 1000,
    availability: { desired: 1, reserved: 1, purchased: 0, remaining: 0, state: "reserved", isMine: false, mineStatus: null },
  });
  assert.equal(first.items[1].imageRef, null);
  assert.equal(first.items[1].imageUrl, "https://example.test/photo");
  const last = await (await page(16)).json();
  assert.deepEqual(last.items.map((item: { id: string }) => item.id), ["wish-14"]);
  assert.deepEqual(await (await page(10000)).json(), { total: 17, offset: 10000, ownerPrivacy: false, items: [] });
  assert.equal(state.signedImages, 0);
  assert.equal(state.signedBatches, 0);
});
test("a guest snapshot returns all 39 active cards in one read without Storage", async () => {
  const rows = Array.from({ length: 39 }, (_, i) => ({ ...sample, id: `wish-${i}`, description: "Not for the index" }));
  const { db, state } = fakeDb({ rows: [{ ...sample, lifecycle: "received" }, ...rows], signingError: true });
  const headers = await guestHeaders();
  const response = await handleRequest(plainRequest("/api/items", {
    accessToken: headers.Authorization.slice(7), guestToken: headers["X-Wishlist-Guest"], segment: "snapshot",
  }), env, db);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control")!, /private, no-store/u);
  const result = await response.json();
  assert.deepEqual({ ...result, items: result.items.length }, { total: 39, offset: 0, ownerPrivacy: false, items: 39 });
  assert.deepEqual(result.items.map((item: { id: string }) => item.id), rows.map(row => row.id));
  for (const item of result.items) {
    assert.equal(item.availability.state, "reserved");
    assert.equal(item.imageRef, sample.image_storage_path);
    assert.equal(item.imageUrl, null);
    for (const key of ["price", "priceExact", "description", "imageSource"]) assert.equal(key in item, false);
  }
  assert.deepEqual(state.rpcNames, ["wishlist_public_items"]);
  assert.equal(state.signedImages, 0);
  assert.equal(state.signedBatches, 0);
});
test("a snapshot accepts 300 active cards but never truncates an oversized collection", async () => {
  const accessToken = (await guestHeaders()).Authorization.slice(7);
  const rows = Array.from({ length: 300 }, (_, i) => ({ ...sample, id: `wish-${i}` }));
  const snapshot = (lifecycle: string) => handleRequest(plainRequest("/api/items", { accessToken, segment: "snapshot" }), env,
    fakeDb({ rows: [...rows, { ...sample, lifecycle }] }).db);
  const full = await snapshot("received");
  assert.equal(full.status, 200);
  assert.equal((await full.json()).items.length, 300);
  const oversized = await snapshot("active");
  assert.equal(oversized.status, 413);
  const error = await oversized.json();
  assert.equal(error.code, "CATALOG_TOO_LARGE");
  assert.equal("items" in error, false);
});
test("image batches sign active references once, in request order, without accepting paths", async () => {
  const rows = [
    sample, { ...sample, id: "other", image_storage_path: "catalog/other.webp" },
    { ...sample, id: "shared" }, { ...sample, id: "archive", lifecycle: "self_bought", image_storage_path: "catalog/private.webp" },
    { ...sample, id: "external", image_storage_path: null, image_url: "https://example.test/photo" },
    { ...sample, id: "missing", image_storage_path: "catalog/missing.webp" },
  ];
  const { db, state } = fakeDb({ rows, missingImages: ["catalog/missing.webp"] }), headers = await guestHeaders();
  const batch = (ids: string[]) => handleRequest(plainRequest("/api/items", {
    accessToken: headers.Authorization.slice(7), guestToken: headers["X-Wishlist-Guest"], segment: "images", ids,
  }), env, db);
  const response = await batch(["other", "absent", "shared", "archive", "external", "missing", sample.id, "absent2"]);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control")!, /private, no-store/u);
  assert.deepEqual(await response.json(), { ownerPrivacy: false, images: [
    { id: "other", imageRef: "catalog/other.webp", imageUrl: "https://storage.example.test/catalog/other.webp" },
    { id: "shared", imageRef: sample.image_storage_path, imageUrl: "https://storage.example.test/catalog/opaque.webp" },
    { id: sample.id, imageRef: sample.image_storage_path, imageUrl: "https://storage.example.test/catalog/opaque.webp" },
  ] });
  assert.deepEqual(await (await batch(["absent", "archive", "external"])).json(), { ownerPrivacy: false, images: [] });
  assert.equal(state.signedBatches, 1);
  assert.deepEqual(state.signedPaths, ["catalog/other.webp", sample.image_storage_path, "catalog/missing.webp"]);
});
test("a failed Storage batch is retryable without disclosing fallback URLs", async () => {
  const { db } = fakeDb({ signingError: true }), accessToken = (await guestHeaders()).Authorization.slice(7);
  const response = await handleRequest(plainRequest("/api/items", { accessToken, segment: "images", ids: [sample.id] }), env, db);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "IMAGES_UNAVAILABLE");
});
test("owner card index, snapshot and images exclude archived items and never use guest reservation data", async () => {
  const rows = [{ ...sample, reserved_quantity: 1, mine_quantity: 1 }, { ...sample, id: "archive", lifecycle: "received" }];
  const { db, state } = fakeDb({ ownerPasswordGeneration: "owner-v1", rows });
  const iat = Math.floor(Date.now() / 1000);
  const accessToken = await signToken({ v: 1, purpose: "owner", aud: "private-wishlist", generation: "owner-v1", iat, exp: iat + 3600 }, env.WISHLIST_SESSION_SECRET!);
  const index = await handleRequest(plainRequest("/api/items", { accessToken, segment: "index", offset: 0, limit: 1 }), env, db);
  const result = await index.json();
  assert.equal(result.ownerPrivacy, true);
  assert.equal(result.total, 1);
  assert.deepEqual(result.items[0].availability, { desired: 1, reserved: 0, purchased: 0, remaining: 1, state: "available", isMine: false, mineStatus: null });
  const snapshot = await handleRequest(plainRequest("/api/items", { accessToken, segment: "snapshot" }), env, db);
  assert.equal(snapshot.status, 200);
  assert.deepEqual(await snapshot.json(), result);
  assert.equal(state.signedImages, 0);
  const batch = await handleRequest(plainRequest("/api/items", { accessToken, segment: "images", ids: ["archive", sample.id] }), env, db);
  assert.deepEqual(await batch.json(), { ownerPrivacy: true, images: [
    { id: sample.id, imageRef: sample.image_storage_path, imageUrl: "https://storage.example.test/catalog/opaque.webp" },
  ] });
  assert.equal(state.rpcNames.includes("wishlist_public_items"), false);
});
test("lightweight segments deny unsigned and revoked sessions before reading any items", async () => {
  const { db, state } = fakeDb({ generation: "2" }), revoked = (await guestHeaders()).Authorization.slice(7);
  for (const segment of [{ segment: "snapshot" }, { segment: "index", offset: 0, limit: 16 }, { segment: "images", ids: [sample.id] }]) {
    for (const accessToken of [undefined, "invalid.token", revoked]) {
      const response = await handleRequest(plainRequest("/api/items", { accessToken, ...segment }), env, db);
      assert.equal(response.status, 401);
    }
  }
  assert.equal(state.tables.includes("wishlist_items"), false);
  assert.equal(state.rpcNames.includes("wishlist_public_items"), false);
  assert.equal(state.signedImages, 0);
});
test("catalogue segments validate bounds and access before reading or signing private images", async () => {
  const { db, state } = fakeDb(), headers = await guestHeaders();
  const valid = { accessToken: headers.Authorization.slice(7), guestToken: headers["X-Wishlist-Guest"] };
  for (const extra of [
    { segment: "items", offset: -1, limit: 8 }, { segment: "items", offset: 0, limit: 9 },
    { segment: "items", offset: 0, limit: "8" }, { segment: "items", offset: 0 },
    { segment: "snapshot", offset: 0 }, { segment: "snapshot", limit: 16 }, { segment: "snapshot", ids: [] },
    { segment: "snapshot", ownerPrivacy: false }, { segment: "snapshot", section: "beauty" },
    { segment: "index", offset: -1, limit: 8 }, { segment: "index", offset: 10001, limit: 1 },
    { segment: "index", offset: 0, limit: 17 }, { segment: "index", offset: 0, limit: 0 },
    { segment: "index", offset: "0", limit: 1 }, { segment: "index", offset: 0, limit: 1, ids: [] },
    { segment: "images" }, { segment: "images", ids: [] }, { segment: "images", ids: sample.id },
    { segment: "images", ids: [1] }, { segment: "images", ids: [""] }, { segment: "images", ids: [sample.id, sample.id] },
    { segment: "images", ids: ["x".repeat(101)] }, { segment: "images", ids: Array.from({ length: 9 }, (_, i) => String(i)) },
    { segment: "images", ids: ["../path"] }, { segment: "images", ids: [sample.image_storage_path] },
    { segment: "images", ids: [sample.id], imageRef: sample.image_storage_path },
    { segment: "composition", section: "other" }, { segment: "composition", section: "beauty", viewport: "tablet" }, { segment: "other" },
  ]) {
    const response = await handleRequest(plainRequest("/api/items", { ...valid, ...extra }), env, db);
    assert.equal(response.status, 400);
  }
  assert.equal(state.signedImages, 0);
  assert.equal(state.rpcNames.includes("wishlist_public_items"), false);

  const denied = fakeDb();
  const unauthorized = await handleRequest(plainRequest("/api/items", { accessToken: "bad.token", segment: "items", offset: 0, limit: 8 }), env, denied.db);
  assert.equal(unauthorized.status, 401);
  assert.equal(denied.state.rpcNames.includes("wishlist_public_items"), false);
  assert.equal(denied.state.signedImages, 0);
});
test("composition segments reveal only one section and filter inactive wishes for guests", async () => {
  const placement = { image: { x: 120, y: 120, width: 100, height: 100, rotation: 0, z: 1 }, label: { x: 20, y: 20, width: 100, height: 40, z: 2 } };
  const layout = { width: 400, height: 400, items: { "fixture-item": placement, "archived-item": placement } };
  const composition = { version: 1, sections: { beauty: { desktop: layout }, home: { mobile: { width: 400, height: 400, items: {} } } } };
  const rows = [{ ...sample }, { ...sample, id: "archived-item", lifecycle: "received" }];
  const { db, state } = fakeDb({ rows, composition }), headers = await guestHeaders();
  const credentials = { accessToken: headers.Authorization.slice(7), guestToken: headers["X-Wishlist-Guest"] };
  const response = await handleRequest(plainRequest("/api/items", { ...credentials, segment: "composition", section: "beauty" }), env, db);
  assert.equal(response.status, 200);
  const guest = await response.json();
  assert.equal(guest.ownerPrivacy, false);
  assert.deepEqual(Object.keys(guest.composition.sections), ["beauty"]);
  assert.deepEqual(Object.keys(guest.composition.sections.beauty.desktop.items), ["fixture-item"]);
  assert.equal(state.signedImages, 0);
  assert.equal(state.rpcNames.includes("wishlist_public_items"), false);

  const mobile = await handleRequest(plainRequest("/api/items", { ...credentials, segment: "composition", section: "beauty", viewport: "mobile" }), env, db);
  assert.equal(mobile.status, 200);
  assert.deepEqual((await mobile.json()).composition, { version: 1, sections: { beauty: {} } });
  const desktop = await handleRequest(plainRequest("/api/items", { ...credentials, segment: "composition", section: "beauty", viewport: "desktop" }), env, db);
  assert.equal(desktop.status, 200);
  assert.deepEqual(Object.keys((await desktop.json()).composition.sections.beauty), ["desktop"]);

  const empty = await handleRequest(plainRequest("/api/items", { ...credentials, segment: "composition", section: "inspiration" }), env, db);
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).composition, { version: 1, sections: {} });

  const owner = fakeDb({ rows, composition, ownerPasswordGeneration: "owner-v1" });
  const issued = Math.floor(Date.now() / 1000);
  const ownerToken = await signToken({ v: 1, purpose: "owner", aud: "private-wishlist", generation: "owner-v1", iat: issued, exp: issued + 3600 }, env.WISHLIST_SESSION_SECRET!);
  const privateResponse = await handleRequest(plainRequest("/api/items", { accessToken: ownerToken, segment: "composition", section: "beauty" }), env, owner.db);
  assert.equal(privateResponse.status, 200);
  const privateView = await privateResponse.json();
  assert.equal(privateView.ownerPrivacy, true);
  assert.deepEqual(Object.keys(privateView.composition.sections.beauty.desktop.items), ["fixture-item", "archived-item"]);
  assert.equal(owner.state.signedImages, 0);
});
test("guest sees status; a rotated generation invalidates access before signing images", async () => {
  const { db, state } = fakeDb();
  const response = await handleRequest(request("/api/items", "GET", await guestHeaders()), env, db);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.ownerPrivacy, false); assert.equal(result.items[0].availability.state, "reserved");
  assert.equal(result.items[0].approximatePrice, 1500); assert.equal(state.signedImages, 1);
  const rotated = fakeDb({ generation: "2" });
  assert.equal((await handleRequest(request("/api/items", "GET", await guestHeaders()), env, rotated.db)).status, 401);
  assert.equal(rotated.state.signedImages, 0);
});
test("owner public view is neutral and never reads reservation aggregates", async () => {
  const { db, state } = fakeDb({ owner: true });
  const response = await handleRequest(request("/api/items", "GET", { Authorization: "Bearer verified-owner-fixture" }), env, db);
  const result = await response.json();
  assert.equal(response.status, 200); assert.equal(result.ownerPrivacy, true);
  assert.deepEqual(result.items[0].availability, { desired: 1, reserved: 0, purchased: 0, remaining: 1, state: "available", isMine: false, mineStatus: null });
  assert.equal(state.rpcNames.includes("wishlist_public_items"), false);
});

test("catalogue signs unique private images in one request and maps results by path", async () => {
  const rows = [
    { ...sample, id: "first", image_storage_path: "catalog/first.webp" },
    { ...sample, id: "second", image_storage_path: "catalog/second.webp" },
    { ...sample, id: "same-image", image_storage_path: "catalog/first.webp" },
    { ...sample, id: "external", image_storage_path: null, image_url: "https://example.test/external.webp" },
    { ...sample, id: "no-image", image_storage_path: null },
  ];
  const { db, state } = fakeDb({ rows });
  const response = await handleRequest(request("/api/items", "GET", await guestHeaders()), env, db);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control")!, /no-store/u);
  const result = await response.json();
  assert.equal(state.signedBatches, 1);
  assert.deepEqual(state.signedPaths, ["catalog/first.webp", "catalog/second.webp"]);
  assert.deepEqual(result.items.map((item: { imageUrl: string | null }) => item.imageUrl), [
    "https://storage.example.test/catalog/first.webp", "https://storage.example.test/catalog/second.webp",
    "https://storage.example.test/catalog/first.webp", "https://example.test/external.webp", null,
  ]);
  assert.equal(result.items.every((item: Record<string, unknown>) => !("imageSource" in item)), true);
});

test("failed private image signing preserves the catalogue without fallback public URLs", async () => {
  const rows = [sample, { ...sample, id: "missing", image_storage_path: "catalog/missing.webp" }];
  const partial = fakeDb({ rows, missingImages: ["catalog/missing.webp"] });
  const response = await handleRequest(request("/api/items", "GET", await guestHeaders()), env, partial.db);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.items[0].imageUrl, "https://storage.example.test/catalog/opaque.webp");
  assert.equal(result.items[1].imageUrl, null);
  assert.equal(partial.state.signedBatches, 1);
  const failed = fakeDb({ rows, signingError: true });
  const unavailable = await handleRequest(request("/api/items", "GET", await guestHeaders()), env, failed.db);
  assert.equal(unavailable.status, 200);
  assert.deepEqual((await unavailable.json()).items.map((item: { imageUrl: unknown }) => item.imageUrl), [null, null]);
  assert.equal(failed.state.signedBatches, 1);
});

test("catalogues without private images skip Storage entirely", async () => {
  const { db, state } = fakeDb({ rows: [{ ...sample, image_storage_path: null }] });
  assert.equal((await handleRequest(request("/api/items", "GET", await guestHeaders()), env, db)).status, 200);
  assert.equal(state.signedBatches, 0);
  assert.equal(state.signedImages, 0);
});
test("owner cannot mutate reservations even with a cancellation token", async () => {
  const { db, state } = fakeDb({ owner: true });
  for (const method of ["POST", "PATCH", "DELETE"]) assert.equal((await handleRequest(request("/api/reservations", method, { Authorization: "Bearer verified-owner-fixture" }, { itemId: "fixture-item", token: "fixture-capability", action: "purchased" }), env, db)).status, 403);
  assert.equal(state.rpcNames.length, 0);
});
test("cancellation capability works without unlocking the catalog", async () => {
  const { db, state } = fakeDb();
  const response = await handleRequest(request("/api/reservations", "DELETE", {}, { token: "fixture-cancel-capability" }), env, db);
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(state.rpcNames, ["wishlist_cancel"]); assert.equal(state.signedImages, 0);
});
test("reservation returns a project-subpath hash cancellation link and honest email status", async () => {
  const { db } = fakeDb();
  const response = await handleRequest(request("/api/reservations", "POST", await guestHeaders(), { itemId: "fixture-item", quantity: 1 }), env, db);
  const result = await response.json(), url = new URL(result.cancelUrl);
  assert.equal(response.status, 200); assert.equal(url.origin, "https://example.github.io"); assert.equal(url.pathname, "/wishlist/");
  assert.ok(url.hash.startsWith("#/cancel/")); assert.equal(result.emailDelivery, "not_configured");
});
test("owner form has a persistent private source separate from preview URL", async () => {
  const { db } = fakeDb({ owner: true });
  const response = await handleRequest(request("/api/owner/items", "GET", { Authorization: "Bearer verified-owner-fixture" }), env, db), result = await response.json();
  assert.equal(result.items[0].imageSource, "storage://catalog/opaque.webp");
  assert.equal(result.items[0].imageUrl, "https://storage.example.test/catalog/opaque.webp"); assert.equal("availability" in result.items[0], false);
});
test("owner can upload a transparent PNG to private storage and receive a persistent source", async () => {
  const { db, state } = fakeDb({ owner: true });
  const response = await handleRequest(imageRequest(transparentPng), env, db);
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.match(result.imageSource, /^storage:\/\/catalog\/[a-f0-9-]+\.png$/u);
  assert.equal(result.imageUrl, "https://storage.example.test/private-image");
  assert.equal(state.uploads.length, 1);
  assert.equal(state.uploads[0].path, result.imageSource.slice("storage://".length));
  assert.deepEqual(state.uploads[0].bytes, transparentPng);
  assert.deepEqual(state.uploads[0].options, { contentType: "image/png", cacheControl: "3600", upsert: false });
  assert.equal(state.signedImages, 1);
});
test("a guest cannot upload images even with a valid PNG", async () => {
  const { db, state } = fakeDb();
  const response = await handleRequest(imageRequest(transparentPng, "image/png", await guestHeaders()), env, db);
  assert.equal(response.status, 403);
  assert.equal(state.uploads.length, 0);
  assert.equal(state.signedImages, 0);
});
test("image upload rejects wrong format, missing transparency and oversized content before Storage", async () => {
  const { db, state } = fakeDb({ owner: true });
  const wrongMime = await handleRequest(imageRequest(transparentPng, "image/jpeg"), env, db);
  assert.equal(wrongMime.status, 415);
  assert.equal((await wrongMime.json()).code, "INVALID_IMAGE");
  const wrongBytes = await handleRequest(imageRequest(new Uint8Array(transparentPng.length)), env, db);
  assert.equal(wrongBytes.status, 400);
  assert.equal((await wrongBytes.json()).code, "INVALID_IMAGE");
  const opaque = Uint8Array.from(transparentPng);
  opaque[25] = 2;
  const noAlpha = await handleRequest(imageRequest(opaque), env, db);
  assert.equal(noAlpha.status, 400);
  assert.equal((await noAlpha.json()).code, "INVALID_IMAGE");
  const oversized = await handleRequest(imageRequest(new Uint8Array(5 * 1024 * 1024 + 1)), env, db);
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).code, "IMAGE_TOO_LARGE");
  assert.equal(state.uploads.length, 0);
});
test("Storage failure is reported without returning an unusable image source", async () => {
  const { db, state } = fakeDb({ owner: true, uploadError: true });
  const response = await handleRequest(imageRequest(transparentPng), env, db);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "IMAGE_UPLOAD_FAILED");
  assert.equal(state.uploads.length, 1);
  assert.equal(state.signedImages, 0);
});
test("owner writes reject nonpublic URLs before mutation", async () => {
  const { db, state } = fakeDb({ owner: true });
  const response = await handleRequest(request("/api/owner/items", "POST", { Authorization: "Bearer verified-owner-fixture" }, { title: "Fixture", category: "Fixture", sourceUrl: "http://127.0.0.1/private" }), env, db);
  assert.equal(response.status, 400); assert.equal(state.rpcNames.length, 0);
});
test("image presentation survives the owner write/read contract and rejects unsafe values before persistence", async () => {
  const { db, state } = fakeDb({ owner: true }), auth = { Authorization: "Bearer verified-owner-fixture" };
  const updated = await handleRequest(request("/api/owner/items/fixture-item", "PATCH", auth, { imageStyle: "cutout", imageZoom: 1.45, imagePosition: "50%   58%" }), env, db);
  assert.equal(updated.status, 200);
  const result = await updated.json();
  assert.equal(result.item.imageStyle, "cutout"); assert.equal(result.item.imageZoom, 1.45); assert.equal(result.item.imagePosition, "50% 58%");
  assert.equal(state.savedItems[0].image_style, "cutout"); assert.equal(state.savedItems[0].image_zoom, 1.45); assert.equal(state.savedItems[0].image_position, "50% 58%");
  const reread = await (await handleRequest(request("/api/owner/items", "GET", auth), env, db)).json();
  assert.equal(reread.items[0].imageStyle, "cutout"); assert.equal(reread.items[0].imagePosition, "50% 58%");
  const created = await handleRequest(request("/api/owner/items", "POST", auth, { title: "New fixture", category: "Fixture", sourceUrl: "https://example.test/new-product" }), env, db);
  assert.equal(created.status, 201);
  const defaults = (await created.json()).item;
  assert.equal(defaults.imageStyle, "organic"); assert.equal(defaults.imageZoom, 1.45); assert.equal(defaults.imagePosition, "50% 50%");
  assert.equal(defaults.imageCrop, null);
  for (const invalid of [{ imageStyle: "unknown" }, { imageZoom: 1.29 }, { imageZoom: 1.51 }, { imagePosition: "101% 50%" }, { imagePosition: "50% 50%;background:url(https://example.test)" }]) {
    const isolated = fakeDb({ owner: true });
    const rejected = await handleRequest(request("/api/owner/items/fixture-item", "PATCH", auth, invalid), env, isolated.db);
    assert.equal(rejected.status, 400); assert.equal(isolated.state.savedItems.length, 0);
  }
});
test("normalized source crop survives create, owner edits and guest reads without leaking reservation details to owner", async () => {
  const { db, state } = fakeDb({ owner: true }), auth = { Authorization: "Bearer verified-owner-fixture" };
  const crop = { x: 0.13, y: 0.07, width: 0.62, height: 0.88 };
  const created = await handleRequest(request("/api/owner/items", "POST", auth, { title: "Cropped fixture", category: "Fixture", sourceUrl: "https://example.test/crop", imageStyle: "cutout", imageCrop: crop }), env, db);
  assert.equal(created.status, 201);
  const item = (await created.json()).item;
  assert.deepEqual(item.imageCrop, crop);
  assert.deepEqual(state.savedItems.at(-1)?.image_crop, crop);
  // An unrelated owner edit must not erase the crop imported with the image.
  const patched = await handleRequest(request(`/api/owner/items/${item.id}`, "PATCH", auth, { title: "Renamed fixture" }), env, db);
  assert.deepEqual((await patched.json()).item.imageCrop, crop);
  const reread = (await (await handleRequest(request("/api/owner/items", "GET", auth), env, db)).json()).items.find((value: { id: string }) => value.id === item.id);
  assert.deepEqual(reread.imageCrop, crop);
  assert.equal("availability" in reread, false);
  const guestDb = fakeDb({ rows: [state.savedItems.at(-1)!] });
  const guest = await handleRequest(request("/api/items", "GET", await guestHeaders()), env, guestDb.db);
  assert.deepEqual((await guest.json()).items[0].imageCrop, crop);
  const replacement = { x: 0, y: 0.1, width: 1, height: 0.9 };
  const changed = await handleRequest(request(`/api/owner/items/${item.id}`, "PATCH", auth, { imageCrop: replacement }), env, db);
  assert.deepEqual((await changed.json()).item.imageCrop, replacement);
  const cleared = await handleRequest(request(`/api/owner/items/${item.id}`, "PATCH", auth, { imageCrop: null }), env, db);
  assert.equal((await cleared.json()).item.imageCrop, null);
  assert.equal(state.savedItems.at(-1)?.image_crop, null);
});

test("image crop rejects malformed or out-of-image bounds before persistence", async () => {
  const auth = { Authorization: "Bearer verified-owner-fixture" };
  for (const crop of [
    {}, [], "crop", { x: "0", y: 0, width: 1, height: 1 },
    { x: 0, y: 0, width: 1 }, { x: null, y: 0, width: 1, height: 1 },
    { x: -0.01, y: 0, width: 0.5, height: 1 }, { x: 0, y: -0.01, width: 1, height: 0.5 },
    { x: 0, y: 0, width: 0, height: 1 }, { x: 0, y: 0, width: 1, height: 0 },
    { x: 0, y: 0, width: 1.01, height: 1 }, { x: 0, y: 0, width: 1, height: 1.01 },
    { x: 0.3, y: 0, width: 0.8, height: 1 }, { x: 0, y: 0.3, width: 1, height: 0.8 },
  ]) {
    const isolated = fakeDb({ owner: true });
    const rejected = await handleRequest(request("/api/owner/items/fixture-item", "PATCH", auth, { imageCrop: crop }), env, isolated.db);
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).code, "INVALID_IMAGE_CROP");
    assert.equal(isolated.state.savedItems.length, 0);
  }
});

test("owner price note survives create, read, patch and clearing without multiplying the unit price", async () => {
  const { db, state } = fakeDb({ owner: true }), auth = { Authorization: "Bearer verified-owner-fixture" };
  const created = await handleRequest(request("/api/owner/items", "POST", auth, { title: "Fixture set", category: "Fixture", sourceUrl: "https://example.test/set", desiredQuantity: 3, priceExact: 899, priceNote: "при авторизации" }), env, db);
  assert.equal(created.status, 201);
  const item = (await created.json()).item;
  assert.equal(item.priceExact, 899); assert.equal(item.desiredQuantity, 3); assert.equal(item.priceNote, "при авторизации");
  assert.equal(state.savedItems.at(-1)?.price_note, "при авторизации");
  const edited = await handleRequest(request(`/api/owner/items/${item.id}`, "PATCH", auth, { priceNote: "новым клиентам" }), env, db);
  assert.equal(edited.status, 200);
  const reread = (await (await handleRequest(request("/api/owner/items", "GET", auth), env, db)).json()).items.find((value: { id: string }) => value.id === item.id);
  assert.equal(reread.priceExact, 899); assert.equal(reread.priceNote, "новым клиентам");
  const rejected = await handleRequest(request(`/api/owner/items/${item.id}`, "PATCH", auth, { priceNote: "x".repeat(241) }), env, db);
  assert.equal(rejected.status, 400);
  const cleared = await handleRequest(request(`/api/owner/items/${item.id}`, "PATCH", auth, { priceNote: null }), env, db);
  assert.equal((await cleared.json()).item.priceNote, null);
});
test("monthly writer uses confirmed current one-offer pricing and preserves it when source blocks", async context => {
  const { db, state } = fakeDb({ owner: true, rows: [{ ...sample, desired_quantity: 3 }] });
  let blocked = false;
  context.mock.method(globalThis, "fetch", async () => blocked ? new Response("blocked", { status: 403 }) : new Response('<script type="application/ld+json">{"@type":"Product","name":"Fixture set","numberOfItems":5,"basketSum":2697,"offers":{"@type":"Offer","price":899,"priceCurrency":"RUB","priceCondition":"с Пэй","priceSpecification":{"priceType":"ListPrice","price":2999}}}</script>', { headers: { "Content-Type": "text/html" } }));
  const maintenance = { "X-Wishlist-Maintenance": env.WISHLIST_MAINTENANCE_TOKEN! };
  const first = await handleRequest(request("/api/maintenance/refresh-prices", "POST", maintenance, { limit: 5, offset: 0 }), env, db);
  assert.deepEqual(await first.json(), { checked: 1, updated: 1, failed: 0, nextOffset: null });
  assert.equal(state.priceUpdates[0].p_price, 899); assert.equal(state.priceUpdates[0].p_price_note, "с Пэй");
  const auth = { Authorization: "Bearer verified-owner-fixture" };
  const before = (await (await handleRequest(request("/api/owner/items", "GET", auth), env, db)).json()).items[0];
  blocked = true;
  const second = await handleRequest(request("/api/maintenance/refresh-prices", "POST", maintenance, { limit: 5, offset: 0 }), env, db);
  assert.deepEqual(await second.json(), { checked: 1, updated: 0, failed: 1, nextOffset: null });
  const after = (await (await handleRequest(request("/api/owner/items", "GET", auth), env, db)).json()).items[0];
  assert.equal(after.priceExact, 899); assert.equal(after.priceNote, "с Пэй"); assert.equal(after.priceCheckedAt, before.priceCheckedAt); assert.equal(after.desiredQuantity, 3);
});
test("maintenance has a separate capability and aggregate-only paging results", async () => {
  const { db, state } = fakeDb({ rows: [] });
  assert.equal((await handleRequest(request("/api/maintenance/refresh-prices", "POST", {}, {}), env, db)).status, 403);
  assert.equal(state.tables.length, 0);
  const response = await handleRequest(request("/api/maintenance/refresh-prices", "POST", { "X-Wishlist-Maintenance": env.WISHLIST_MAINTENANCE_TOKEN! }, { limit: 5, offset: 0 }), env, db);
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { checked: 0, updated: 0, failed: 0, nextOffset: null });
});
