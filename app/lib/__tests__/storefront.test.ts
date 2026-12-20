import { describe, expect, it } from "vitest";
import { embedEnabledIn, themeHasProductSchema } from "../readiness/storefront";
import { groupByHost, indexNowKeyUrl } from "../indexnow";

describe("theme checks", () => {
  it("finds Gemi's embed only when it is enabled", () => {
    const on = {
      current: {
        blocks: {
          a: {
            type: "shopify://apps/gemi/blocks/gemi-schema/123",
            disabled: false,
          },
        },
      },
    };
    const off = {
      current: {
        blocks: {
          a: {
            type: "shopify://apps/gemi/blocks/gemi-schema/123",
            disabled: true,
          },
        },
      },
    };
    const other = {
      current: {
        blocks: { a: { type: "shopify://apps/reviews/blocks/stars/9" } },
      },
    };
    expect(embedEnabledIn(on)).toBe(true);
    expect(embedEnabledIn(off)).toBe(false);
    expect(embedEnabledIn(other)).toBe(false);
    expect(embedEnabledIn({ current: {} })).toBe(false);
  });

  it("detects the theme's own Product schema but not Gemi's", () => {
    const theme =
      '<script type="application/ld+json">{"@type": "Product","name":"x"}</script>';
    const gemi =
      '<script type="application/ld+json" data-gemi="product">{"@type":"Product"}</script>';
    expect(themeHasProductSchema(theme)).toBe(true);
    expect(themeHasProductSchema(gemi)).toBe(false);
    expect(themeHasProductSchema("<html></html>")).toBe(false);
  });
});

describe("IndexNow", () => {
  it("builds the key URL on the app proxy path", () => {
    expect(indexNowKeyUrl("shop.com", "abc123ef")).toBe(
      "https://shop.com/apps/gemi/indexnow/abc123ef.txt",
    );
  });

  it("groups URLs by host and drops invalid ones", () => {
    const groups = groupByHost([
      "https://a.com/products/x",
      "https://b.com/products/y",
      "https://a.com/products/z",
      "not a url",
    ]);
    expect(groups.get("a.com")).toHaveLength(2);
    expect(groups.get("b.com")).toHaveLength(1);
    expect(groups.size).toBe(2);
  });
});
