import { describe, expect, it } from "vitest";
import { parsePixelEvent } from "../ai-traffic";
import { aiSourceFrom } from "../../../extensions/gemi-pixel/src/ai-sources";
import { AI_SOURCES } from "../ai-sources";

describe("pixel source detection", () => {
  it("recognises AI referrers and utm_source", () => {
    expect(aiSourceFrom("https://chatgpt.com/", "https://shop.com/")).toBe(
      "chatgpt",
    );
    expect(aiSourceFrom("", "https://shop.com/p?utm_source=chatgpt.com")).toBe(
      "chatgpt",
    );
    expect(
      aiSourceFrom("https://www.perplexity.ai/search", "https://shop.com/"),
    ).toBe("perplexity");
    expect(
      aiSourceFrom("https://gemini.google.com/app", "https://shop.com/"),
    ).toBe("gemini");
    expect(aiSourceFrom("https://claude.ai/chat/1", "https://shop.com/")).toBe(
      "claude",
    );
  });

  it("ignores ordinary referrers", () => {
    expect(
      aiSourceFrom("https://www.google.com/", "https://shop.com/"),
    ).toBeNull();
    expect(aiSourceFrom("", "https://shop.com/")).toBeNull();
    expect(aiSourceFrom("not a url", "also not")).toBeNull();
  });

  it("every source the pixel can send is accepted by the server", () => {
    const urls = [
      "chatgpt.com",
      "perplexity.ai",
      "gemini.google.com",
      "copilot.microsoft.com",
      "claude.ai",
      "deepseek.com",
      "grok.com",
      "meta.ai",
    ];
    for (const host of urls) {
      const source = aiSourceFrom(`https://${host}/`, "https://shop.com/");
      expect(source && source in AI_SOURCES).toBe(true);
    }
  });
});

describe("parsePixelEvent", () => {
  it("accepts a valid visit and order", () => {
    expect(
      parsePixelEvent({
        type: "visit",
        shop: "Demo.myshopify.com",
        source: "chatgpt",
      }),
    ).toEqual({
      type: "visit",
      shop: "demo.myshopify.com",
      source: "chatgpt",
    });
    expect(
      parsePixelEvent({
        type: "order",
        shop: "demo.myshopify.com",
        source: "gemini",
        amount: "49.999",
        currency: "USD",
        orderRef: "tok",
      }),
    ).toMatchObject({ type: "order", amount: 50, currency: "USD" });
  });

  it("rejects bad shops, sources and amounts", () => {
    expect(
      parsePixelEvent({ type: "visit", shop: "evil.com", source: "chatgpt" }),
    ).toBeNull();
    expect(
      parsePixelEvent({
        type: "visit",
        shop: "demo.myshopify.com",
        source: "google",
      }),
    ).toBeNull();
    expect(
      parsePixelEvent({
        type: "order",
        shop: "demo.myshopify.com",
        source: "chatgpt",
        amount: -5,
        orderRef: "x",
      }),
    ).toBeNull();
    expect(
      parsePixelEvent({
        type: "order",
        shop: "demo.myshopify.com",
        source: "chatgpt",
        amount: 5,
      }),
    ).toBeNull();
    expect(parsePixelEvent("nope")).toBeNull();
  });
});
