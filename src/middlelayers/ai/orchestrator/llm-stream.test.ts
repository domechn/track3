import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { callLlm } from "./llm";
import type { LlmCallParams } from "./types";

// The orchestrator talks to a real (fake) HTTP server here, so the idle
// timeout is exercised against actual chunked network reads.
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
}));

let server: Server;
let base = "";
const open = new Set<ServerResponse>();

function sse(res: ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.flushHeaders();
}

function chunk(res: ServerResponse, delta: Record<string, unknown>) {
  res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    open.add(res);
    res.on("close", () => open.delete(res));
    const path = req.url ?? "";
    req.resume();
    req.on("end", () => {
      if (path.startsWith("/slow/")) {
        // 12 pieces, 80 ms apart: ~1 s in total, far beyond the 300 ms idle window.
        sse(res);
        let i = 0;
        const timer = setInterval(() => {
          if (i < 2) chunk(res, { reasoning_content: "thinking " });
          else if (i < 12) chunk(res, { content: `part${i} ` });
          else {
            res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 9 } })}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
            clearInterval(timer);
          }
          i++;
        }, 80);
        res.on("close", () => clearInterval(timer));
        return;
      }
      if (path.startsWith("/stall/")) {
        sse(res);
        chunk(res, { content: "partial " });
        return; // never sends another byte
      }
      if (path.startsWith("/hang/")) return; // never sends headers
      if (path.startsWith("/json/")) {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: "plain answer" } }] }));
        }, 50);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const res of open) res.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const params = (path: string, extra: Partial<LlmCallParams> = {}): LlmCallParams => ({
  endpoint: `${base}/${path}/v1`, apiKey: "", model: "test",
  messages: [{ role: "user", content: "hi" }],
  stream: true, firstByteTimeoutMs: 300, idleTimeoutMs: 300,
  ...extra,
});

describe("streaming orchestrator LLM calls", () => {
  it("keeps a slow stream alive past the idle window and reports deltas as they arrive", async () => {
    const deltas: Array<{ text: string; at: number }> = [];
    const started = Date.now();
    const result = await callLlm(params("slow", {
      onDelta: (text) => deltas.push({ text, at: Date.now() }),
    }));
    const elapsed = Date.now() - started;
    expect(result).toMatchObject({ ok: true, usage: { promptTokens: 7, completionTokens: 9 } });
    expect(result.content).toBe(Array.from({ length: 10 }, (_, i) => `part${i + 2} `).join(""));
    expect(elapsed).toBeGreaterThan(600);
    expect(deltas.length).toBeGreaterThan(5);
    expect(deltas[0].at - started).toBeLessThan(elapsed - 300);
  });

  it("does not stream through a fixed total timeout: the same server breaks a 300 ms non-streaming call", async () => {
    const result = await callLlm(params("slow", { stream: false }), 300);
    expect(result).toMatchObject({ ok: false, error: "LLM call timed out" });
  });

  it("fails with a timeout when the stream goes idle and keeps the partial text", async () => {
    const result = await callLlm(params("stall"));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/timed out/i);
    expect(result.content).toBe("partial ");
  });

  it("times out when no response starts", async () => {
    const result = await callLlm(params("hang"));
    expect(result).toMatchObject({ ok: false });
    expect(result.error).toMatch(/timed out/i);
  });

  it("works with a custom provider that ignores stream and returns JSON", async () => {
    const deltas: string[] = [];
    const result = await callLlm(params("json", { onDelta: (d) => deltas.push(d) }));
    expect(result).toMatchObject({ ok: true, content: "plain answer" });
    expect(deltas).toEqual(["plain answer"]);
  });

  it("stops promptly when the caller cancels mid-stream", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = callLlm(params("slow", {
      signal: controller.signal, idleTimeoutMs: 5_000, firstByteTimeoutMs: 5_000,
      onDelta: () => controller.abort(),
    }));
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.error).toBe("aborted");
    expect(Date.now() - started).toBeLessThan(900);
  });
});
