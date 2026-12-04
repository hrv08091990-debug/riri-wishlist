import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest, type RuntimeEnv } from "./index.ts";
import { signToken } from "./_shared/security.ts";

const env: RuntimeEnv = { ALLOWED_ORIGINS: "https://example.github.io", OWNER_EMAIL: "owner@example.test", WISHLIST_SESSION_SECRET: "fixture-signing-key-not-for-production" };
const owner = { Authorization: "Bearer fixture-verified-owner" };
const empty = { version: 1, sections: {} };
function document(x = 120) { return { version: 1, sections: { beauty: { desktop: { width: 400, height: 500, items: { "fixture-one": { image: { x, y: 120, width: 200, height: 100, rotation: 0, z: 2 }, label: { x: 20, y: 20, width: 150, height: 60, z: 3 } } } } } } }; }
const activeItem = { id: "fixture-one", title: "Fixture", category: "Fixture", source_url: "https://example.test/fixture", image_url: null, image_storage_path: null, price_exact: 1000, desired_quantity: 1, priority: 0, allow_alternatives: false, lifecycle: "active", card_size: "standard", sort_order: 0, created_at: 1000, updated_at: 1000 };
function request(path: string, method = "GET", headers: Record<string, string> = {}, value?: unknown) {
  return new Request(`https://fixture.example/functions/v1/wishlist-api${path}`, { method, headers: { Origin: "https://example.github.io", ...headers, ...(value === undefined ? {} : { "Content-Type": "application/json" }) }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) });
}
async function guest() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { Authorization: `Bearer ${await signToken({ v: 1, purpose: "access", aud: "private-wishlist", generation: "1", exp }, env.WISHLIST_SESSION_SECRET!)}` };
}
function twoReaders() {
  let arrived = 0, release: () => void = () => {};
  const ready = new Promise<void>(resolve => { release = resolve; });
  return async () => { if (++arrived === 2) release(); await ready; };
}
function fakeDb(raw: string | null = null, barrier?: () => Promise<void>, initialTimestamp = 1000) {
  const settings = new Map<string, string>([["guest_access_generation", "1"]]);
  const timestamps = new Map<string, number>([["guest_access_generation", 1000]]);
  if (raw !== null) { settings.set("composition_v1", raw); timestamps.set("composition_v1", initialTimestamp); }
  const state = { settings, timestamps, barrier, catalogRows: [{ ...activeItem }] as Record<string, unknown>[], compositionReads: 0, writes: 0, catalogMutations: 0 };
  const db = {
    auth: { async getUser() { return { data: { user: { email: "owner@example.test", email_confirmed_at: "fixture" } }, error: null }; } },
    async rpc(name: string) { assert.equal(name, "wishlist_public_items"); return { data: state.catalogRows.filter(item => item.lifecycle === "active"), error: null }; },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let action = "read", values: Record<string, unknown> = {};
      const query = {
        select() { return query; }, order() { return query; },
        eq(key: string, value: unknown) { filters[key] = value; return query; },
        insert(value: Record<string, unknown>) { action = "insert"; values = value; return query; },
        update(value: Record<string, unknown>) { action = "update"; values = value; return query; },
        async maybeSingle() {
          if (table !== "wishlist_settings") { state.catalogMutations++; throw new Error("Unexpected catalog write"); }
          if (action === "read") {
            const value = settings.get(String(filters.key)), updated_at = timestamps.get(String(filters.key));
            if (filters.key === "composition_v1") { state.compositionReads++; await state.barrier?.(); }
            return { data: value === undefined ? null : { value, updated_at }, error: null };
          }
          const key = action === "insert" ? String(values.key) : String(filters.key);
          assert.equal(key, "composition_v1");
          if (action === "insert" && settings.has(key)) return { data: null, error: { code: "23505" } };
          if (action === "update" && timestamps.get(key) !== filters.updated_at) return { data: null, error: null };
          assert.equal("value" in filters, false);
          settings.set(key, String(values.value)); timestamps.set(key, Number(values.updated_at)); state.writes++;
          return { data: { value: values.value }, error: null };
        },
        then(resolve: (result: unknown) => unknown) { assert.equal(table, "wishlist_items"); assert.equal(action, "read"); return Promise.resolve({ data: state.catalogRows.filter(item => Object.entries(filters).every(([key, value]) => item[key] === value)), error: null }).then(resolve); },
      };
      return query;
    },
  };
  return { db: db as never, state };
}

