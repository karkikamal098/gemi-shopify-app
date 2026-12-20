import { describe, expect, it } from "vitest";
import { textProvider } from "./text.server";

describe("textProvider", () => {
  it("is off with no keys", () => {
    expect(textProvider({})).toBeNull();
  });
  it("uses the first key set", () => {
    expect(
      textProvider({ OPENAI_API_KEY: "x", GEMINI_API_KEY: "y" })?.key,
    ).toBe("openai");
  });
  it("respects AI_FIX_PROVIDER when that key is set", () => {
    expect(
      textProvider({
        OPENAI_API_KEY: "x",
        GEMINI_API_KEY: "y",
        AI_FIX_PROVIDER: "gemini",
      })?.key,
    ).toBe("gemini");
    expect(
      textProvider({ OPENAI_API_KEY: "x", AI_FIX_PROVIDER: "anthropic" })?.key,
    ).toBe("openai");
  });
});
