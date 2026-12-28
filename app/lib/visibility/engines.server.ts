import type { Market } from "../markets";
import {
  ENGINES,
  anthropicRequest,
  effectiveMode,
  geminiRequest,
  grokRequest,
  metaRequest,
  parseResponsesWithCitations,
  openaiRequest,
  parseAnthropic,
  parseGemini,
  parseOpenai,
  parsePerplexity,
  perplexityRequest,
  type CheckMode,
  type EngineAnswer,
  type EngineInfo,
  type EngineKey,
} from "./engines";

const TIMEOUT_MS = 90_000;

/** Engines with an API key set. Others stay off until a key is added. */
export function configuredEngines(): EngineInfo[] {
  return ENGINES.filter((e) => Boolean(process.env[e.apiKeyEnv]));
}

export function modelFor(engine: EngineInfo): string {
  return process.env[engine.modelEnv] || engine.defaultModel;
}

/** Error carrying the HTTP status, so the worker can retry 429/5xx only. */
export class EngineError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("retry-after"));
    const detail = (await response.text()).slice(0, 300);
    throw new EngineError(
      `HTTP ${response.status}: ${detail}`,
      response.status,
      Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : undefined,
    );
  }
  return response.json();
}

export async function askEngine(
  key: EngineKey,
  prompt: string,
  market?: Market | null,
  mode: CheckMode = "live",
): Promise<EngineAnswer> {
  const engine = ENGINES.find((e) => e.key === key);
  if (!engine) throw new Error(`Unknown engine ${key}`);
  const apiKey = process.env[engine.apiKeyEnv];
  if (!apiKey) throw new EngineError(`${engine.label} is not connected`, 0);
  const model = modelFor(engine);
  mode = effectiveMode(key, mode);

  switch (key) {
    case "chatgpt":
      return parseOpenai(
        await postJson(
          "https://api.openai.com/v1/responses",
          { Authorization: `Bearer ${apiKey}` },
          openaiRequest(model, prompt, market, mode),
        ),
      );
    case "gemini":
      return parseGemini(
        await postJson(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          { "x-goog-api-key": apiKey },
          geminiRequest(prompt, market, mode),
        ),
      );
    case "perplexity":
      return parsePerplexity(
        await postJson(
          "https://api.perplexity.ai/v1/agent",
          { Authorization: `Bearer ${apiKey}` },
          perplexityRequest(model, prompt, market, mode),
        ),
      );
    case "claude":
      return parseAnthropic(
        await postJson(
          "https://api.anthropic.com/v1/messages",
          { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
          anthropicRequest(model, prompt, market, mode),
        ),
      );
    case "grok":
      return parseResponsesWithCitations(
        await postJson(
          `${process.env.XAI_BASE_URL || "https://api.grok.com/v1"}/responses`,
          { Authorization: `Bearer ${apiKey}` },
          grokRequest(model, prompt, market, mode),
        ),
      );
    case "meta":
      return parseResponsesWithCitations(
        await postJson(
          `${process.env.META_BASE_URL || "https://api.meta.ai/v1"}/responses`,
          { Authorization: `Bearer ${apiKey}` },
          metaRequest(model, prompt, market, mode),
        ),
      );
  }
}
