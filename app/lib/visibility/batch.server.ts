// Submits the regular model-only checks to the OpenAI and Anthropic Batch APIs
// and records the answers when they come back. Anything a batch can't answer
// (an error, a missing line, a batch that fails or takes too long) falls back
// to a normal check on the visibility queue, so no check is ever lost.

import db from "../../db.server";
import { jobId } from "../queue.server";
import {
  BATCH_ENGINES,
  anthropicBatchBody,
  anthropicBatchState,
  batchingEnabled,
  openaiBatchFile,
  openaiBatchState,
  parseAnthropicBatchResults,
  parseOpenaiBatchOutput,
  type BatchOutcome,
  type BatchRequest,
} from "./batch";
import {
  ENGINES,
  anthropicRequest,
  openaiRequest,
  type EngineKey,
} from "./engines";
import { modelFor } from "./engines.server";
import type { Market } from "../markets";
import { marketFor, recordAnswer, visibilityQueue } from "./visibility.server";

const MAX_ITEMS_PER_BATCH = 5000;
const GIVE_UP_AFTER_MS = 30 * 3600_000; // providers promise 24 h
const TIMEOUT_MS = 120_000;

interface Item {
  id: string;
  shop: string;
  promptId: string;
  engine: string;
  key: string;
}

async function call(
  url: string,
  init: RequestInit & { headers: Record<string, string> },
): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`HTTP ${response.status}: ${detail}`);
  }
  return response;
}

function anthropicHeaders(apiKey: string) {
  return {
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
  };
}

// ---------------------------------------------------------------------------
// Submitting (worker, hourly)
// ---------------------------------------------------------------------------

export async function submitBatches() {
  if (!batchingEnabled(process.env)) {
    // Batching was switched off: run anything still waiting the normal way.
    const waiting: Item[] = await db.aiBatchItem.findMany({
      where: { status: "PENDING" },
      take: MAX_ITEMS_PER_BATCH,
    });
    await fallBack(waiting, "batching off");
    return { submitted: 0 };
  }
  let submitted = 0;
  for (const key of BATCH_ENGINES) {
    const engine = ENGINES.find((e) => e.key === key)!;
    const apiKey = process.env[engine.apiKeyEnv];
    const pending: Item[] = await db.aiBatchItem.findMany({
      where: { engine: key, status: "PENDING" },
      orderBy: { createdAt: "asc" },
      take: MAX_ITEMS_PER_BATCH,
    });
    if (!pending.length) continue;
    if (!apiKey) {
      // Key removed since the checks were queued: nothing can answer them.
      await db.aiBatchItem.updateMany({
        where: { id: { in: pending.map((i) => i.id) } },
        data: { status: "SKIPPED" },
      });
      continue;
    }
    // Claim them, so a second run can't submit the same items.
    const claimed = await db.aiBatchItem.updateMany({
      where: { id: { in: pending.map((i) => i.id) }, status: "PENDING" },
      data: { status: "SUBMITTING" },
    });
    if (claimed.count === 0) continue;

    const requests = await buildRequests(key, modelFor(engine), pending);
    if (!requests.length) continue;
    const ids = requests.map((r) => r.customId);
    const batch = await db.aiBatch.create({
      data: { engine: key, status: "SUBMITTING", itemCount: ids.length },
    });
    try {
      const providerBatchId =
        key === "chatgpt"
          ? await submitOpenai(apiKey, requests)
          : await submitAnthropic(apiKey, requests);
      await db.$transaction([
        db.aiBatch.update({
          where: { id: batch.id },
          data: { providerBatchId, status: "RUNNING" },
        }),
        db.aiBatchItem.updateMany({
          where: { id: { in: ids } },
          data: { status: "SUBMITTED", batchId: batch.id },
        }),
      ]);
      submitted += ids.length;
    } catch (error) {
      console.error(`[batch] ${key} submit failed:`, error);
      await db.aiBatch.update({
        where: { id: batch.id },
        data: {
          status: "FAILED",
          error: String(error).slice(0, 500),
          finishedAt: new Date(),
        },
      });
      await fallBack(
        pending.filter((i) => ids.includes(i.id)),
        "submit failed",
      );
    }
  }
  return { submitted };
}

