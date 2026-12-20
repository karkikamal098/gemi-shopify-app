import { describe, expect, it } from "vitest";
import { blockedAiCrawlers, isBlocked, parseRobots } from "../readiness/robots";

// Shape of Shopify's default robots.txt: blocks private paths, not the store.
const SHOPIFY_DEFAULT = `
User-agent: *
Disallow: /admin
Disallow: /cart
Disallow: /checkout
Disallow: /search
Sitemap: https://demo.com/sitemap.xml
`;

describe("robots.txt", () => {
  it("Shopify's default robots.txt blocks no AI crawler", () => {
    expect(blockedAiCrawlers(SHOPIFY_DEFAULT)).toEqual([]);
  });

  it("detects a crawler blocked by name, case-insensitively", () => {
    const txt = SHOPIFY_DEFAULT + "\nUser-agent: gptbot\nDisallow: /\n";
    expect(blockedAiCrawlers(txt)).toEqual(["GPTBot"]);
  });

  it("applies a wildcard block to every crawler without its own group", () => {
    const txt =
      "User-agent: *\nDisallow: /\n\nUser-agent: ClaudeBot\nAllow: /\n";
    const blocked = blockedAiCrawlers(txt);
    expect(blocked).toContain("GPTBot");
    expect(blocked).not.toContain("ClaudeBot");
  });

  it("treats consecutive User-agent lines as one group", () => {
    const groups = parseRobots(
      "User-agent: GPTBot\nUser-agent: PerplexityBot\nDisallow: /\n",
    );
    expect(isBlocked(groups, "PerplexityBot")).toBe(true);
    expect(isBlocked(groups, "ClaudeBot")).toBe(false);
  });

  it("an empty Disallow allows everything; Allow / beats Disallow /", () => {
    expect(blockedAiCrawlers("User-agent: GPTBot\nDisallow:\n")).toEqual([]);
    expect(
      isBlocked(
        parseRobots("User-agent: *\nDisallow: /\nAllow: /\n"),
        "GPTBot",
      ),
    ).toBe(false);
  });

  it("ignores comments", () => {
    expect(
      blockedAiCrawlers("User-agent: GPTBot # openai\nDisallow: / # all\n"),
    ).toEqual(["GPTBot"]);
  });
});
