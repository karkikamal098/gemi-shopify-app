import { describe, expect, it } from "vitest";
import { remainingTrialDays } from "../trial";

const day = 24 * 60 * 60 * 1000;
const start = new Date("2026-12-01T10:00:00Z");

describe("remainingTrialDays", () => {
  it("gives the full trial to a store that never trialled", () => {
    expect(remainingTrialDays(null, new Date(), 7)).toBe(7);
  });

  it("counts down from the first trial start", () => {
    expect(
      remainingTrialDays(start, new Date(start.getTime() + 2 * day + 1000), 7),
    ).toBe(5);
  });

  it("never resets after reinstall: a used-up trial stays at zero", () => {
    expect(
      remainingTrialDays(start, new Date(start.getTime() + 30 * day), 7),
    ).toBe(0);
  });

  it("treats a start date in the future (clock skew) as a full trial", () => {
    expect(remainingTrialDays(new Date(start.getTime() + day), start, 7)).toBe(
      7,
    );
  });
});