async function buildRequests(
  key: EngineKey,
  model: string,
  items: Item[],
): Promise<BatchRequest[]> {
  const prompts: {
    id: string;
    text: string;
    country: string | null;
    language: string | null;
  }[] = await db.trackedPrompt.findMany({
    where: {
      id: { in: [...new Set(items.map((i) => i.promptId))] },
      active: true,
    },
    select: { id: true, text: true, country: true, language: true },
  });
  const byId = new Map(prompts.map((p) => [p.id, p]));
  const gone = items.filter((i) => !byId.has(i.promptId));
  if (gone.length) {
    await db.aiBatchItem.updateMany({
      where: { id: { in: gone.map((i) => i.id) } },
      data: { status: "SKIPPED" },
    });
  }
  const markets = new Map<string, Market | null>();
  const requests: BatchRequest[] = [];
  for (const item of items) {
    const prompt = byId.get(item.promptId);
    if (!prompt) continue;
    const marketKey = `${item.shop}|${prompt.country}|${prompt.language}`;
    if (!markets.has(marketKey))
      markets.set(marketKey, await marketFor(item.shop, prompt));
    const market = markets.get(marketKey) ?? null;
    requests.push({
      customId: item.id,
      body:
        key === "chatgpt"
          ? openaiRequest(model, prompt.text, market, "model")
          : anthropicRequest(model, prompt.text, market, "model"),
    });
  }
  return requests;
}

async function submitOpenai(apiKey: string, requests: BatchRequest[]) {
  const form = new FormData();
  form.append("purpose", "batch");
  form.append(
    "file",
    new Blob([openaiBatchFile(requests)], { type: "application/jsonl" }),
    "gemi-checks.jsonl",
  );
  const file = (await (
    await call("https://api.openai.com/v1/files", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    })
  ).json()) as { id: string };
  const batch = (await (
    await call("https://api.openai.com/v1/batches", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        input_file_id: file.id,
        endpoint: "/v1/responses",
        completion_window: "24h",
      }),
    })
  ).json()) as { id: string };
  return batch.id;
}

async function submitAnthropic(apiKey: string, requests: BatchRequest[]) {
  const batch = (await (
    await call("https://api.anthropic.com/v1/messages/batches", {
      method: "POST",
      headers: anthropicHeaders(apiKey),
      body: JSON.stringify(anthropicBatchBody(requests)),
    })
  ).json()) as { id: string };
  return batch.id;
}

// ---------------------------------------------------------------------------
// Collecting results (worker, every 15 minutes)
// ---------------------------------------------------------------------------

export async function pollBatches() {
  const running: {
    id: string;
    engine: string;
    providerBatchId: string | null;
    submittedAt: Date;
  }[] = await db.aiBatch.findMany({ where: { status: "RUNNING" } });
  let recorded = 0;
  for (const batch of running) {
    const engine = ENGINES.find((e) => e.key === batch.engine);
    const apiKey = engine ? process.env[engine.apiKeyEnv] : undefined;
    try {
      if (!apiKey || !batch.providerBatchId) throw new Error("no API key");
      const result =
        batch.engine === "chatgpt"
          ? await readOpenai(apiKey, batch.providerBatchId)
          : await readAnthropic(apiKey, batch.providerBatchId);
      if (result.state === "running") {
        if (Date.now() - batch.submittedAt.getTime() > GIVE_UP_AFTER_MS)
          await finish(batch.id, "EXPIRED", [], "took longer than 30 hours");
        continue;
      }
      recorded += await finish(
        batch.id,
        result.state === "done" ? "DONE" : "FAILED",
        result.outcomes,
      );
    } catch (error) {
      console.error(`[batch] poll ${batch.id} failed:`, error);
      if (Date.now() - batch.submittedAt.getTime() > GIVE_UP_AFTER_MS)
        await finish(batch.id, "FAILED", [], String(error));
    }
  }
  return { batches: running.length, recorded };
}

