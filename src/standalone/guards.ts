import type { Policy } from "../implementation/schema.js";
// One representation serves both the interpreter's subject keys and the service's slot keys.
export function slotTime(slot: unknown): number {
  if (typeof slot !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(slot)) return NaN;
  const at = Date.parse(slot);
  return Number.isFinite(at) && new Date(at).toISOString() === slot.replace(/Z$/, ".000Z")
    ? at
    : NaN;
}
export const appointmentGuard: Policy["guard"] = (
  tool,
  input,
  _approved,
  _locked,
  { at, state },
) => {
  const slot = slotTime(input.slot);
  if (!Number.isFinite(slot) || slot <= at) return false;
  if (tool === "calendar_book") return state.booked !== true;
  return (
    tool === "calendar_cancel" &&
    state.booked === true &&
    state.customer === input.customer &&
    state.appointment === input.appointment
  );
};
export const maintenanceGuard: Policy["guard"] = (name, input, approved, locked) => {
  if (name === "plant_assign") return !locked && input.hazard === false;
  if (name === "inspect_asset") return !locked && typeof input.tick === "string";
  if (name === "plant_lock" || name === "safety_notify") return input.hazard === true;
  return input.hazard === true && locked && (name !== "cleared_dispatch" || approved);
};

export const libraryGuard: Policy["guard"] = (name, input) =>
  Number(input.stock) >= 0 && (name === "book_hold") === Number(input.stock) > 0;

export const reviewedGuards = Object.freeze({
  "calendar-owner-v2": appointmentGuard,
  "plant-lockout-v1": maintenanceGuard,
  "library-stock-v1": libraryGuard,
});
