import { describe, expect, it } from "vitest";
import {
  findClaims,
  fingerprint,
  policyFacts,
  priceMentions,
  splitSentences,
  type CatalogProduct,
} from "./accuracy";

const brand =
  /(^|[^\p{L}\p{N}])(Kiln Store|kiln\.example)(?=$|[^\p{L}\p{N}])/iu;

const dripper: CatalogProduct = {
  productGid: "gid://shopify/Product/1",
  title: "Ceramic Pour-Over Dripper",
  priceMin: 28,
  priceMax: 32,
  currencyCode: "USD",
  availableVariants: 2,
  variantCount: 2,
};
const kettle: CatalogProduct = {
  productGid: "gid://shopify/Product/2",
  title: "Gooseneck Kettle",
  priceMin: 60,
  priceMax: 60,
  currencyCode: "USD",
  availableVariants: 0,
  variantCount: 1,
};

const policy = policyFacts(
  "<p>We accept returns within 30 days of delivery.</p><p>Customers are responsible for paying for return shipping.</p>",
  "<p>We offer free standard shipping on orders over $50. Orders ship in 2 days.</p>",
);

describe("policyFacts", () => {
  it("reads return days, who pays return shipping and the free shipping threshold", () => {
    expect(policy).toMatchObject({
      returnsAccepted: true,
      returnDays: 30,
      freeReturns: false,
      freeShipping: "threshold",
      freeShippingMin: 50,
    });
  });
  it("recognises no-returns policies and spelled-out days", () => {
    expect(policyFacts("All sales are final.", "").returnsAccepted).toBe(false);
    expect(
      policyFacts("You can return items within fourteen days.", "").returnDays,
    ).toBe(14);
  });
  it("knows nothing without policies", () => {
    expect(policyFacts("", "")).toMatchObject({
      returnsAccepted: null,
      returnDays: null,
      freeShipping: null,
    });
  });
  it("detects unconditional free shipping", () => {
    expect(
      policyFacts("", "We offer free shipping on all orders.").freeShipping,
    ).toBe("always");
  });
});

describe("priceMentions", () => {
  it("finds prices with symbols and codes", () => {
    const found = priceMentions("It costs $45.99, or 1,200 INR, or €30");
    expect(found).toHaveLength(3);
    expect(found).toEqual(
      expect.arrayContaining([
        { amount: 45.99, currency: "USD" },
        { amount: 1200, currency: "INR" },
        { amount: 30, currency: "EUR" },
      ]),
    );
  });
});

describe("splitSentences", () => {
  it("splits sentences and list items and drops markdown", () => {
    expect(
      splitSentences(
        "1. **Kiln Store** sells drippers. They ship fast.\n- Another shop",
      ),
    ).toEqual([
      "Kiln Store sells drippers.",
      "They ship fast.",
      "Another shop",
    ]);
  });
});

describe("findClaims", () => {
  it("flags a wrong price but not a right one", () => {
    const wrong = findClaims(
      "Kiln Store's Ceramic Pour-Over Dripper costs $45.",
      brand,
      [dripper],
      policy,
    );
    expect(wrong).toHaveLength(1);
    expect(wrong[0]).toMatchObject({
      kind: "PRICE",
      severity: "WRONG",
      productGid: dripper.productGid,
    });
    expect(wrong[0].expected).toContain("$28.00–$32.00");

    expect(
      findClaims(
        "The Ceramic Pour-Over Dripper is about $30.",
        brand,
        [dripper],
        policy,
      ),
    ).toEqual([]);
  });

  it("skips prices in another currency", () => {
    expect(
      findClaims(
        "The Ceramic Pour-Over Dripper costs €45.",
        brand,
        [dripper],
        policy,
      ),
    ).toEqual([]);
  });

  it("flags wrong stock claims both ways", () => {
    const out = findClaims(
      "Sadly the Ceramic Pour-Over Dripper is sold out.",
      brand,
      [dripper],
      policy,
    );
    expect(out[0]).toMatchObject({ kind: "STOCK", severity: "WRONG" });
    const inStock = findClaims(
      "The Gooseneck Kettle is in stock at Kiln Store.",
      brand,
      [kettle],
      policy,
    );
    expect(inStock[0]).toMatchObject({
      kind: "STOCK",
      expected: "Gooseneck Kettle is sold out.",
    });
  });

  it("flags wrong return windows and free returns, only about the store", () => {
    const findings = findClaims(
      "Kiln Store offers 60-day free returns.",
      brand,
      [],
      policy,
    );
    expect(findings.map((f) => [f.kind, f.severity])).toEqual([
      ["RETURNS", "WRONG"],
      ["RETURNS", "WRONG"],
    ]);
    expect(
      findClaims("Other Shop offers 60-day free returns.", brand, [], policy),
    ).toEqual([]);
    expect(
      findClaims("Kiln Store has a 30-day return window.", brand, [], policy),
    ).toEqual([]);
  });

  it("checks the free shipping threshold", () => {
    expect(
      findClaims(
        "Kiln Store has free shipping on orders over $50.",
        brand,
        [],
        policy,
      ),
    ).toEqual([]);
    const wrong = findClaims(
      "Kiln Store ships free on every order. Free shipping over $25 too.",
      brand,
      [],
      policy,
    );
    expect(wrong[0]).toMatchObject({ kind: "SHIPPING", severity: "WRONG" });
  });

  it("marks free shipping the policy doesn't mention as unverified", () => {
    const quiet = policyFacts(
      "Returns within 30 days.",
      "Orders ship within 2 business days.",
    );
    expect(
      findClaims("Kiln Store offers free shipping.", brand, [], quiet)[0],
    ).toMatchObject({
      kind: "SHIPPING",
      severity: "UNVERIFIED",
    });
  });

  it("says nothing about policies when there are none", () => {
    expect(
      findClaims(
        "Kiln Store offers free shipping and 90-day returns.",
        brand,
        [],
        policyFacts("", ""),
      ),
    ).toEqual([]);
  });

  it("gives stable fingerprints", () => {
    const [f] = findClaims(
      "Kiln Store's Ceramic Pour-Over Dripper costs $45.",
      brand,
      [dripper],
      policy,
    );
    expect(fingerprint("p1", "chatgpt", f)).toBe(
      fingerprint("p1", "chatgpt", { ...f, claim: "different wording" }),
    );
  });
});
