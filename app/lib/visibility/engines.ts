import { marketInstruction, type Market } from "../markets";
// AI engines Gemi can ask, and how to read each one's answer.
// Pure: request bodies and response parsing only. The network calls are in
// engines.server.ts. Each engine switches on when its API key is set.

export type EngineKey =
  "chatgpt" | "gemini" | "perplexity" | "claude" | "grok" | "meta";

export interface EngineInfo {
  key: EngineKey;
  label: string;
  apiKeyEnv: string;
  modelEnv: string;
  defaultModel: string; // override with the *_MODEL env var as models change
}

// Order = priority when a plan allows only some engines.
export const ENGINES: EngineInfo[] = [
  {
    key: "chatgpt",
    label: "ChatGPT",
    apiKeyEnv: "OPENAI_API_KEY",
    modelEnv: "OPENAI_MODEL",
    defaultModel: "gpt-5.4-mini",
  },
  {
    key: "gemini",
    label: "Gemini",
    apiKeyEnv: "GEMINI_API_KEY",
    modelEnv: "GEMINI_MODEL",
    defaultModel: "gemini-2.5-flash",
  },
  {
    key: "perplexity",
    label: "Perplexity",
    apiKeyEnv: "PERPLEXITY_API_KEY",
    modelEnv: "PERPLEXITY_MODEL",
    defaultModel: "perplexity/sonar",
  },
  {
    key: "claude",
    label: "Claude",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    modelEnv: "ANTHROPIC_MODEL",
    defaultModel: "claude-haiku-5-5",
  },
  {
    key: "grok",
    label: "Grok",
    apiKeyEnv: "XAI_API_KEY",
    modelEnv: "XAI_MODEL",
    defaultModel: "grok-4.3",
  },
  {
    key: "meta",
    label: "Meta AI",
    apiKeyEnv: "META_API_KEY",
    modelEnv: "META_MODEL",
    // Contributor tier: much cheaper, and Meta may use these questions to
    // improve its models (disclosed in the privacy policy).
    defaultModel: "muse-spark-1.3-contributor",
  },
];

// Live web search is the costly part of a check, so only the assistants
// shoppers use most for product research search the web. The others always
// answer from what they know, even when a live check is asked for.
export const LIVE_ENGINES: EngineKey[] = ["chatgpt", "gemini", "perplexity"];

export function effectiveMode(engine: EngineKey, mode: CheckMode): CheckMode {
  return mode === "live" && LIVE_ENGINES.includes(engine) ? "live" : "model";
}

// Gemi only needs to know whether the store is named, where, and which brands
// and sources come up, so answers are capped (output tokens are most of the cost).
export const MAX_ANSWER_TOKENS = 900;

export interface EngineAnswer {
  text: string;
  citations: string[];
}

// Shoppers' questions are asked as-is. Two kinds of check:
//   live        the assistant searches the web, as shoppers see it today
//   model-only  the assistant answers from what it already knows (no search):
//               a fraction of the cost, used for the regular tracking runs
export type CheckMode = "live" | "model";

export function openaiRequest(
  model: string,
  prompt: string,
  market?: Market | null,
  mode: CheckMode = "live",
) {
  const instruction = marketInstruction(market);
  return {
    model,
    input: prompt,
    max_output_tokens: MAX_ANSWER_TOKENS,
    ...(mode === "live"
      ? {
          tools: [
            market?.country
              ? {
                  type: "web_search",
                  user_location: {
                    type: "approximate",
                    country: market.country,
                  },
                }
              : { type: "web_search" },
          ],
        }
      : {}),
    ...(instruction ? { instructions: instruction } : {}),
  };
}

export function parseOpenai(body: unknown): EngineAnswer {
  const output = (body as { output?: unknown[] })?.output ?? [];
  const texts: string[] = [];
  const citations: string[] = [];
  for (const item of output as { type?: string; content?: unknown[] }[]) {
    if (item.type !== "message") continue;
    for (const part of (item.content ?? []) as {
      type?: string;
      text?: string;
      annotations?: { type?: string; url?: string }[];
    }[]) {
      if (part.type === "output_text" && part.text) {
        texts.push(part.text);
        for (const a of part.annotations ?? [])
          if (a.type === "url_citation" && a.url) citations.push(a.url);
      }
    }
  }
  return { text: texts.join("\n"), citations: unique(citations) };
}

export function geminiRequest(
  prompt: string,
  market?: Market | null,
  mode: CheckMode = "live",
) {
  const instruction = marketInstruction(market);
  return {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    ...(mode === "live" ? { tools: [{ google_search: {} }] } : {}),
    // No thinking: it would use up the answer's token budget and cost more.
    generationConfig: {
      maxOutputTokens: MAX_ANSWER_TOKENS,
      thinkingConfig: { thinkingBudget: 0 },
    },
    ...(instruction
      ? { systemInstruction: { parts: [{ text: instruction }] } }
      : {}),
  };
}

