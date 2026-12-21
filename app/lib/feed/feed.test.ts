import { describe, expect, it } from "vitest";
import {
  feedCountries,
  feedRows,
  formatPrice,
  groupFeedLines,
  parseRating,
  type FeedGroup,
  type FeedShop,
} from "./feed";

const shop: FeedShop = {
  name: "Kiln Store",
  url: "https://kiln.example",
  currencyCode: "USD",
  countryCode: "US",
  refundPolicyUrl: "https://kiln.example/policies/refund-policy",
};

function group(overrides: Partial<FeedGroup["product"]> = {}): FeedGroup {
  return {
    product: {
      id: "gid://shopify/Product/1",
      legacyResourceId: "1",
      title: "Ceramic Dripper",
      description: "A  hand-glazed\nceramic dripper.",
      vendor: "Kiln & Co",
      productType: "Dripper",
      category: { fullName: "Home & Garden > Kitchen & Dining" },
      onlineStoreUrl: "https://kiln.example/products/dripper",
      featuredMedia: {
        preview: { image: { url: "https://cdn.shopify.com/a.jpg" } },
      },
      rating: { value: '{"value":"4.6","scale_min":"1.0","scale_max":"5.0"}' },
      ratingCount: { value: "12" },
      ...overrides,
    },
    variants: [
      {
        id: "gid://shopify/ProductVariant/11",
        legacyResourceId: "11",
        title: "White",
        sku: "DRIP-W",
        price: "28.00",
        compareAtPrice: "35.00",
        availableForSale: true,
        selectedOptions: [{ name: "Color", value: "White" }],
      },
      {
        id: "gid://shopify/ProductVariant/12",
        legacyResourceId: "12",
        title: "Black",
        sku: null,
        price: "28.00",
        compareAtPrice: null,
        availableForSale: false,
        selectedOptions: [{ name: "Color", value: "Black" }],
      },
    ],
    media: [
      {
        id: "gid://shopify/MediaImage/1",
        mediaContentType: "IMAGE",
        image: { url: "https://cdn.shopify.com/a.jpg" },
      },
      {
        id: "gid://shopify/MediaImage/2",
        mediaContentType: "IMAGE",
        image: { url: "https://cdn.shopify.com/b.jpg" },
      },
      { id: "gid://shopify/Video/3", mediaContentType: "VIDEO" },
    ],
  };
}

describe("formatPrice", () => {
  it("uses the currency's decimal places", () => {
    expect(formatPrice("79.9", "USD")).toBe("79.90 USD");
    expect(formatPrice("1500", "JPY")).toBe("1500 JPY");
  });
});

describe("parseRating", () => {
  it("scales ratings to 0–5", () => {
    expect(
      parseRating('{"value":"4.6","scale_min":"1.0","scale_max":"5.0"}', "12"),
    ).toEqual({
      star_rating: 4.5,
      review_count: 12,
    });
    expect(
      parseRating('{"value":"9","scale_max":"10"}', "3")?.star_rating,
    ).toBe(4.5);
  });
  it("ignores missing or empty reviews", () => {
    expect(parseRating(null, "3")).toBeNull();
    expect(parseRating('{"value":"4"}', "0")).toBeNull();
  });
});

describe("feedCountries", () => {
  it("uses the store country when OpenAI supports it, else US", () => {
    expect(feedCountries("CA")).toEqual({
      store_country: "CA",
      target_countries: ["CA"],
    });
    expect(feedCountries("IN")).toEqual({
      store_country: "US",
      target_countries: ["US"],
    });
  });
});

describe("feedRows", () => {
  it("writes one complete row per variant", () => {
    const { rows, skipped } = feedRows(group(), shop);
    expect(skipped).toBeNull();
    expect(rows).toHaveLength(2);
    const [white, black] = rows;
    for (const key of [
      "item_id",
      "title",
      "description",
      "url",
      "brand",
      "seller_name",
      "image_url",
      "availability",
      "price",
      "target_countries",
      "store_country",
    ]) {
      expect(white[key]).toBeDefined();
    }
    expect(white).toMatchObject({
      item_id: "11",
      title: "Ceramic Dripper - White",
      description: "A hand-glazed ceramic dripper.",
      url: "https://kiln.example/products/dripper?variant=11",
      brand: "Kiln & Co",
      price: "35.00 USD",
      sale_price: "28.00 USD",
      availability: "in_stock",
      group_id: "product-1",
      listing_has_variations: true,
      variant_dict: { Color: "White" },
      color: "White",
      mpn: "DRIP-W",
      additional_image_urls: ["https://cdn.shopify.com/b.jpg"],
      star_rating: 4.5,
      review_count: 12,
      return_policy: shop.refundPolicyUrl,
    });
    expect(black.availability).toBe("out_of_stock");
    expect(black.sale_price).toBeUndefined();
    expect(black.mpn).toBeUndefined();
  });

  it("skips products that aren't on the Online Store or have no image", () => {
    expect(feedRows(group({ onlineStoreUrl: null }), shop).skipped).toBe(
      "not on the Online Store",
    );
    const noImages = { ...group({ featuredMedia: null }), media: [] };
    expect(feedRows(noImages, shop).skipped).toBe("no image");
  });

  it("uses the store name when there is no brand, and no variant fields for single-variant products", () => {
    const single = group({ vendor: "" });
    single.variants = [
      {
        ...single.variants[0],
        selectedOptions: [{ name: "Title", value: "Default Title" }],
        compareAtPrice: null,
      },
    ];
    const [row] = feedRows(single, shop).rows;
    expect(row.brand).toBe("Kiln Store");
    expect(row.title).toBe("Ceramic Dripper");
    expect(row.group_id).toBeUndefined();
    expect(row.variant_dict).toBeUndefined();
  });
});

describe("groupFeedLines", () => {
  it("groups children under their product", async () => {
    const lines = [
      JSON.stringify({ id: "gid://shopify/Product/1", title: "A" }),
      JSON.stringify({
        id: "gid://shopify/ProductVariant/11",
        __parentId: "gid://shopify/Product/1",
      }),
      JSON.stringify({
        id: "gid://shopify/MediaImage/5",
        __parentId: "gid://shopify/Product/1",
      }),
      JSON.stringify({ id: "gid://shopify/Product/2", title: "B" }),
    ];
    const groups = [];
    for await (const g of groupFeedLines(lines)) groups.push(g);
    expect(groups).toHaveLength(2);
    expect(groups[0].variants).toHaveLength(1);
    expect(groups[0].media).toHaveLength(1);
  });
});
