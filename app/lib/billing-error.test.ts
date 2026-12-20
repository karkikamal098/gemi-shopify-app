import { describe, expect, it } from "vitest";
import { describeBillingError } from "./billing-error";

describe("describeBillingError", () => {
  it("explains the public distribution problem", () => {
    const p = describeBillingError({
      message: "Error while billing the store",
      errorData: [
        {
          field: null,
          message:
            "Apps without a public distribution cannot use the Billing API",
        },
      ],
    });
    expect(p.detail).toContain("public distribution");
    expect(p.setupHint).toContain("Distribution");
  });

  it("handles errors with no data", () => {
    const p = describeBillingError(new Error("boom"));
    expect(p.detail).toBeNull();
    expect(p.setupHint).toBeNull();
  });
});