test("composition is owner-only and hidden before catalog access", async () => {
  const { db, state } = fakeDb();
  const headers = await guest();
  for (const method of ["GET", "POST"]) {
    const response = await handleRequest(request("/api/owner/composition", method, headers, method === "POST" ? { revision: null, composition: document() } : undefined), env, db);
    assert.equal(response.status, 403);
  }
  assert.equal((await handleRequest(request("/api/items"), env, db)).status, 401);
  assert.equal(state.compositionReads, 0); assert.equal(state.writes, 0);
});

test("owner creates, reads, updates and resets one document without altering catalog or settings", async () => {
  const { db, state } = fakeDb();
  assert.deepEqual(await (await handleRequest(request("/api/owner/composition", "GET", owner), env, db)).json(), { revision: null, composition: empty });
  const first = await handleRequest(request("/api/owner/composition", "POST", owner, { revision: null, composition: document() }), env, db);
  assert.equal(first.status, 200);
  const saved = await first.json();
  assert.equal(typeof saved.revision, "string"); assert.deepEqual(saved.composition, document());
  assert.deepEqual(await (await handleRequest(request("/api/owner/composition", "GET", owner), env, db)).json(), saved);
  const publicView = await (await handleRequest(request("/api/items", "GET", await guest()), env, db)).json();
  assert.deepEqual(publicView.composition, document()); assert.equal("revision" in publicView, false);
  const changed = await handleRequest(request("/api/owner/composition", "POST", owner, { revision: saved.revision, composition: document(140) }), env, db);
  const second = await changed.json();
  assert.equal(changed.status, 200); assert.notEqual(second.revision, saved.revision);
  const stale = await handleRequest(request("/api/owner/composition", "POST", owner, { revision: saved.revision, composition: empty }), env, db);
  assert.equal(stale.status, 409); assert.equal((await stale.json()).code, "COMPOSITION_CONFLICT");
  assert.deepEqual(JSON.parse(state.settings.get("composition_v1")!), second);
  const reset = await handleRequest(request("/api/owner/composition", "POST", owner, { revision: second.revision, composition: empty }), env, db);
  assert.equal(reset.status, 200); assert.deepEqual((await reset.json()).composition, empty);
  assert.equal(state.settings.get("guest_access_generation"), "1"); assert.equal(state.settings.size, 2);
  assert.equal(state.catalogMutations, 0);
});

test("guest projection removes archived and absent IDs from every canvas while the owner retains the full document", async () => {
  const savedDocument = document();
  const placement = savedDocument.sections.beauty.desktop.items["fixture-one"];
  const layout = { width: 400, height: 500, items: { "fixture-one": placement, "fixture-archived": placement, "fixture-absent": placement } };
  const composition = { version: 1, sections: { beauty: { desktop: layout, mobile: structuredClone(layout) }, inspiration: { mobile: structuredClone(layout) }, home: { desktop: { width: 400, height: 500, items: { "fixture-absent": placement } } } } };
  const envelope = { revision: "fixture-revision", composition };
  const raw = JSON.stringify(envelope);
  const { db, state } = fakeDb(raw);
  state.catalogRows.push({ ...activeItem, id: "fixture-archived", lifecycle: "received" });
  const response = await handleRequest(request("/api/items", "GET", await guest()), env, db);
  assert.equal(response.status, 200);
  const guestView = await response.json();
  assert.deepEqual(guestView.items.map((item: { id: string }) => item.id), ["fixture-one"]);
  for (const [section, layouts] of Object.entries(guestView.composition.sections) as [string, Record<string, { width: number; height: number; items: Record<string, unknown> }> ][]) {
    for (const layout of Object.values(layouts)) {
      assert.deepEqual(Object.keys(layout.items), section === "home" ? [] : ["fixture-one"]);
      assert.equal(layout.width, 400); assert.equal(layout.height, 500);
      if (section !== "home") assert.deepEqual(layout.items["fixture-one"], placement);
    }
  }
  const ownerDocument = await (await handleRequest(request("/api/owner/composition", "GET", owner), env, db)).json();
  assert.deepEqual(ownerDocument, envelope);
  const ownerView = await (await handleRequest(request("/api/items", "GET", owner), env, db)).json();
  assert.equal(ownerView.ownerPrivacy, true); assert.deepEqual(ownerView.composition, composition);
  assert.equal(state.settings.get("composition_v1"), raw);
  assert.equal(state.writes, 0); assert.equal(state.catalogMutations, 0);
});

