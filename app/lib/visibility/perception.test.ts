import { describe, expect, it } from "vitest";

import { buildPerceptionPrompt, parsePerception } from "./perception";

describe("brand perception", () => {
  it("quotes each mention with its assistant", () => {
    const { user } = buildPerceptionPrompt("Kiln Co", [
      { engine: "ChatGPT", excerpt: "Kiln Co makes durable mugs." },
      { engine: "Gemini", excerpt: "Kiln Co ships slowly." },
    ]);
    expect(user).toContain("- [ChatGPT] Kiln Co makes durable mugs.");
    expect(user).toContain("- [Gemini] Kiln Co ships slowly.");
  });

  it("reads the AI reply and keeps it short and safe", () => {
    const p = parsePerception(
      'Sure: {"summary":"Seen as a quality mug maker.","tone":"mixed","praises":["durable","<b>handmade</b>","a","b","c"],"concerns":["slow shipping"]}',
    );
    expect(p.tone).toBe("mixed");
    expect(p.praises).toEqual(["durable", "handmade", "a", "b"]);
    expect(p.concerns).toEqual(["slow shipping"]);
  });

  it("falls back to neutral and rejects empty summaries", () => {
    expect(parsePerception('{"summary":"Ok.","tone":"great"}').tone).toBe(
      "neutral",
    );
    expect(() => parsePerception('{"summary":""}')).toThrow();
  });
});
