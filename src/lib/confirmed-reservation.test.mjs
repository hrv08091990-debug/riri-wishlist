import assert from "node:assert/strict";
import test from "node:test";
import { applyConfirmedReservation, applyConfirmedReservationAction } from "./confirmed-reservation.ts";

test("successful booking remains owned even if catalogue refresh fails", () => {
  const item = { id: "wish", availability: { desired: 1, reserved: 0, purchased: 0, remaining: 1, state: "available", isMine: false, mineStatus: null } };
  const updated = applyConfirmedReservation(item, 1);
  assert.equal(updated.availability.state, "reserved");
  assert.equal(updated.availability.isMine, true);
  assert.equal(updated.availability.mineStatus, "reserved");
  assert.equal(item.availability.isMine, false);
});

test("a partial quantity stays visibly owned without overstating the remaining count", () => {
  const item = { id: "wish", availability: { desired: 4, reserved: 1, purchased: 0, remaining: 3, state: "partial", isMine: false, mineStatus: null } };
  const updated = applyConfirmedReservation(item, 2);
  assert.equal(updated.availability.reserved, 3);
  assert.equal(updated.availability.remaining, 1);
  assert.equal(updated.availability.state, "partial");
  assert.equal(updated.availability.isMine, true);
});

test("confirmed purchase marks this guest without inventing catalogue aggregates", () => {
  const item = { id: "wish", availability: { desired: 3, reserved: 2, purchased: 0, remaining: 1, state: "partial", isMine: true, mineStatus: "reserved" } };
  const updated = applyConfirmedReservationAction(item, "purchased");
  assert.equal(updated.availability.mineStatus, "purchased");
  assert.equal(updated.availability.isMine, true);
  assert.equal(updated.availability.purchased, 0);
  assert.equal(updated.availability.reserved, 2);
  assert.equal(updated.availabilityPending, true);
});

test("confirmed cancellation of a multi-unit booking does not guess the released quantity", () => {
  const item = { id: "wish", availability: { desired: 4, reserved: 4, purchased: 2, remaining: 0, state: "reserved", isMine: true, mineStatus: "purchased" } };
  const updated = applyConfirmedReservationAction(item, "cancel");
  assert.equal(updated.availability.isMine, false);
  assert.equal(updated.availability.mineStatus, null);
  assert.equal(updated.availability.reserved, 4);
  assert.equal(updated.availability.purchased, 2);
  assert.equal(updated.availability.remaining, 0);
  assert.equal(updated.availabilityPending, true);
  assert.equal(item.availability.isMine, true);
});