export function parseGemini(body: unknown): EngineAnswer {
  const candidate = (body as { candidates?: unknown[] })?.candidates?.[0] as
    | {
        content?: { parts?: { text?: string }[] };
        groundingMetadata?: { groundingChunks?: { web?: { uri?: string } }[] };
      }
    | undefined;
  const text = (candidate?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("");
  const citations = (candidate?.groundingMetadata?.groundingChunks ?? [])
    .map((c) => c.web?.uri)
    .filter((u): u is string => Boolean(u));
  return { text, citations: unique(citations) };
}

// Perplexity's Agent API (POST /v1/agent), which replaced the Sonar chat
// completions API on 27 September 2026. Web search is a tool you add.
export function perplexityRequest(
  model: string,
  prompt: string,
  market?: Market | null,
  mode: CheckMode = "live",
) {
  const instruction = marketInstruction(market);
  return {
    model,
    input: prompt,
    max_output_tokens: MAX_ANSWER_TOKENS,
    ...(instruction ? { instructions: instruction } : {}),
    ...(mode === "live"
      ? {
          tools: [
            market?.country
              ? {
                  type: "web_search",
                  user_location: { country: market.country },
                }
              : { type: "web_search" },
          ],
          tool_choice: { type: "web_search" },
        }
      : {}),
  };
}

/** The Agent API answers in the OpenAI Responses format, plus search results. */
export function parsePerplexity(body: unknown): EngineAnswer {
  const base = parseOpenai(body);
  const extra: string[] = [];
  const b = body as {
    citations?: string[];
    search_results?: { url?: string }[];
    output?: { type?: string; results?: { url?: string }[] }[];
  };
  for (const url of b?.citations ?? []) extra.push(url);
  for (const r of b?.search_results ?? []) if (r.url) extra.push(r.url);
  for (const item of b?.output ?? [])
    for (const r of item.results ?? []) if (r.url) extra.push(r.url);
  return { text: base.text, citations: unique([...base.citations, ...extra]) };
}

export function anthropicRequest(
  model: string,
  prompt: string,
  market?: Market | null,
  mode: CheckMode = "live",
) {
  const instruction = marketInstruction(market);
  return {
    model,
    max_tokens: MAX_ANSWER_TOKENS,
    ...(instruction ? { system: instruction } : {}),
    messages: [{ role: "user", content: prompt }],
    ...(mode === "live"
      ? {
          tools: [
            {
              type: "web_search_20250305",
              name: "web_search",
              // One search per check: each search costs $0.01.
              max_uses: 1,
              ...(market?.country
                ? {
                    user_location: {
                      type: "approximate",
                      country: market.country,
                    },
                  }
                : {}),
            },
          ],
        }
      : {}),
  };
}

export function parseAnthropic(body: unknown): EngineAnswer {
  const content = (body as { content?: unknown[] })?.content ?? [];
  const texts: string[] = [];
  const citations: string[] = [];
  for (const block of content as {
    type?: string;
    text?: string;
    citations?: { url?: string }[];
  }[]) {
    if (block.type === "text" && block.text) {
      texts.push(block.text);
      for (const c of block.citations ?? []) if (c.url) citations.push(c.url);
    }
  }
  return { text: texts.join(""), citations: unique(citations) };
}

// Grok (xAI) and Meta AI both speak the OpenAI Responses format. Gemi only
// asks them model-only questions (see LIVE_ENGINES), but live requests are
// built too, so moving one into LIVE_ENGINES is a one-line change.

export function grokRequest(
  model: string,
  prompt: string,
  market?: Market | null,
  mode: CheckMode = "model",
) {
  const instruction = marketInstruction(market);
  return {
    model,
    input: prompt,
    max_output_tokens: MAX_ANSWER_TOKENS,
    ...(instruction ? { instructions: instruction } : {}),
    ...(mode === "live" ? { tools: [{ type: "web_search" }] } : {}),
  };
}

export function metaRequest(
  model: string,
  prompt: string,
  market?: Market | null,
  mode: CheckMode = "model",
) {
  const instruction = marketInstruction(market);
  return {
    model,
    input: prompt,
    max_output_tokens: MAX_ANSWER_TOKENS,
    // Muse Spark always reasons; keep it short to save tokens.
    reasoning: { effort: "minimal" },
    ...(instruction ? { instructions: instruction } : {}),
    ...(mode === "live"
      ? {
          tools: [
            market?.country
              ? {
                  type: "web_search",
                  user_location: {
                    type: "approximate",
                    country: market.country,
                  },
                }
              : { type: "web_search" },
          ],
        }
      : {}),
  };
}

/** Responses-format answers, plus a top-level citations list if there is one. */
export function parseResponsesWithCitations(body: unknown): EngineAnswer {
  const base = parseOpenai(body);
  const extra = ((body as { citations?: unknown[] })?.citations ?? [])
    .map((c) =>
      typeof c === "string" ? c : (c as { url?: string } | null)?.url,
    )
    .filter((u): u is string => typeof u === "string" && u.length > 0);
  return { text: base.text, citations: unique([...base.citations, ...extra]) };
}

function unique(list: string[]): string[] {
  return [...new Set(list)];
}
