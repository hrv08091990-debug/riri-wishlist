import type { WishItem } from "./wish-item";

export type ConfirmedReservationAction = "purchased" | "cancel";

function reservationState(desired: number, reserved: number, purchased: number): "available" | "partial" | "reserved" | "purchased" {
  return purchased >= desired ? "purchased" : reserved >= desired ? "reserved" : reserved > 0 ? "partial" : "available";
}

/** A successful write remains visibly reserved if the subsequent read fails. */
export function applyConfirmedReservation(item: WishItem, quantity: number): WishItem {
  const previous = item.availability;
  const desired = Math.max(1, previous?.desired ?? item.desiredQuantity ?? 1);
  const reserved = Math.min(desired, Math.max(0, previous?.reserved ?? 0) + Math.max(1, quantity));
  const purchased = Math.max(0, previous?.purchased ?? 0);
  const remaining = Math.max(0, desired - reserved);
  const state = reservationState(desired, reserved, purchased);
  return {
    ...item,
    isMine: true,
    reservationState: state,
    availability: { desired, reserved, purchased, remaining, state, isMine: true, mineStatus: "reserved" },
  };
}

/** Mark only the guest's confirmed action. The DELETE response has no quantity,
 * so catalogue aggregates remain unchanged until an exact server read arrives. */
export function applyConfirmedReservationAction(item: WishItem, action: ConfirmedReservationAction): WishItem {
  const previous = item.availability;
  return {
    ...item,
    isMine: action !== "cancel",
    availabilityPending: true,
    availability: previous ? { ...previous, isMine: action !== "cancel", mineStatus: action === "cancel" ? null : "purchased" } : undefined,
  };
}
