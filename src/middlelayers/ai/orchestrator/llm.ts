// LLM helper for the orchestrator.
// Short calls (planning, summaries) use a plain request with a total
// timeout. Long answers (synthesis, refinement) pass `stream: true`: they
// reuse the chat provider's streaming reader, whose timer resets on every
// chunk, so a slow but live model is never cut off at a fixed deadline.

import { userEndpointFetch as fetch } from "@/middlelayers/user-endpoint-fetch";
import { getCurrentUA } from "@/middlelayers/datafetch/utils/http";
import { RESERVED_HEADERS } from "@/middlelayers/configuration";
import { estimateMessages, estimateTokens, parseUsage } from "../budget";
import { redactSecrets } from "../../security/redact";
import { streamChatCompletion } from "../provider";
import type { ProviderMessage } from "../types";
import type { LlmCallParams, LlmCallResult } from "./types";

/**
 * Make a chat completion call and return the full response. Without
 * `params.stream` the whole call has `timeoutMs` (default 30 s); with it
 * only a stalled response times out (see `LlmCallParams.stream`).
 */
export async function callLlm(
  params: LlmCallParams,
  timeoutMs = 30_000,
): Promise<LlmCallResult> {
  const invalid = validateEndpoint(params.endpoint);
  if (invalid) return { content: "", ok: false, error: invalid };
  if (params.stream) return streamLlm(params);
  const endpoint = (params.endpoint ?? "").trim().replace(/\/+$/, "");
  const url = endpoint.endsWith("/chat/completions")
    ? endpoint
    : `${endpoint}/chat/completions`;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": getCurrentUA(),
  };
  if (params.apiKey) {
    headers.authorization = `Bearer ${params.apiKey}`;
  }
  for (const [key, value] of Object.entries(params.advanced?.headers ?? {})) {
    if (typeof value === "string" && !RESERVED_HEADERS.has(key.toLowerCase())) {
      headers[key] = value;
    }
  }

  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    stream: false,
  };
  if (typeof params.advanced?.top_p === "number") body.top_p = params.advanced.top_p;
  for (const [key, value] of Object.entries(params.advanced?.extraBody ?? {})) {
    if (!["model", "messages", "stream", "stream_options", "tools", "tool_choice"].includes(key)) body[key] = value;
  }
  const temperature = params.temperature ?? params.advanced?.temperature;
  if (typeof temperature === "number") body.temperature = temperature;

  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  params.signal?.addEventListener("abort", onAbort, { once: true });
  if (params.signal?.aborted) controller.abort();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    } as any);

    if (!resp.ok) {
      const text = await safeReadText(resp);
      return {
        content: "",
        ok: false,
        error: redactSecrets(`LLM call failed (${resp.status}): ${text}`, [params.apiKey, ...(params.secrets ?? [])]),
      };
    }

    const json: any = await resp.json();
    const choice = json?.choices?.[0];
    const content: unknown = choice?.message?.content;
    if (typeof content !== "string") {
      return { content: "", ok: false, error: "LLM response did not contain text" };
    }
    const usage = parseUsage(json?.usage) ?? {
      promptTokens: estimateMessages(params.messages as import("../types").ProviderMessage[]),
      completionTokens: estimateTokens(content),
      source: "estimated" as const,
    };
    params.onUsage?.(usage);
    return { content, ok: true, usage };
  } catch (err: any) {
    if (timedOut) {
      return { content: "", ok: false, error: "LLM call timed out" };
    }
    return { content: "", ok: false, error: redactSecrets(err?.message ?? String(err), [params.apiKey, ...(params.secrets ?? [])]) };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener("abort", onAbort);
  }
}

function validateEndpoint(raw: string): string | undefined {
  const endpoint = (raw ?? "").trim().replace(/\/+$/, "");
  if (!endpoint) return "Endpoint is empty";
  // Validate URL scheme: only http(s) allowed
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return "Endpoint is not a valid URL";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Endpoint must use http or https scheme";
  }
  return undefined;
}

async function streamLlm(params: LlmCallParams): Promise<LlmCallResult> {
  const secrets = [params.apiKey, ...(params.secrets ?? [])];
  const temperature = params.temperature ?? params.advanced?.temperature;
  const messages = params.messages as ProviderMessage[];
  let content = "";
  let usage: LlmCallResult["usage"];
  let error: string | undefined;
  try {
    for await (const ev of streamChatCompletion({
      endpoint: params.endpoint,
      apiKey: params.apiKey,
      model: params.model,
      messages,
      signal: params.signal,
      advanced: typeof temperature === "number" ? { ...params.advanced, temperature } : params.advanced,
      firstByteTimeoutMs: params.firstByteTimeoutMs,
      idleTimeoutMs: params.idleTimeoutMs,
    })) {
      if (ev.kind === "text") {
        content += ev.delta;
        params.onDelta?.(ev.delta);
      } else if (ev.kind === "usage") {
        usage = ev.usage;
      } else if (ev.kind === "error") {
        error ??= ev.message;
      } else if (ev.kind === "done") {
        break;
      }
    }
  } catch (err: any) {
    error ??= err?.message ?? String(err);
  }
  if (params.signal?.aborted) return { content, ok: false, error: "aborted" };
  if (error) return { content, ok: false, error: redactSecrets(error, secrets) };
  if (!content) return { content, ok: false, error: "LLM response did not contain text" };
  usage ??= {
    promptTokens: estimateMessages(messages),
    completionTokens: estimateTokens(content),
    source: "estimated" as const,
  };
  params.onUsage?.(usage);
  return { content, ok: true, usage };
}

async function safeReadText(resp: Response): Promise<string> {
  try {
    return (await resp.text()).slice(0, 1000);
  } catch {
    return "";
  }
}
