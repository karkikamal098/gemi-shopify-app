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
      messages: [{ role: "user", content: "q" }],
    });
  });

  it("send the country as the search location and the language as an instruction", () => {
    const openai = openaiRequest("m", "q", market);
    expect(openai.tools[0]).toEqual({
      type: "web_search",
      user_location: { type: "approximate", country: "FR" },
    });
    expect(openai.instructions).toContain("Answer in French");

    const claude = anthropicRequest("m", "q", market);
    expect(claude.tools[0]).toMatchObject({
      user_location: { type: "approximate", country: "FR" },
    });
    expect(claude.system).toContain("France");

    const pplx = perplexityRequest("m", "q", market);
    expect(pplx.web_search_options).toEqual({
      user_location: { country: "FR" },
    });
    expect(pplx.messages[0].role).toBe("system");

    expect(
      geminiRequest("q", market).systemInstruction?.parts[0].text,
    ).toContain("Answer in French");
  });
});
