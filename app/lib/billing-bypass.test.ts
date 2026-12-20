import { describe, expect, it } from "vitest";
import { billingBypassPlan } from "./billing-bypass";

describe("billingBypassPlan", () => {
  it("returns the plan in development", () => {
    expect(
      billingBypassPlan({ NODE_ENV: "development", BILLING_BYPASS: "Growth" }),
    ).toBe("Growth");
  });
  it("is always off in production", () => {
    expect(
      billingBypassPlan({ NODE_ENV: "production", BILLING_BYPASS: "Pro" }),
    ).toBeNull();
  });
  it("ignores unknown plan names", () => {
    expect(
      billingBypassPlan({ NODE_ENV: "development", BILLING_BYPASS: "Free" }),
    ).toBeNull();
    expect(billingBypassPlan({ NODE_ENV: "development" })).toBeNull();
  });
});
