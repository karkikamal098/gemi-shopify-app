import { describe, expect, it } from "vitest";
import { cleanMarket, marketInstruction, marketLabel } from "./markets";
import {
  anthropicRequest,
  effectiveMode,
  geminiRequest,
  grokRequest,
  metaRequest,
  parseResponsesWithCitations,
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
      max_output_tokens: 900,
      tools: [{ type: "web_search" }],
    });
    expect(perplexityRequest("m", "q")).toEqual({
      model: "m",
      input: "q",
      max_output_tokens: 900,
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
      max_output_tokens: 900,
    });
    expect(geminiRequest("q", null, "model")).toEqual({
      contents: [{ role: "user", parts: [{ text: "q" }] }],
      generationConfig: {
        maxOutputTokens: 900,
        thinkingConfig: { thinkingBudget: 0 },
      },
    });
    expect(perplexityRequest("m", "q", null, "model")).toEqual({
      model: "m",
      input: "q",
      max_output_tokens: 900,
    });
    expect("tools" in grokRequest("m", "q")).toBe(false);
    expect("tools" in metaRequest("m", "q")).toBe(false);
    expect("tools" in anthropicRequest("m", "q", null, "model")).toBe(false);
  });

  it("allow Claude one web search in live checks", () => {
    expect(anthropicRequest("m", "q").tools?.[0]).toMatchObject({
      max_uses: 1,
    });
  });
});

describe("cost controls", () => {
  it("search the web live only on ChatGPT, Gemini and Perplexity", () => {
    expect(effectiveMode("chatgpt", "live")).toBe("live");
    expect(effectiveMode("perplexity", "live")).toBe("live");
    expect(effectiveMode("claude", "live")).toBe("model");
    expect(effectiveMode("grok", "live")).toBe("model");
    expect(effectiveMode("meta", "live")).toBe("model");
    expect(effectiveMode("gemini", "model")).toBe("model");
  });

  it("ask Meta for short reasoning and pass the market as an instruction", () => {
    const req = metaRequest(
      "m",
      "q",
      { country: "FR", language: "fr" },
      "live",
    );
    expect(req.reasoning).toEqual({ effort: "minimal" });
    expect(req.instructions).toContain("Answer in French");
    expect(req.tools?.[0]).toMatchObject({ type: "web_search" });
  });

  it("read top-level citations from Grok and Meta answers", () => {
    const r = parseResponsesWithCitations({
      output: [
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "G",
              annotations: [{ type: "url_citation", url: "https://a.com" }],
            },
          ],
        },
      ],
      citations: ["https://a.com", { url: "https://b.com" }],
    });
    expect(r).toEqual({
      text: "G",
      citations: ["https://a.com", "https://b.com"],
    });
  });
});
