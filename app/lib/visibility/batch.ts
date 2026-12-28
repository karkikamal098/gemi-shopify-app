// Batch API helpers for the regular model-only checks. Pure: request files and
// result parsing only; the network calls are in batch.server.ts.
//
// The regular checks aren't urgent, so for ChatGPT and Claude they go through
// each provider's Batch API (answered within 24 hours, at half the price).
// Live checks and "Check now" never wait for a batch.

import {
  parseAnthropic,
  parseOpenai,
  type EngineAnswer,
  type EngineKey,
} from "./engines";

export const BATCH_ENGINES: EngineKey[] = ["chatgpt", "claude"];

/** Batching is on unless AI_BATCH=off (for example while testing). */
export function batchingEnabled(env: Record<string, string | undefined>) {
  return (env.AI_BATCH ?? "").toLowerCase() !== "off";
}

export interface BatchRequest {
  customId: string; // the AiBatchItem id: letters and digits only
  body: unknown;
}

export type BatchOutcome =
  | { customId: string; ok: true; answer: EngineAnswer }
  | { customId: string; ok: false; error: string };

function jsonLines(text: string): unknown[] {
  const rows: unknown[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      // a broken line only loses that one result; it falls back to a normal run
    }
  }
  return rows;
}

// --- OpenAI: a JSONL file of /v1/responses requests -------------------------

export function openaiBatchFile(requests: BatchRequest[]): string {
  return (
    requests
      .map((r) =>
        JSON.stringify({
          custom_id: r.customId,
          method: "POST",
          url: "/v1/responses",
          body: r.body,
        }),
      )
      .join("\n") + "\n"
  );
}

export function parseOpenaiBatchOutput(text: string): BatchOutcome[] {
  return jsonLines(text).map((row) => {
    const r = row as {
      custom_id?: string;
      response?: { status_code?: number; body?: unknown } | null;
      error?: { message?: string } | null;
    };
    const customId = String(r.custom_id ?? "");
    const status = r.response?.status_code ?? 0;
    if (status === 200 && r.response?.body) {
      return { customId, ok: true, answer: parseOpenai(r.response.body) };
    }
    return {
      customId,
      ok: false,
      error: r.error?.message ?? `HTTP ${status || "error"}`,
    };
  });
}

/** running | done (results to read) | failed (nothing to read). */
export function openaiBatchState(batch: {
  status?: string;
  output_file_id?: string | null;
  error_file_id?: string | null;
}): "running" | "done" | "failed" {
  switch (batch.status) {
    case "completed":
      return "done";
    case "expired":
    case "cancelled":
    case "failed":
      // An expired or cancelled batch keeps the answers it finished.
      return batch.output_file_id ? "done" : "failed";
    default:
      return "running";
  }
}

// --- Anthropic: Message Batches ---------------------------------------------

export function anthropicBatchBody(requests: BatchRequest[]) {
  return {
    requests: requests.map((r) => ({ custom_id: r.customId, params: r.body })),
  };
}

export function parseAnthropicBatchResults(text: string): BatchOutcome[] {
  return jsonLines(text).map((row) => {
    const r = row as {
      custom_id?: string;
      result?: {
        type?: string;
        message?: unknown;
        error?: { error?: { message?: string }; message?: string };
      };
    };
    const customId = String(r.custom_id ?? "");
    if (r.result?.type === "succeeded" && r.result.message) {
      return { customId, ok: true, answer: parseAnthropic(r.result.message) };
    }
    return {
      customId,
      ok: false,
      error:
        r.result?.error?.error?.message ??
        r.result?.error?.message ??
        r.result?.type ??
        "no result",
    };
  });
}

export function anthropicBatchState(batch: {
  processing_status?: string;
  results_url?: string | null;
}): "running" | "done" | "failed" {
  if (batch.processing_status !== "ended") return "running";
  return batch.results_url ? "done" : "failed";
}
