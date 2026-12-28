// Brand Perception: how AI assistants describe the store, summarised from the
// sentences in their answers that mention it. Pure: prompt and reply parsing.

import { cleanLine, parseJsonReply } from "../fixes/fixes";

export type Tone = "positive" | "mixed" | "negative" | "neutral";
const TONES: Tone[] = ["positive", "mixed", "negative", "neutral"];

export const MIN_MENTIONS = 3; // fewer than this isn't enough to summarise
export const MAX_MENTIONS = 60;

export interface Mention {
  engine: string; // assistant label, e.g. "ChatGPT"
  excerpt: string;
}

export interface Perception {
  summary: string;
  tone: Tone;
  praises: string[];
  concerns: string[];
}

export function buildPerceptionPrompt(storeName: string, mentions: Mention[]) {
  const quotes = mentions
    .slice(0, MAX_MENTIONS)
    .map((m) => `- [${m.engine}] ${cleanLine(m.excerpt, 400)}`)
    .join("\n");
  return {
    system:
      "You summarise how AI assistants describe an online store to shoppers. " +
      "Use only the quotes given; never add facts, guesses or advice. " +
      "Write plain, neutral English. Reply with JSON only.",
    user:
      `Store: ${storeName}\n\nSentences from AI assistants' answers that mention the store:\n${quotes}\n\n` +
      'Reply as {"summary": "two sentences on how the assistants describe the store", ' +
      '"tone": "positive" | "mixed" | "negative" | "neutral", ' +
      '"praises": ["up to 4 short phrases the assistants say in its favour"], ' +
      '"concerns": ["up to 4 short phrases about drawbacks or doubts, empty if none"]}',
  };
}

export function parsePerception(text: string): Perception {
  const json = parseJsonReply(text);
  const summary = cleanLine(String(json.summary ?? ""), 500);
  if (!summary) throw new Error("The AI reply had no summary.");
  const tone = TONES.includes(json.tone as Tone)
    ? (json.tone as Tone)
    : "neutral";
  const list = (value: unknown) =>
    (Array.isArray(value) ? value : [])
      .map((v) => cleanLine(String(v ?? ""), 80))
      .filter(Boolean)
      .slice(0, 4);
  return {
    summary,
    tone,
    praises: list(json.praises),
    concerns: list(json.concerns),
  };
}
