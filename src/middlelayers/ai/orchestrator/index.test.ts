import { beforeEach, expect, it, vi } from "vitest";
import { orchestrateQuery } from "./index";
import { fetch } from "@tauri-apps/plugin-http";
import { runSkill } from "../tools";
import { SYNTHESIS_FAILED_PREFIX } from "./types";

vi.mock("../tools", () => ({ runSkill: vi.fn() }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));

beforeEach(() => {
  vi.mocked(fetch).mockReset();
  vi.mocked(runSkill).mockReset();
});

it("tells synthesis when one planned skill failed", async () => {
  vi.mocked(runSkill).mockImplementation(async (name) =>
    name === "asset_snapshot"
      ? { ok: true, result: { data: { total: 10 }, text: "Total is 10" } }
      : { ok: false, error: "Price source unavailable" },
  );
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
    choices: [{ message: { content: "The total is 10; price data is unavailable." } }],
  }), { headers: { "content-type": "application/json" } }) as any);
  const events = [];
  for await (const event of orchestrateQuery({
    endpoint: "https://example.com/v1", apiKey: "", model: "test",
    baseCurrency: { currency: "USD", rate: 1, alias: "USD", symbol: "$" },
    skipAnalyzer: true,
    planOverride: {
      query: "value and prices", requiresRefinement: false, maxOptimizerRounds: 0,
      tasks: [
        { id: "t1", skillName: "asset_snapshot", args: {}, description: "Holdings", dependsOn: [] },
        { id: "t2", skillName: "market_price", args: {}, description: "Prices", dependsOn: [] },
      ],
    },
  }, "value and prices", "")) events.push(event);
  expect(events.some((event) => event.kind === "agent_error")).toBe(true);
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
  expect(JSON.stringify(body.messages)).toContain("Price source unavailable");
});

it("passes advanced headers to synthesis", async () => {
  vi.mocked(runSkill).mockResolvedValue({ ok: true, result: { data: { total: 10 }, text: "Total is 10" } });
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
    choices: [{ message: { content: "Total is 10." } }],
  }), { headers: { "content-type": "application/json" } }) as any);
  for await (const _event of orchestrateQuery({
    endpoint: "https://example.com/v1", apiKey: "", model: "test",
    advanced: { headers: { "x-model-access": "access-value" } },
    baseCurrency: { currency: "USD", rate: 1, alias: "USD", symbol: "$" },
    skipAnalyzer: true,
    planOverride: {
      query: "value", requiresRefinement: false, maxOptimizerRounds: 0,
      tasks: [{ id: "t1", skillName: "asset_snapshot", args: {}, description: "Holdings", dependsOn: [] }],
    },
  }, "value", "")) { /* drain */ }
  expect(vi.mocked(fetch).mock.calls[0]?.[1]?.headers).toMatchObject({ "x-model-access": "access-value" });
});

function sseResponse(pieces: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  }), { headers: { "content-type": "text/event-stream" } });
}

const singlePlan = {
  query: "value", requiresRefinement: false, maxOptimizerRounds: 0,
  tasks: [{ id: "t1", skillName: "asset_snapshot", args: {}, description: "Holdings", dependsOn: [] }],
};
const baseOptions = {
  endpoint: "https://example.com/v1", apiKey: "", model: "test",
  baseCurrency: { currency: "USD", rate: 1, alias: "USD", symbol: "$" },
  skipAnalyzer: true,
};

it("streams the synthesized answer into text events as it arrives", async () => {
  vi.mocked(runSkill).mockResolvedValue({ ok: true, result: { data: { total: 10 }, text: "Total is 10" } });
  vi.mocked(fetch).mockResolvedValue(sseResponse(["Your ", "total ", "is 10."]) as any);
  const events = [];
  for await (const event of orchestrateQuery({ ...baseOptions, planOverride: singlePlan }, "value", "")) events.push(event);
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
  expect(body.stream).toBe(true);
  const kinds = events.map((event) => event.kind);
  expect(kinds.indexOf("synthesizing")).toBeLessThan(kinds.indexOf("text"));
  const text = events.flatMap((event) => event.kind === "text" ? [event.delta] : []).join("");
  expect(text).toBe("Your total is 10.");
  expect(kinds.at(-1)).toBe("done");
});

it("reports a failed synthesis as a synthesis error instead of raw tool text", async () => {
  vi.mocked(runSkill).mockResolvedValue({ ok: true, result: { data: { total: 10 }, text: "Total is 10" } });
  vi.mocked(fetch).mockResolvedValue(new Response("upstream busy", { status: 503 }) as any);
  const events = [];
  for await (const event of orchestrateQuery({ ...baseOptions, planOverride: singlePlan }, "value", "")) events.push(event);
  const error = events.find((event) => event.kind === "error");
  expect(error).toMatchObject({ kind: "error" });
  expect(error?.kind === "error" && error.message.startsWith(SYNTHESIS_FAILED_PREFIX)).toBe(true);
  expect(events.some((event) => event.kind === "text" && event.delta.includes("Total is 10"))).toBe(false);
  expect(events.at(-1)?.kind).toBe("done");
});

it("keeps the streamed draft visible and replaces it once refinement succeeds", async () => {
  vi.mocked(runSkill).mockResolvedValue({ ok: true, result: { data: { total: 10 }, text: "Total is 10" } });
  vi.mocked(fetch)
    .mockResolvedValueOnce(sseResponse(["Draft ", "answer about the total."]) as any)
    .mockResolvedValueOnce(sseResponse(["Improved answer about the total of 10."]) as any);
  const events = [];
  for await (const event of orchestrateQuery({
    ...baseOptions,
    planOverride: {
      query: "value", requiresRefinement: true, maxOptimizerRounds: 1,
      tasks: [
        { id: "t1", skillName: "asset_snapshot", args: {}, description: "Holdings", dependsOn: [] },
        { id: "t2", skillName: "market_price", args: {}, description: "Prices", dependsOn: [] },
      ],
    },
  }, "value", "")) events.push(event);
  const draft = events.flatMap((event) => event.kind === "text" ? [event.delta] : []).join("");
  expect(draft).toBe("Draft answer about the total.");
  expect(events.filter((event) => event.kind === "text_replace")).toEqual([
    { kind: "text_replace", text: "Improved answer about the total of 10." },
  ]);
});
