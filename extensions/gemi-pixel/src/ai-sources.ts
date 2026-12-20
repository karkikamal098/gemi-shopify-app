// Which AI assistant sent a visitor. Kept in sync with app/lib/ai-sources.ts
// (the server rejects any source not in its own list).

export type AiSource =
  | "chatgpt"
  | "perplexity"
  | "gemini"
  | "copilot"
  | "claude"
  | "deepseek"
  | "grok"
  | "meta-ai";

const HOSTS: [RegExp, AiSource][] = [
  [/(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/, "chatgpt"],
  [/(^|\.)perplexity\.ai$/, "perplexity"],
  [/^gemini\.google\.com$|^bard\.google\.com$/, "gemini"],
  [/^copilot\.microsoft\.com$|^copilot\.cloud\.microsoft$/, "copilot"],
  [/(^|\.)claude\.ai$/, "claude"],
  [/(^|\.)deepseek\.com$/, "deepseek"],
  [/(^|\.)grok\.com$/, "grok"],
  [/(^|\.)meta\.ai$/, "meta-ai"],
];

// utm_source values AI assistants add to links (ChatGPT adds chatgpt.com).
const UTM: Record<string, AiSource> = {
  "chatgpt.com": "chatgpt",
  chatgpt: "chatgpt",
  openai: "chatgpt",
  "perplexity.ai": "perplexity",
  perplexity: "perplexity",
  gemini: "gemini",
  "copilot.com": "copilot",
  copilot: "copilot",
  "claude.ai": "claude",
  claude: "claude",
};

export function aiSourceFrom(referrer: string, pageUrl: string): AiSource | null {
  try {
    const utm = new URL(pageUrl).searchParams.get("utm_source")?.toLowerCase();
    if (utm && UTM[utm]) return UTM[utm];
  } catch {
    // ignore malformed page URL
  }
  if (!referrer) return null;
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    for (const [pattern, source] of HOSTS) if (pattern.test(host)) return source;
  } catch {
    // ignore malformed referrer
  }
  return null;
}
