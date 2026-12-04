import assert from "node:assert/strict";
import test from "node:test";
import { createOwnerSessionStore, OWNER_AUTH_EVENT, OWNER_MODE_KEY, OWNER_SESSION_KEY } from "./owner-session.ts";

function harness(initial = {}) {
  const values = new Map(Object.entries(initial));
  const writes = [];
  const events = new EventTarget();
  let time = 1700000000000, nextTimer = 0;
  const timers = new Map();
  const failures = { read: false, write: false, remove: false, recordWrite: false };
  const storage = {
    getItem(key) { if (failures.read) throw new Error("fixture read denied"); return values.get(key) ?? null; },
    setItem(key, value) { if (failures.write || failures.recordWrite && key === OWNER_SESSION_KEY) throw new Error("fixture write denied"); writes.push(["set", key]); values.set(key, value); },
    removeItem(key) { if (failures.remove) throw new Error("fixture remove denied"); writes.push(["remove", key]); values.delete(key); },
  };
  const deps = { storage, events, now: () => time, setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, at: time + delay }); return id; }, clearTimeout(id) { timers.delete(id); } };
  return {
    store: createOwnerSessionStore(deps), deps, values, writes, events, failures, timers,
    expires: seconds => Math.floor(time / 1000) + seconds,
    advance(milliseconds) { time += milliseconds; for (const [id, timer] of [...timers]) if (timer.at <= time) { timers.delete(id); timer.callback(); } },
    storageEvent(key) { const event = new Event("storage"); Object.defineProperty(event, "key", { value: key }); events.dispatchEvent(event); },
  };
}

test("owner session uses separate atomic storage and no password or guest key", () => {
  const h = harness({ "riri-wishlist.guest-access.v1": "fixture-guest-access", "riri-wishlist.guest-identity.v1": "fixture-guest-id" });
  assert.equal(h.store.getOwnerAuth().status, "guest");
  const expiry = h.expires(7 * 86400);
  h.store.saveOwnerSession("fixture.owner-a", expiry);
  assert.deepEqual(h.store.getOwnerAuth(), { status: "authenticated", token: "fixture.owner-a", expiresAt: expiry });
  assert.deepEqual(JSON.parse(h.values.get(OWNER_SESSION_KEY)), { version: 1, token: "fixture.owner-a", expiresAt: expiry });
  assert.equal(h.values.get(OWNER_MODE_KEY), "1");
  assert.ok(h.writes.filter(([action]) => action === "set").every(([, key]) => [OWNER_MODE_KEY, OWNER_SESSION_KEY].includes(key)));
  assert.equal(h.values.get("riri-wishlist.guest-access.v1"), "fixture-guest-access");
});

test("expiry locks on reads and through the subscription timer without guest fallback", () => {
  const h = harness(), states = [];
  h.store.saveOwnerSession("fixture.owner-a", h.expires(10));
  const unsubscribe = h.store.subscribeOwnerAuth(state => states.push(state.status));
  h.advance(10000);
  assert.equal(h.store.getOwnerAuth().status, "locked");
  assert.deepEqual(states, ["authenticated", "locked"]);
  assert.equal(h.values.get(OWNER_MODE_KEY), "1");
  assert.equal(h.store.getOwnerAuth().token, null);
  unsubscribe();
  assert.equal(h.timers.size, 0);
});

test("authentication error locks while explicit logout alone returns to guest", () => {
  const h = harness();
  h.store.saveOwnerSession("fixture.owner-a", h.expires(100));
  h.store.invalidateOwnerSession("fixture.owner-a");
  assert.deepEqual(h.store.getOwnerAuth(), { status: "locked", token: null, expiresAt: null });
  assert.equal(h.values.has(OWNER_SESSION_KEY), false);
  assert.equal(h.values.has(OWNER_MODE_KEY), true);
  h.store.clearOwnerSession();
  assert.deepEqual(h.store.getOwnerAuth(), { status: "guest", token: null, expiresAt: null });
  assert.equal(h.values.has(OWNER_MODE_KEY), false);
});

test("stale 401 neither erases a newer login nor relocks an explicit logout", () => {
  const h = harness();
  h.store.saveOwnerSession("fixture.owner-a", h.expires(100));
  h.store.saveOwnerSession("fixture.owner-b", h.expires(200));
  h.store.invalidateOwnerSession("fixture.owner-a");
  assert.equal(h.store.getOwnerAuth().token, "fixture.owner-b");
  h.store.clearOwnerSession();
  h.store.invalidateOwnerSession("fixture.owner-b");
  assert.equal(h.store.getOwnerAuth().status, "guest");
});

