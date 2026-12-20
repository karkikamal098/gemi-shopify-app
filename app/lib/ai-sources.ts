// AI assistants Gemi reports traffic from. Must include every source the
// pixel can send (extensions/gemi-pixel/src/ai-sources.ts).
export const AI_SOURCES = {
  chatgpt: "ChatGPT",
  perplexity: "Perplexity",
  gemini: "Gemini",
  copilot: "Copilot",
  claude: "Claude",
  deepseek: "DeepSeek",
  grok: "Grok",
  "meta-ai": "Meta AI",
} as const;

export type AiSourceKey = keyof typeof AI_SOURCES;

export function isAiSource(value: unknown): value is AiSourceKey {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(AI_SOURCES, value)
  );
}
