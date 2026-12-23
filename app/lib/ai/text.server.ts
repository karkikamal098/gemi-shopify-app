import { EngineError, postJson } from "../visibility/engines.server";

// Plain text generation for AI product fixes (no web search). Uses whichever
// AI key is set. AI_FIX_PROVIDER picks one when several are set, and
// AI_FIX_MODEL overrides the model.

export type TextProvider = "anthropic" | "openai" | "gemini";

interface ProviderInfo {
  key: TextProvider;
  apiKeyEnv: string;
  defaultModel: string;
  seesImageUrls: boolean;
}

const PROVIDERS: ProviderInfo[] = [
  {
    key: "anthropic",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    defaultModel: "claude-haiku-5-5",
    seesImageUrls: true,
  },
  {
    key: "openai",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-5.4-mini",
    seesImageUrls: true,
  },
  {
    key: "gemini",
    apiKeyEnv: "GEMINI_API_KEY",
    defaultModel: "gemini-2.5-flash",
    seesImageUrls: false,
  },
];

export function textProvider(
  env: NodeJS.ProcessEnv = process.env,
): ProviderInfo | null {
  const configured = PROVIDERS.filter((p) => Boolean(env[p.apiKeyEnv]));
  const chosen = configured.find((p) => p.key === env.AI_FIX_PROVIDER);
  return chosen ?? configured[0] ?? null;
}

/** True once an AI key is set, so the Fixes pages can offer AI drafts. */
export function aiDraftsAvailable(): boolean {
  return textProvider() !== null;
}

export interface TextRequest {
  system: string;
  user: string;
  imageUrls?: string[];
  maxTokens?: number;
}

export interface TextReply {
  text: string;
  model: string;
}

export async function generateText(request: TextRequest): Promise<TextReply> {
  const provider = textProvider();
  if (!provider) throw new EngineError("No AI key is set", 0);
  const apiKey = process.env[provider.apiKeyEnv] as string;
  const model = process.env.AI_FIX_MODEL || provider.defaultModel;
  const images = provider.seesImageUrls
    ? (request.imageUrls ?? []).slice(0, 10)
    : [];
  const maxTokens = request.maxTokens ?? 1500;

  switch (provider.key) {
    case "anthropic": {
      const body = (await postJson(
        "https://api.anthropic.com/v1/messages",
        { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        {
          model,
          max_tokens: maxTokens,
          system: request.system,
          messages: [
            {
              role: "user",
              content: [
                ...images.map((url) => ({
                  type: "image",
                  source: { type: "url", url },
                })),
                { type: "text", text: request.user },
              ],
            },
          ],
        },
      )) as { content?: { type: string; text?: string }[] };
      const text = (body.content ?? [])
        .filter((c) => c.type === "text")
        .map((c) => c.text ?? "")
        .join("");
      return { text, model };
    }
    case "openai": {
      const body = (await postJson(
        "https://api.openai.com/v1/responses",
        { Authorization: `Bearer ${apiKey}` },
        {
          model,
          instructions: request.system,
          max_output_tokens: maxTokens * 3, // reasoning models spend tokens before answering
          input: [
            {
              role: "user",
              content: [
                { type: "input_text", text: request.user },
                ...images.map((url) => ({
                  type: "input_image",
                  image_url: url,
                })),
              ],
            },
          ],
        },
      )) as {
        output?: {
          type: string;
          content?: { type: string; text?: string }[];
        }[];
      };
      const text = (body.output ?? [])
        .filter((o) => o.type === "message")
        .flatMap((o) => o.content ?? [])
        .filter((c) => c.type === "output_text")
        .map((c) => c.text ?? "")
        .join("");
      return { text, model };
    }
    case "gemini": {
      const body = (await postJson(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        { "x-goog-api-key": apiKey },
        {
          systemInstruction: { parts: [{ text: request.system }] },
          contents: [{ role: "user", parts: [{ text: request.user }] }],
          generationConfig: {
            responseMimeType: "application/json",
            maxOutputTokens: maxTokens * 3,
          },
        },
      )) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const text = (body.candidates?.[0]?.content?.parts ?? [])
        .map((p) => p.text ?? "")
        .join("");
      return { text, model };
    }
  }
}
