import { describe, expect, it } from "vitest";
import { waitMsForCost } from "../throttle";

describe("waitMsForCost", () => {
  it("runs immediately when the bucket has enough points", () => {
    expect(
      waitMsForCost(
        { maximumAvailable: 2000, currentlyAvailable: 500, restoreRate: 100 },
        100,
      ),
    ).toBe(0);
  });

  it("waits for the missing points at the store's restore rate", () => {
    // 300 points missing at 100/s = 3 s (+100 ms margin)
    expect(
      waitMsForCost(
        { maximumAvailable: 2000, currentlyAvailable: 50, restoreRate: 100 },
        350,
      ),
    ).toBe(3100);
  });

  it("waits less on Plus stores with a faster restore rate", () => {
    expect(
      waitMsForCost(
        { maximumAvailable: 10000, currentlyAvailable: 0, restoreRate: 1000 },
        500,
      ),
    ).toBe(600);
  });
});
