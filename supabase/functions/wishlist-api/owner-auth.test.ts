import test from "node:test";
import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { handleRequest, type RuntimeEnv } from "./index.ts";
import { sha256, signToken, verifyToken } from "./_shared/security.ts";

const env: RuntimeEnv = {
  ALLOWED_ORIGINS: "https://example.github.io", OWNER_EMAIL: "owner@example.test",
  GUEST_ACCESS_CODE: "fixture-access-code", WISHLIST_SESSION_SECRET: "fixture-owner-hmac-key-not-for-deployment",
};
const fixturePassword = "fixture-owner-password-not-for-deployment";
const ownerSeconds = 7 * 24 * 3600;
function configuration(password = fixturePassword) {
  const salt = Buffer.from("fixture-salt-16b").toString("base64url");
  return {
    version: 1, salt, iterations: 600000,
    hash: pbkdf2Sync(password, Buffer.from(salt, "base64url"), 600000, 32, "sha256").toString("base64url"),
    generation: "fixture-owner-generation",
  };
}
const configured = configuration();
function fakeDb(options: { absent?: boolean; raw?: unknown; ipCount?: unknown; globalCount?: unknown; rpcError?: boolean; settingsError?: boolean; verifiedEmail?: boolean } = {}) {
  const settings = new Map<string, unknown>();
  if (!options.absent) settings.set("owner_password_v1", "raw" in options ? options.raw : JSON.stringify(configured));
  const state = { authCalls: 0, readKeys: [] as string[], calls: [] as { name: string; args: Record<string, unknown> }[], settings };
  const db = {
    from(table: string) {
      assert.equal(table, "wishlist_settings");
      let key = "";
      const query = {
        select() { return query; },
        eq(field: string, value: string) { assert.equal(field, "key"); key = value; return query; },
        maybeSingle() {
          state.readKeys.push(key);
          return Promise.resolve({ data: settings.has(key) ? { value: settings.get(key) } : null, error: options.settingsError ? { code: "fixture" } : null });
        },
      };
      return query;
    },
    auth: { getUser() {
      state.authCalls++;
      return Promise.resolve({ data: { user: options.verifiedEmail ? { email: "owner@example.test", email_confirmed_at: "2026-01-01", user_metadata: { full_name: "Fixture" } } : null }, error: null });
    } },
    rpc(name: string, args: Record<string, unknown>) {
      state.calls.push({ name, args });
      if (name === "wishlist_public_items") return Promise.resolve({ data: [], error: null });
      assert.equal(name, "wishlist_access_attempt");
      const count = String(args.p_bucket).startsWith("owner:global:") ? options.globalCount : options.ipCount;
      return Promise.resolve({ data: count === undefined ? 1 : count, error: options.rpcError ? { code: "fixture" } : null });
    },
  };
  return { db: db as never, state };
}
function request(path: string, method = "GET", token?: string, value?: unknown) {
  return new Request(`https://project.example.test/functions/v1/wishlist-api${path}`, {
    method,
    headers: {
      Origin: "https://example.github.io", "x-forwarded-for": "203.0.113.8, 198.51.100.1",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(value === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
}
function login(value: unknown = { password: fixturePassword }) { return request("/api/owner/login", "POST", undefined, value); }
async function token(overrides: Record<string, unknown> = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return signToken({ v: 1, purpose: "owner", aud: "private-wishlist", generation: configured.generation, iat, exp: iat + ownerSeconds, ...overrides }, env.WISHLIST_SESSION_SECRET!);
}

test("password login issues a seven-day owner capability without email or Auth dependency", async () => {
  const { db, state } = fakeDb({ ipCount: 8, globalCount: 80 });
  const noEmailEnv = { ...env, OWNER_EMAIL: undefined }, before = Math.floor(Date.now() / 1000);
  const response = await handleRequest(login(), noEmailEnv, db), result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(result).sort(), ["expiresAt", "owner", "ownerToken"]);
  assert.deepEqual(result.owner, { displayName: "Riri" });
  assert.match(response.headers.get("Cache-Control")!, /no-store/u);
  assert.equal(response.headers.has("Set-Cookie"), false);
  const claims = await verifyToken(result.ownerToken, env.WISHLIST_SESSION_SECRET!);
  assert.ok(claims);
  assert.equal(claims.v, 1); assert.equal(claims.purpose, "owner"); assert.equal(claims.aud, "private-wishlist");
  assert.equal(claims.generation, configured.generation);
  assert.equal(claims.exp, result.expiresAt); assert.equal(Number(claims.exp) - Number(claims.iat), ownerSeconds);
  assert.ok(Number(claims.iat) >= before && Number(claims.iat) <= Math.floor(Date.now() / 1000));
  const session = await handleRequest(request("/api/owner/session", "GET", result.ownerToken), noEmailEnv, db);
  assert.equal(session.status, 200);
  assert.deepEqual(await session.json(), { owner: { email: "", displayName: "Riri" } });
  assert.equal(state.authCalls, 0);
});

test("wrong password never returns a token or falls back to a verified email", async () => {
  const { db, state } = fakeDb({ verifiedEmail: true });
  const response = await handleRequest(login({ password: "wrong-fixture-password" }), env, db), result = await response.json();
  assert.equal(response.status, 401); assert.equal(result.code, "OWNER_PASSWORD_INVALID");
  assert.equal("ownerToken" in result, false); assert.equal(state.authCalls, 0);
  assert.equal(JSON.stringify(result).includes("wrong-fixture-password"), false);
});

test("password verification preserves significant spaces", async () => {
  const password = ` ${fixturePassword} `;
  const { db } = fakeDb({ raw: JSON.stringify(configuration(password)) });
  assert.equal((await handleRequest(login({ password }), env, db)).status, 200);
  assert.equal((await handleRequest(login({ password: password.trim() }), env, db)).status, 401);
});

test("owner rate limits use isolated hashed-IP and global fifteen-minute buckets", async () => {
  for (const counts of [{ ipCount: 9, globalCount: 1 }, { ipCount: 1, globalCount: 81 }]) {
    const { db, state } = fakeDb(counts), response = await handleRequest(login(), env, db);
    assert.equal(response.status, 429); assert.equal((await response.json()).code, "RATE_LIMITED");
    assert.equal(state.readKeys.length, 0);
    assert.equal(state.calls.length, 2);
    const window = Number(state.calls[0].args.p_window);
    assert.equal(window % 900, 0);
    assert.equal(state.calls[0].args.p_bucket, `owner:${await sha256("203.0.113.8")}:${window}`);
    assert.equal(state.calls[1].args.p_bucket, `owner:global:${window}`);
    assert.equal(state.calls[1].args.p_window, window);
    assert.equal(JSON.stringify(state.calls).includes("203.0.113.8"), false);
  }
});

test("failed or malformed rate counters and settings reads fail closed", async () => {
  for (const options of [{ rpcError: true }, { ipCount: null }, { ipCount: -1 }, { globalCount: 1.5 }, { settingsError: true }]) {
    const { db, state } = fakeDb(options), response = await handleRequest(login(), env, db);
    assert.equal(response.status, 503); assert.equal((await response.json()).code, "DATABASE_ERROR");
    assert.equal(state.authCalls, 0);
  }
});

test("missing password configuration leaves only the explicit migration email fallback", async () => {
  const { db, state } = fakeDb({ absent: true, verifiedEmail: true });
  const response = await handleRequest(login(), env, db);
  assert.equal(response.status, 503); assert.equal((await response.json()).code, "OWNER_LOGIN_UNAVAILABLE");
  assert.equal(state.authCalls, 0);
  assert.equal((await handleRequest(request("/api/owner/session", "GET", "fixture.verified.email-jwt"), env, db)).status, 200);
  assert.equal(state.authCalls, 1);
});

test("every existing malformed setting disables email login and password login", async () => {
  const badValues = [
    null, undefined, {}, "", "{", "null", "[]", "{}",
    ...[
      { version: 2 }, { generation: "" }, { generation: "bad generation" }, { generation: null },
      { salt: "AA" }, { salt: configured.salt + "=" }, { hash: "AA" }, { hash: configured.hash + "=" },
      { iterations: 99999 }, { iterations: 1000001 }, { iterations: 600000.5 }, { iterations: "600000" },
    ].map(patch => JSON.stringify({ ...configured, ...patch })),
  ];
  for (const raw of badValues) {
    const { db, state } = fakeDb({ raw, verifiedEmail: true });
    const loginResponse = await handleRequest(login(), env, db);
    assert.equal(loginResponse.status, 503); assert.equal((await loginResponse.json()).code, "OWNER_LOGIN_UNAVAILABLE");
    const session = await handleRequest(request("/api/owner/session", "GET", "fixture.verified.email-jwt"), env, db);
    assert.equal(session.status, 403); assert.equal((await session.json()).code, "OWNER_REQUIRED");
    assert.equal(state.authCalls, 0);
  }
});

test("invalid password inputs are rejected without attempting cryptography or authentication", async () => {
  for (const value of [{}, { password: "" }, { password: null }, { password: 42 }, { password: {} }, { password: "x".repeat(1025) }, [], null]) {
    const { db, state } = fakeDb(), response = await handleRequest(login(value), env, db);
    assert.equal(response.status, 400);
    assert.equal(state.calls.length, 0); assert.equal(state.readKeys.length, 0); assert.equal(state.authCalls, 0);
  }
});

test("owner capabilities reject expiry, revocation, altered claims and extended lifetimes", async () => {
  const iat = Math.floor(Date.now() / 1000);
  const invalid = [
    { exp: iat - 1 }, { generation: "revoked-generation" }, { generation: undefined },
    { purpose: "access" }, { purpose: "guest" }, { aud: "other-app" }, { v: 2 },
    { iat: undefined }, { iat: iat + 120 }, { iat: -1 }, { exp: iat + ownerSeconds + 1 },
  ];
  for (const claims of invalid) {
    const { db, state } = fakeDb({ verifiedEmail: true });
    const response = await handleRequest(request("/api/owner/session", "GET", await token(claims)), env, db);
    assert.equal(response.status, 403); assert.equal((await response.json()).code, "OWNER_REQUIRED");
    assert.equal(state.authCalls, 0);
  }
  const { db, state } = fakeDb();
  const bearer = await token();
  assert.equal((await handleRequest(request("/api/owner/session", "GET", bearer), env, db)).status, 200);
  state.settings.set("owner_password_v1", JSON.stringify({ ...configured, generation: "rotated-generation" }));
  assert.equal((await handleRequest(request("/api/owner/session", "GET", bearer), env, db)).status, 403);
  const tampered = `${bearer.slice(0, -4)}AAAA`;
  assert.equal((await handleRequest(request("/api/owner/session", "GET", tampered), env, db)).status, 403);
});

test("configured password disables verified email JWTs and browser identity headers", async () => {
  const { db, state } = fakeDb({ verifiedEmail: true });
  const response = await handleRequest(request("/api/owner/session", "GET", "fixture.verified.email-jwt"), env, db);
  assert.equal(response.status, 403); assert.equal(state.authCalls, 0);
  const spoofed = request("/api/owner/session");
  spoofed.headers.set("oai-authenticated-user-email", "owner@example.test");
  assert.equal((await handleRequest(spoofed, env, db)).status, 403);
});

test("guest code still unlocks the catalog but never owner routes", async () => {
  const { db, state } = fakeDb({ verifiedEmail: true });
  const entered = await handleRequest(request("/api/access", "POST", undefined, { code: env.GUEST_ACCESS_CODE }), env, db);
  assert.equal(entered.status, 200);
  const { accessToken, guestToken } = await entered.json();
  const catalog = await handleRequest(request("/api/items", "GET", accessToken), env, db);
  assert.equal(catalog.status, 200); assert.equal((await catalog.json()).ownerPrivacy, false);
  for (const bearer of [accessToken, guestToken]) assert.equal((await handleRequest(request("/api/owner/session", "GET", bearer), env, db)).status, 403);
  assert.equal(state.authCalls, 0);
});

test("project capabilities never fall through to the legacy email verifier", async () => {
  const { db, state } = fakeDb({ absent: true, verifiedEmail: true });
  for (const bearer of [await token(), await token({ purpose: "guest" }), "invalid.signature"]) {
    assert.equal((await handleRequest(request("/api/owner/session", "GET", bearer), env, db)).status, 403);
  }
  assert.equal(state.authCalls, 0);
});