test("simultaneous initial inserts and CAS updates preserve the first saved document", async () => {
  for (const initial of [null, JSON.stringify({ revision: "fixture-old", composition: document() })]) {
    const { db, state } = fakeDb(initial, twoReaders());
    const revision = initial === null ? null : "fixture-old";
    const responses = await Promise.all([120, 140].map(x => handleRequest(request("/api/owner/composition", "POST", owner, { revision, composition: document(x) }), env, db)));
    assert.deepEqual(responses.map(value => value.status).sort(), [200, 409]);
    const winner = await responses.find(value => value.status === 200)!.json();
    assert.deepEqual(JSON.parse(state.settings.get("composition_v1")!), winner);
    assert.equal(state.writes, 1);
  }
});

test("same-second sequential saves advance the CAS timestamp and concurrent saves cannot overwrite", async context => {
  context.mock.method(Date, "now", () => 2_000_000);
  const { db, state } = fakeDb(JSON.stringify({ revision: "fixture-old", composition: document() }), undefined, 2000);
  const save = (revision: string, x: number) => handleRequest(request("/api/owner/composition", "POST", owner, { revision, composition: document(x) }), env, db);
  const first = await save("fixture-old", 120);
  assert.equal(first.status, 200);
  const firstEnvelope = await first.json();
  assert.equal(state.timestamps.get("composition_v1"), 2001);
  const second = await save(firstEnvelope.revision, 130);
  assert.equal(second.status, 200);
  const secondEnvelope = await second.json();
  assert.equal(state.timestamps.get("composition_v1"), 2002);
  state.barrier = twoReaders();
  const competing = await Promise.all([save(secondEnvelope.revision, 140), save(secondEnvelope.revision, 150)]);
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
  const winner = await competing.find(response => response.status === 200)!.json();
  assert.deepEqual(JSON.parse(state.settings.get("composition_v1")!), winner);
  assert.equal(state.timestamps.get("composition_v1"), 2003);
  assert.equal(state.writes, 3);
});

test("invalid composition and corrupt persisted data never overwrite settings", async () => {
  const initial = JSON.stringify({ revision: "fixture-old", composition: document() });
  for (const composition of [null, { version: 2, sections: {} }, document(-20), { version: 1, sections: { unknown: {} } }]) {
    const { db, state } = fakeDb(initial);
    const response = await handleRequest(request("/api/owner/composition", "POST", owner, { revision: "fixture-old", composition }), env, db);
    assert.equal(response.status, 400); assert.equal(state.settings.get("composition_v1"), initial); assert.equal(state.writes, 0);
  }
  const corrupt = fakeDb("not-json");
  const response = await handleRequest(request("/api/owner/composition", "POST", owner, { revision: null, composition: empty }), env, corrupt.db);
  assert.equal(response.status, 503); assert.equal(corrupt.state.settings.get("composition_v1"), "not-json");
});

test("only composition gets the bounded 256 KiB body allowance", async () => {
  const { db, state } = fakeDb();
  const body = JSON.stringify({ revision: null, composition: empty });
  const padded = body + " ".repeat(70000);
  const make = (path: string, text: string) => new Request(`https://fixture.example${path}`, { method: "POST", headers: { Origin: "https://example.github.io", ...owner, "Content-Type": "application/json" }, body: text });
  assert.equal((await handleRequest(make("/api/owner/composition", padded), env, db)).status, 200);
  assert.equal((await handleRequest(make("/api/owner/items", padded), env, db)).status, 413);
  const before = state.settings.get("composition_v1");
  assert.equal((await handleRequest(make("/api/owner/composition", body + " ".repeat(256 * 1024)), env, db)).status, 413);
  assert.equal(state.settings.get("composition_v1"), before);
});
