import { describe, expect, it } from "vitest";
import {
  FAILING_SQL,
  PRODUCT_CHECKS,
  STORE_MAX_POINTS,
  catalogScore,
  overallScore,
  storeIssues,
} from "../readiness/checks";

const cleanStore = {
  passwordProtected: false,
  blockedAiBots: [],
  robotsReachable: true,
  llmsTxtReachable: true,
  agentsMdReachable: true,
  schemaEmbedEnabled: true,
  themeProductSchema: false,
};

describe("readiness rules", () => {
  it("product check weights add up to 100, and every check has SQL", () => {
    expect(PRODUCT_CHECKS.reduce((s, c) => s + c.weight, 0)).toBe(100);
    for (const c of PRODUCT_CHECKS) expect(FAILING_SQL[c.key]).toBeTruthy();
  });

  it("store issue weights add up to STORE_MAX_POINTS", () => {
    const all = storeIssues({
      ...cleanStore,
      passwordProtected: true,
      blockedAiBots: ["GPTBot"],
      schemaEmbedEnabled: false,
      llmsTxtReachable: false,
      agentsMdReachable: false,
    });
    expect(all.reduce((s, i) => s + i.weight, 0)).toBe(STORE_MAX_POINTS);
    expect(all[0].key).toBe("password");
  });

  it("unknown store results (null) count as passing", () => {
    expect(
      storeIssues({
        ...cleanStore,
        schemaEmbedEnabled: null,
        llmsTxtReachable: null,
      }),
    ).toEqual([]);
  });

  it("scores a perfect catalog at 100 and an empty store as store-only", () => {
    expect(catalogScore({}, 10)).toBe(100);
    expect(catalogScore({}, 0)).toBeNull();
    expect(overallScore(100, 0)).toBe(100);
    expect(overallScore(null, 0)).toBe(100);
  });

  it("weights failures by how many products have them", () => {
    // Half the products miss a 20-point check: average loses 10.
    expect(catalogScore({ "short-description": 5 }, 10)).toBe(90);
    // 60% catalog (90) + 40% store with the 10-point embed missing.
    expect(overallScore(90, 10)).toBe(
      Math.round(0.6 * 90 + 0.4 * ((100 * 45) / 55)),
    );
  });
});
