import { describe, expect, it } from "vitest";
import { cleanMarket, marketInstruction, marketLabel } from "./markets";
import {
  anthropicRequest,
  geminiRequest,
  openaiRequest,
  perplexityRequest,
} from "./visibility/engines";

describe("markets", () => {
  it("accepts known codes only", () => {
    expect(cleanMarket("fr", "FR")).toEqual({ country: "FR", language: "fr" });
    expect(cleanMarket("XX", "zz")).toEqual({ country: null, language: null });
  });
  it("labels and instructions", () => {
    expect(marketLabel({ country: "FR", language: "fr" })).toBe(
      "France · French",
    );
    expect(marketLabel({ country: null, language: null })).toBe("Default");
    expect(marketInstruction({ country: "DE", language: null })).toContain(
      "shopper in Germany",
    );
    expect(marketInstruction({ country: null, language: null })).toBeNull();
  });
});

describe("engine requests with a market", () => {
  const market = { country: "FR", language: "fr" };

  it("leave default requests unchanged", () => {
    expect(openaiRequest("m", "q")).toEqual({
      model: "m",
      input: "q",
      tools: [{ type: "web_search" }],
    });
    expect(perplexityRequest("m", "q")).toEqual({
      model: "m",
      input: "q",
      tools: [{ type: "web_search" }],
      tool_choice: { type: "web_search" },
    });
  });

  it("send the country as the search location and the language as an instruction", () => {
    const openai = openaiRequest("m", "q", market);
    expect(openai.tools?.[0]).toEqual({
      type: "web_search",
      user_location: { type: "approximate", country: "FR" },
    });
    expect(openai.instructions).toContain("Answer in French");

    const claude = anthropicRequest("m", "q", market);
    expect(claude.tools?.[0]).toMatchObject({
      user_location: { type: "approximate", country: "FR" },
    });
    expect(claude.system).toContain("France");

    const pplx = perplexityRequest("m", "q", market);
    expect(pplx.tools?.[0]).toEqual({
      type: "web_search",
      user_location: { country: "FR" },
    });
    expect(pplx.instructions).toContain("Answer in French");

    expect(
      geminiRequest("q", market).systemInstruction?.parts[0].text,
    ).toContain("Answer in French");
  });
});

describe("model-only checks", () => {
  it("send no web search tool to any assistant", () => {
    expect(openaiRequest("m", "q", null, "model")).toEqual({
      model: "m",
      input: "q",
    });
    expect(geminiRequest("q", null, "model")).toEqual({
      contents: [{ role: "user", parts: [{ text: "q" }] }],
    });
    expect(perplexityRequest("m", "q", null, "model")).toEqual({
      model: "m",
      input: "q",
    });
    expect("tools" in anthropicRequest("m", "q", null, "model")).toBe(false);
  });

  it("allow Claude one web search in live checks", () => {
    expect(anthropicRequest("m", "q").tools?.[0]).toMatchObject({
      max_uses: 1,
    });
  });
});
