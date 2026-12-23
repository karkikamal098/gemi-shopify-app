import { describe, expect, it } from "vitest";
import { analyzeAnswer, itemName } from "../visibility/analyze";
import {
  parseAnthropic,
  parseGemini,
  parseOpenai,
  parsePerplexity,
} from "../visibility/engines";

const brand = {
  names: ["Acme Mugs"],
  domains: ["acme-mugs.myshopify.com", "acmemugs.com"],
};

const ANSWER = `Here are some great options:

1. **Mugly Co** – hand-thrown stoneware.
2. **Acme Mugs** - matte glaze, ships worldwide.
3. Clay & Fire: small-batch.

Acme Mugs is especially popular for gifts.`;

describe("analyzeAnswer", () => {
  it("finds the store, its list position, and the competitors", () => {
    const a = analyzeAnswer(
      ANSWER,
      ["https://www.acmemugs.com/products/x", "https://example.com"],
      brand,
    );
    expect(a.mentioned).toBe(true);
    expect(a.position).toBe(2);
    expect(a.cited).toBe(true);
    expect(a.competitors).toEqual(["Mugly Co", "Clay & Fire"]);
    expect(a.excerpt).toContain("Acme Mugs");
  });

  it("matches whole words only, any case", () => {
    expect(analyzeAnswer("Try ACME MUGS today", [], brand).mentioned).toBe(
      true,
    );
    expect(
      analyzeAnswer("Acme Mugsworld is different", [], brand).mentioned,
    ).toBe(false);
  });

  it("reports not mentioned with no list position", () => {
    const a = analyzeAnswer("1. Mugly Co\n2. Clay & Fire", [], brand);
    expect(a.mentioned).toBe(false);
    expect(a.position).toBeNull();
    expect(a.cited).toBe(false);
  });

  it("extracts names from list items", () => {
    expect(itemName("**Mugly Co** – great")).toBe("Mugly Co");
    expect(itemName("[Clay & Fire](https://x.com): small")).toBe("Clay & Fire");
  });
});

describe("engine response parsing", () => {
  it("OpenAI Responses API", () => {
    const r = parseOpenai({
      output: [
        { type: "web_search_call" },
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "Hi",
              annotations: [{ type: "url_citation", url: "https://a.com" }],
            },
          ],
        },
      ],
    });
    expect(r).toEqual({ text: "Hi", citations: ["https://a.com"] });
  });

  it("Gemini with Google Search grounding", () => {
    const r = parseGemini({
      candidates: [
        {
          content: { parts: [{ text: "A" }, { text: "B" }] },
          groundingMetadata: {
            groundingChunks: [{ web: { uri: "https://b.com" } }],
          },
        },
      ],
    });
    expect(r).toEqual({ text: "AB", citations: ["https://b.com"] });
  });

  it("Perplexity, with duplicate citations removed", () => {
    // Agent API: OpenAI Responses format plus search results.
    const r = parsePerplexity({
      output: [
        { type: "search_results", results: [{ url: "https://d.com" }] },
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "P",
              annotations: [{ type: "url_citation", url: "https://c.com" }],
            },
          ],
        },
      ],
      search_results: [{ url: "https://c.com" }],
    });
    expect(r).toEqual({
      text: "P",
      citations: ["https://c.com", "https://d.com"],
    });
  });

  it("Anthropic with web search citations", () => {
    const r = parseAnthropic({
      content: [
        { type: "server_tool_use" },
        {
          type: "text",
          text: "Claude says ",
          citations: [{ url: "https://e.com" }],
        },
        { type: "text", text: "hi" },
      ],
    });
    expect(r).toEqual({ text: "Claude says hi", citations: ["https://e.com"] });
  });

  it("returns empty answers for unexpected shapes instead of crashing", () => {
    expect(parseOpenai(null)).toEqual({ text: "", citations: [] });
    expect(parseGemini({})).toEqual({ text: "", citations: [] });
  });
});