async function readOpenai(apiKey: string, id: string) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const batch = (await (
    await call(`https://api.openai.com/v1/batches/${id}`, { headers })
  ).json()) as {
    status?: string;
    output_file_id?: string | null;
    error_file_id?: string | null;
  };
  const state = openaiBatchState(batch);
  const outcomes: BatchOutcome[] = [];
  if (state === "done") {
    for (const fileId of [batch.output_file_id, batch.error_file_id]) {
      if (!fileId) continue;
      const text = await (
        await call(`https://api.openai.com/v1/files/${fileId}/content`, {
          headers,
        })
      ).text();
      outcomes.push(...parseOpenaiBatchOutput(text));
    }
  }
  return { state, outcomes };
}

async function readAnthropic(apiKey: string, id: string) {
  const headers = anthropicHeaders(apiKey);
  const batch = (await (
    await call(`https://api.anthropic.com/v1/messages/batches/${id}`, {
      headers,
    })
  ).json()) as { processing_status?: string; results_url?: string | null };
  const state = anthropicBatchState(batch);
  const outcomes: BatchOutcome[] = [];
  if (state === "done" && batch.results_url) {
    const text = await (await call(batch.results_url, { headers })).text();
    outcomes.push(...parseAnthropicBatchResults(text));
  }
  return { state, outcomes };
}

/** Records the answers; everything else in the batch runs the normal way. */
async function finish(
  batchId: string,
  status: "DONE" | "FAILED" | "EXPIRED",
  outcomes: BatchOutcome[],
  error?: string,
): Promise<number> {
  const items: Item[] = await db.aiBatchItem.findMany({
    where: { batchId, status: "SUBMITTED" },
  });
  const byId = new Map(items.map((i) => [i.id, i]));
  const active = new Set(
    (
      await db.trackedPrompt.findMany({
        where: {
          id: { in: [...new Set(items.map((i) => i.promptId))] },
          active: true,
        },
        select: { id: true },
      })
    ).map((p: { id: string }) => p.id),
  );
  const answered = new Set<string>();
  let recorded = 0;
  for (const outcome of outcomes) {
    const item = byId.get(outcome.customId);
    if (!item || !outcome.ok || answered.has(item.id)) continue;
    answered.add(item.id);
    if (!active.has(item.promptId)) continue; // removed meanwhile
    try {
      await recordAnswer(
        item.shop,
        item.promptId,
        item.engine as EngineKey,
        "model",
        outcome.answer,
      );
      recorded++;
    } catch (e) {
      console.error("[batch] record failed:", e);
      answered.delete(item.id);
    }
  }
  if (answered.size) {
    await db.aiBatchItem.updateMany({
      where: { id: { in: [...answered] } },
      data: { status: "DONE" },
    });
  }
  await fallBack(
    items.filter((i) => !answered.has(i.id) && active.has(i.promptId)),
    "not answered in batch",
  );
  await db.aiBatch.update({
    where: { id: batchId },
    data: {
      status,
      finishedAt: new Date(),
      ...(error ? { error: error.slice(0, 500) } : {}),
    },
  });
  return recorded;
}

/** Runs items as normal checks on the visibility queue (already counted). */
async function fallBack(items: Item[], reason: string) {
  if (!items.length) return;
  console.warn(`[batch] ${items.length} checks run normally: ${reason}`);
  await visibilityQueue().addBulk(
    items.map((item) => ({
      name: "visibilityRun",
      data: {
        shop: item.shop,
        promptId: item.promptId,
        engine: item.engine,
        mode: "model",
      },
      opts: { jobId: jobId("vis", item.key, "fallback") },
    })),
  );
  await db.aiBatchItem.updateMany({
    where: { id: { in: items.map((i) => i.id) } },
    data: { status: "FALLBACK" },
  });
}
