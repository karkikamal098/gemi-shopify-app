// Which AI crawlers does a robots.txt block from the whole site?
// Pure parsing, no network.

// Crawlers that matter for AI answers and AI shopping.
export const AI_CRAWLERS = [
  "GPTBot", // OpenAI training
  "OAI-SearchBot", // ChatGPT search
  "ChatGPT-User", // ChatGPT browsing on a user's request
  "ClaudeBot", // Anthropic
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Google-Extended", // Gemini
  "Bingbot", // Bing index, which ChatGPT search and Copilot use
  "Applebot-Extended",
];

interface Group {
  agents: string[];
  rules: { allow: boolean; path: string }[];
}

export function parseRobots(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (field === "user-agent") {
      // Consecutive User-agent lines share one group.
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === "allow" || field === "disallow") && current) {
      current.rules.push({ allow: field === "allow", path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

/**
 * True if this crawler may not fetch the home page "/". Follows the standard:
 * the most specific matching group wins (the crawler's own name, else "*");
 * an empty Disallow allows everything; the longest matching rule wins.
 */
export function isBlocked(groups: Group[], crawler: string): boolean {
  const name = crawler.toLowerCase();
  const own = groups.filter((g) =>
    g.agents.some((a) => a !== "*" && name.startsWith(a)),
  );
  const applicable = own.length
    ? own
    : groups.filter((g) => g.agents.includes("*"));
  const rules = applicable.flatMap((g) => g.rules).filter((r) => r.path !== "");

  let best: { allow: boolean; path: string } | null = null;
  for (const rule of rules) {
    if (!pathMatches(rule.path, "/")) continue;
    if (
      !best ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best ? !best.allow : false;
}

function pathMatches(pattern: string, path: string): boolean {
  // Supports the two wildcards robots.txt allows: * and a trailing $.
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const regex = new RegExp(
    "^" +
      body
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*") +
      (anchored ? "$" : ""),
  );
  return regex.test(path);
}

export function blockedAiCrawlers(robotsTxt: string): string[] {
  const groups = parseRobots(robotsTxt);
  return AI_CRAWLERS.filter((crawler) => isBlocked(groups, crawler));
}