test("failed invalidation cannot reactivate the rejected token; a new cross-tab token can recover", () => {
  const h = harness();
  h.store.saveOwnerSession("fixture.owner-a", h.expires(100));
  h.failures.remove = true;
  h.store.invalidateOwnerSession("fixture.owner-a");
  assert.equal(h.store.getOwnerAuth().status, "locked");
  assert.equal(h.store.getOwnerAuth().token, null);
  assert.ok(h.values.has(OWNER_SESSION_KEY));
  h.failures.remove = false;
  h.values.set(OWNER_SESSION_KEY, JSON.stringify({ version: 1, token: "fixture.owner-b", expiresAt: h.expires(200) }));
  h.storageEvent(OWNER_SESSION_KEY);
  assert.equal(h.store.getOwnerAuth().token, "fixture.owner-b");
});

test("legacy exact keys are removed only after owner marker persistence", () => {
  const base = "riri-wishlist.owner-auth.v1";
  const h = harness({ [base]: "fixture-legacy-session", [base + "-code-verifier"]: "fixture-verifier", [base + "-user"]: "fixture-user", [base + "-unrelated"]: "keep" });
  assert.equal(h.store.getOwnerAuth().status, "locked");
  assert.deepEqual(h.writes[0], ["set", OWNER_MODE_KEY]);
  assert.equal(h.values.has(base), false);
  assert.equal(h.values.has(base + "-code-verifier"), false);
  assert.equal(h.values.has(base + "-user"), false);
  assert.equal(h.values.get(base + "-unrelated"), "keep");
  const denied = harness({ [base]: "fixture-legacy-session" });
  denied.failures.write = true;
  assert.equal(denied.store.getOwnerAuth().status, "locked");
  assert.equal(denied.values.has(base), true);
});

test("corrupt or expired records preserve owner mode instead of becoming guests", () => {
  for (const raw of ["bad JSON", "null", JSON.stringify({ version: 1, token: "fixture.owner", expiresAt: 123 }), JSON.stringify({ version: 1, token: "bad\nheader", expiresAt: 1700000100 })]) {
    const h = harness({ [OWNER_SESSION_KEY]: raw });
    assert.equal(h.store.getOwnerAuth().status, "locked");
    assert.equal(h.values.get(OWNER_MODE_KEY), "1");
  }
});

test("blocked storage fails closed and failed persistence is reported", () => {
  const h = harness();
  h.failures.read = true;
  assert.equal(h.store.getOwnerAuth().status, "locked");
  h.failures.read = false;
  assert.equal(h.store.getOwnerAuth().status, "locked");
  h.store.clearOwnerSession();
  assert.equal(h.store.getOwnerAuth().status, "guest");
  h.failures.recordWrite = true;
  assert.throws(() => h.store.saveOwnerSession("fixture.owner", h.expires(100)), /локальное хранилище/);
  assert.equal(h.store.getOwnerAuth().status, "locked");
  assert.equal(h.values.get(OWNER_MODE_KEY), "1");
  h.failures.recordWrite = false;
  h.store.saveOwnerSession("fixture.owner", h.expires(100));
  h.failures.remove = true;
  assert.throws(() => h.store.clearOwnerSession(), /Не удалось выйти/);
  assert.notEqual(h.store.getOwnerAuth().status, "guest");
});

test("same-tab event and cross-tab storage events update subscribers without token payloads", () => {
  const h = harness(), states = [], eventDetails = [];
  h.events.addEventListener(OWNER_AUTH_EVENT, event => eventDetails.push(event.detail));
  const unsubscribe = h.store.subscribeOwnerAuth(state => states.push(state.status));
  h.store.saveOwnerSession("fixture.owner-a", h.expires(100));
  h.values.delete(OWNER_SESSION_KEY);
  h.storageEvent(OWNER_SESSION_KEY);
  h.values.delete(OWNER_MODE_KEY);
  h.storageEvent(OWNER_MODE_KEY);
  assert.deepEqual(states, ["guest", "authenticated", "locked", "guest"]);
  assert.ok(eventDetails.every(detail => detail === undefined));
  const count = states.length;
  h.storageEvent("riri-wishlist.guest-access.v1");
  assert.equal(states.length, count);
  unsubscribe();
  h.store.saveOwnerSession("fixture.owner-b", h.expires(100));
  assert.equal(states.length, count);
});

test("two clients on one event target share transitions and only active subscriptions schedule timers", () => {
  const h = harness(), other = createOwnerSessionStore(h.deps), states = [];
  const unsubscribe = other.subscribeOwnerAuth(state => states.push(state.status));
  h.store.saveOwnerSession("fixture.owner-a", h.expires(60));
  h.store.invalidateOwnerSession("fixture.owner-a");
  h.store.clearOwnerSession();
  assert.deepEqual(states, ["guest", "authenticated", "locked", "guest"]);
  unsubscribe();
  assert.equal(h.timers.size, 0);
});

test("invalid login responses cannot be persisted", () => {
  const h = harness();
  for (const [token, expiry] of [["", h.expires(10)], ["fixture bad", h.expires(10)], ["fixture.owner", NaN], ["fixture.owner", h.expires(-1)], ["fixture.owner", h.expires(1) + .1]]) {
    assert.throws(() => h.store.saveOwnerSession(token, expiry), /недействительный сеанс/);
  }
  assert.equal(h.values.has(OWNER_SESSION_KEY), false);
});
