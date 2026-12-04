import test from "node:test";
import assert from "node:assert/strict";
import { createStoredAccessCode, verifyAccessCode, randomToken, sha256, constantTimeEqual, signToken, verifyToken, encryptEmail, decryptEmail } from "./security.ts";
const fixtureSecret = "fixture-only-secret-not-for-deployment";

test("tokens validate Unicode, signature, expiry, format and separate keys", async () => {
  const claims = { purpose: "access", text: "Кириллица", exp: Math.floor(Date.now() / 1000) + 60 };
  const token = await signToken(claims, fixtureSecret);
  assert.deepEqual(await verifyToken(token, fixtureSecret), claims);
  assert.equal(await verifyToken(token + "x", fixtureSecret), null);
  assert.equal(await verifyToken(token, "other-fixture-key"), null);
  assert.equal(await verifyToken("invalid", fixtureSecret), null);
  assert.equal(await verifyToken(await signToken({ exp: 1 }, fixtureSecret), fixtureSecret), null);
});
test("access hashes are salted and corrupt stored hashes fail closed", async () => {
  const a = await createStoredAccessCode("fixture-code"), b = await createStoredAccessCode("fixture-code");
  assert.notEqual(a.salt, b.salt);
  assert.equal(await verifyAccessCode("fixture-code", JSON.stringify(a), "other"), true);
  assert.equal(await verifyAccessCode("wrong", JSON.stringify(a), "wrong"), false);
  assert.equal(await verifyAccessCode("fallback", "corrupt", "fallback"), false);
  assert.equal(await verifyAccessCode("fixture-code", null, "fixture-code"), true);
});
test("email encryption uses fresh authenticated IVs and normalizes email", async () => {
  const a = await encryptEmail(" PERSON@EXAMPLE.TEST ", fixtureSecret), b = await encryptEmail("person@example.test", fixtureSecret);
  assert.notEqual(a.iv, b.iv);
  assert.equal(await decryptEmail(a.cipher, a.iv, fixtureSecret), "person@example.test");
  assert.equal(await decryptEmail(a.cipher, a.iv, "other-fixture-key"), null);
  assert.equal(await decryptEmail(a.cipher + "x", a.iv, fixtureSecret), null);
});
test("random tokens, hashes and equality handle base64url and different lengths", async () => {
  assert.match(randomToken(), /^[A-Za-z0-9_-]{43}$/u);
  assert.notEqual(randomToken(), randomToken());
  assert.equal((await sha256("fixture")).length, 43);
  assert.equal(constantTimeEqual("same", "same"), true);
  assert.equal(constantTimeEqual("same", "same-but-longer"), false);
});
