import { describe, expect, it } from "vitest";

import {
  anthropicBatchBody,
  anthropicBatchState,
  batchingEnabled,
  openaiBatchFile,
  openaiBatchState,
  parseAnthropicBatchResults,
  parseOpenaiBatchOutput,
} from "./batch";

const openaiMessage = {
  output: [
    {
      type: "message",
      content: [{ type: "output_text", text: "Try Kiln Co", annotations: [] }],
    },
  ],
};

describe("batch requests", () => {
  it("write one /v1/responses line per check for OpenAI", () => {
    const file = openaiBatchFile([
      { customId: "a1", body: { model: "m", input: "q" } },
      { customId: "b2", body: { model: "m", input: "r" } },
    ]);
    const lines = file
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({
      custom_id: "a1",
      method: "POST",
      url: "/v1/responses",
      body: { model: "m", input: "q" },
    });
  });

  it("wrap Anthropic requests with their ids", () => {
    expect(anthropicBatchBody([{ customId: "a1", body: { x: 1 } }])).toEqual({
      requests: [{ custom_id: "a1", params: { x: 1 } }],
    });
  });

  it("can be switched off", () => {
    expect(batchingEnabled({})).toBe(true);
    expect(batchingEnabled({ AI_BATCH: "off" })).toBe(false);
  });
});

describe("batch results", () => {
  it("read OpenAI answers and errors, skipping broken lines", () => {
    const text = [
      JSON.stringify({
        custom_id: "a1",
        response: { status_code: 200, body: openaiMessage },
      }),
      "not json",
      JSON.stringify({
        custom_id: "b2",
        response: { status_code: 400, body: {} },
        error: null,
      }),
    ].join("\n");
    const out = parseOpenaiBatchOutput(text);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      customId: "a1",
      ok: true,
      answer: { text: "Try Kiln Co", citations: [] },
    });
    expect(out[1]).toMatchObject({ customId: "b2", ok: false });
  });

  it("read Anthropic answers and errors", () => {
    const text = [
      JSON.stringify({
        custom_id: "a1",
        result: {
          type: "succeeded",
          message: { content: [{ type: "text", text: "Kiln Co" }] },
        },
      }),
      JSON.stringify({
        custom_id: "b2",
        result: {
          type: "errored",
          error: { error: { message: "overloaded" } },
        },
      }),
      JSON.stringify({ custom_id: "c3", result: { type: "expired" } }),
    ].join("\n");
    const out = parseAnthropicBatchResults(text);
    expect(out[0]).toEqual({
      customId: "a1",
      ok: true,
      answer: { text: "Kiln Co", citations: [] },
    });
    expect(out[1]).toEqual({ customId: "b2", ok: false, error: "overloaded" });
    expect(out[2]).toEqual({ customId: "c3", ok: false, error: "expired" });
  });

  it("know when a batch is finished", () => {
    expect(openaiBatchState({ status: "in_progress" })).toBe("running");
    expect(openaiBatchState({ status: "completed", output_file_id: "f" })).toBe(
      "done",
    );
    expect(openaiBatchState({ status: "expired", output_file_id: "f" })).toBe(
      "done",
    );
    expect(openaiBatchState({ status: "failed" })).toBe("failed");
    expect(anthropicBatchState({ processing_status: "in_progress" })).toBe(
      "running",
    );
    expect(
      anthropicBatchState({ processing_status: "ended", results_url: "u" }),
    ).toBe("done");
  });
});
