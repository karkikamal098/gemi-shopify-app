import { describe, expect, it } from "vitest";

import {
  budget,
  formatResetDate,
  modelIntervalDays,
  nearLimit,
  nextReset,
  periodStart,
} from "./budget";

describe("monthly budgets", () => {
  const now = new Date("2026-12-23T15:00:00Z");

  it("start on the 1st and reset on the 1st of next month", () => {
    expect(periodStart(now).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(nextReset(now).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(formatResetDate(nextReset(now))).toBe("January 1");
  });

  it("spread model-only checks so the budget lasts the month", () => {
    expect(modelIntervalDays(10, 100)).toBe(3);
    expect(modelIntervalDays(25, 250)).toBe(3);
    expect(modelIntervalDays(100, 1000)).toBe(3);
    expect(modelIntervalDays(5, 250)).toBe(1);
    expect(modelIntervalDays(0, 100)).toBe(Infinity);
    expect(modelIntervalDays(5, 0)).toBe(Infinity);
  });

  it("warn at 80%", () => {
    expect(nearLimit(7, 10)).toBe(false);
    expect(nearLimit(8, 10)).toBe(true);
    expect(nearLimit(0, 0)).toBe(false);
    expect(budget(12, 10).remaining).toBe(0);
  });
});
