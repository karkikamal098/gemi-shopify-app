import { describe, expect, it } from "vitest";

import {
  buildProfilePrompt,
  cleanSections,
  initialScan,
  parseProfile,
  profileText,
  readHomepage,
  scanPercent,
} from "./profile";

describe("store scan progress", () => {
  it("counts finished and unavailable steps as done", () => {
    const scan = initialScan();
    expect(scanPercent(scan)).toBe(10); // products running
    scan.products = "done";
    scan.collections = "done";
    scan.pages = "done";
    scan.homepage = "unavailable";
    scan.profile = "running";
    expect(scanPercent(scan)).toBe(90);
  });
});

describe("store profile", () => {
  const evidence = {
    storeName: "Kiln Co",
    description: "Handmade ceramics",
    language: "fr",
    country: "FR",
    productCount: 42,
    productTypes: [{ label: "Mugs", count: 30 }],
    sampleTitles: ["Speckled mug"],
    prices: { min: 12, median: 28, max: 90, currency: "EUR" },
    collections: ["Mugs"],
    pages: [{ title: "About", summary: "Made in Lyon" }],
    policies: [{ type: "refund policy", text: "30 days" }],
    homepage: { title: "Kiln Co", description: "Mugs", headings: ["New in"] },
  };

  it("asks for questions in the store's language and market", () => {
    const { user } = buildProfilePrompt(evidence);
    expect(user).toContain("Prices: from 12 to 90 EUR");
    expect(user).toContain("written in French as asked by a shopper in France");
  });

  it("reads the reply, removing duplicate and too-short questions", () => {
    const { sections, questions } = parseProfile(
      '{"sells":"Mugs","audience":"Coffee lovers","prices":"€12–90","difference":"Handmade","policies":"30-day returns","questions":["Best handmade mug?","best handmade mug?","hi","Where to buy ceramic mugs in France?"]}',
    );
    expect(sections.sells).toBe("Mugs");
    expect(questions).toEqual([
      "Best handmade mug?",
      "Where to buy ceramic mugs in France?",
    ]);
    expect(profileText(sections)).toContain("What you sell: Mugs");
  });

  it("caps the merchant's edits", () => {
    const s = cleanSections({ sells: "  a  b ", audience: "x".repeat(500) });
    expect(s.sells).toBe("a b");
    expect(s.audience).toHaveLength(400);
    expect(s.prices).toBe("");
  });

  it("reads title, description and headings from a homepage", () => {
    const page = readHomepage(
      '<title>Kiln &amp; Co</title><meta name="description" content="Handmade mugs"><h1>New <b>in</b></h1><h2>Bestsellers</h2>',
    );
    expect(page).toEqual({
      title: "Kiln & Co",
      description: "Handmade mugs",
      headings: ["New in", "Bestsellers"],
    });
  });
});
