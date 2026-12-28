import { describe, expect, it } from "vitest";

import {
  addFeedIssues,
  emptyIssueReport,
  feedCsv,
  feedIssues,
  type FeedGroup,
} from "./feed";

const group = (over: Partial<FeedGroup["product"]> = {}): FeedGroup => ({
  product: {
    id: "gid://shopify/Product/1",
    legacyResourceId: "1",
    title: "Mug",
    description: "",
    vendor: null,
    productType: null,
    category: null,
    onlineStoreUrl: "https://s.example/products/mug",
    featuredMedia: null,
    rating: null,
    ratingCount: null,
    ...over,
  },
  variants: [],
  media: [],
});

describe("feed issues", () => {
  it("names why a product was left out", () => {
    expect(feedIssues(group(), { rows: [], skipped: "no image" })).toEqual([
      "no_image",
    ]);
  });

  it("flags missing fields on products in the feed", () => {
    const codes = feedIssues(group(), {
      rows: [{ availability: "out_of_stock" }],
      skipped: null,
    });
    expect(codes).toEqual([
      "no_category",
      "no_description",
      "no_sku",
      "out_of_stock",
    ]);
  });

  it("counts issues and keeps a few examples", () => {
    const report = emptyIssueReport();
    for (let i = 0; i < 12; i++) addFeedIssues(report, group(), ["no_sku"]);
    expect(report.counts.no_sku).toBe(12);
    expect(report.examples).toHaveLength(10);
  });
});

describe("feed CSV", () => {
  it("quotes commas, joins lists and blocks spreadsheet formulas", () => {
    const csv = feedCsv(
      [
        JSON.stringify({
          item_id: "1",
          title: "Mug, large",
          description: "=HYPERLINK()",
          additional_image_urls: ["a", "b"],
          variant_dict: { Size: "L" },
        }),
        "not json",
      ].join("\n"),
    );
    const [header, row] = csv.trim().split("\r\n");
    expect(header.startsWith("item_id,title,description")).toBe(true);
    expect(row).toContain('"Mug, large"');
    expect(row).toContain("'=HYPERLINK()");
    expect(row).toContain('"a,b"');
    expect(row).toContain('"{""Size"":""L""}"');
    expect(csv.trim().split("\r\n")).toHaveLength(2);
  });
});
