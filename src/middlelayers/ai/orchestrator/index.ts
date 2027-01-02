// Orchestrator — main entry point
//
// Implements the SQ/EQ pattern inspired by Codex:
//   Submit tasks (SQ) → Orchestrator processes → Consume events (EQ)
//
// The orchestrator decides whether a query needs full orchestration
// (analysis → parallel execution → synthesis → refinement) or can
// fall through to the normal tool-calling loop.
//
// Usage from useChat:
//   const events = orchestrateQuery({ endpoint, apiKey, model, ... }, query);
//   for await (const ev of events) { /* dispatch to UI */ }

import { analyzeQuery } from "./analyzer";
import { executePlan } from "./scheduler";
import { synthesizeResults } from "./synthesizer";
import type { SynthesisOutput } from "./synthesizer";
import { refineOutput, shouldOptimize } from "./optimizer";
import { SYNTHESIS_FAILED_PREFIX } from "./types";
import type {
  AnalysisPlan,
  LlmCallParams,
  OrchestratorEvent,
  OrchestratorOptions,
  SubTaskResult,
} from "./types";

// ── Top-level API ──

/**
 * Analyse a user query and produce orchestration events.
 *
 * The caller (e.g. useChat.send) consumes these events and maps them
 * to UI blocks (agent status, text, chart, error, done).
 *
 * When the yield is empty (no analysis → no tasks) the caller should
 * fall back to the normal tool-calling loop.
 */
export async function* orchestrateQuery(
  options: OrchestratorOptions,
  query: string,
  historySnapshot: string,
): AsyncGenerator<OrchestratorEvent> {
  if (options.signal?.aborted) {
    yield { kind: "done" };
    return;
  }

  // ── 1. Analyse ──
  let plan: AnalysisPlan;

  if (options.skipAnalyzer && options.planOverride) {
    plan = options.planOverride;
  } else {
    const llmParams = llmParamsFromOptions(options);
    plan = await analyzeQuery(llmParams, query, historySnapshot);
  }

  // If the query is simple (no tasks), let the caller handle it the
  // normal way.  Yield nothing so the caller detects this case.
  if (plan.tasks.length === 0) {
    return;
  }

  if (options.signal?.aborted) {
    yield { kind: "done" };
    return;
  }

  // ── 2. Execute (parallel scheduling) ──
  const ctx = {
    baseCurrency: {
      alias: options.baseCurrency.alias ?? "",
      symbol: options.baseCurrency.symbol ?? "",
      currency: options.baseCurrency.currency,
      rate: options.baseCurrency.rate,
    },
    signal: options.signal,
  };

  const collectedResults: SubTaskResult[] = [];

  for await (const ev of executePlan(plan, ctx, options.signal)) {
    yield ev;
    if (ev.kind === "agent_complete") {
      collectedResults.push(ev.result);
    }
    if (ev.kind === "agent_error") {
      collectedResults.push({
        id: ev.taskId, skillName: ev.skillName, status: "failed",
        description: ev.description, error: ev.error,
      });
    }
  }

  if (options.signal?.aborted) {
    yield { kind: "done" };
    return;
  }

  // ── 3. Synthesize (streamed into the chat as it arrives) ──
  yield { kind: "synthesizing" };

  const llmParams = llmParamsFromOptions(options);
  const synthesis = withDeltas<SynthesisOutput>((onDelta) => synthesizeResults(
    llmParams,
    plan,
    collectedResults,
    { historySnapshot, contextSize: options.contextSize, onDelta },
  ));
  let synth: SynthesisOutput;
  while (true) {
    const step = await synthesis.next();
    if (step.done) {
      synth = step.value;
      break;
    }
    if (!options.signal?.aborted) yield { kind: "text", delta: step.value };
  }

  if (options.signal?.aborted) {
    yield { kind: "done" };
    return;
  }

  if (!synth.ok) {
    // Keep whatever streamed; the chat turns this into a localized
    // failure notice with a retry button.
    yield { kind: "error", message: `${SYNTHESIS_FAILED_PREFIX} ${synth.error ?? "unknown error"}` };
    yield { kind: "done" };
    return;
  }

  // ── 4. Optimize (self-critique loop) ──
  const optimize = shouldOptimize(plan);
  let finalText = synth.text;

  if (optimize && finalText.trim()) {
    const maxRounds = Math.max(1, Math.min(3, plan.maxOptimizerRounds));
    const totalRounds = maxRounds;

    for (let round = 0; round < maxRounds; round++) {
      if (options.signal?.aborted) break;
      yield { kind: "optimizing", round: round + 1, totalRounds };

      const optResult = await refineOutput(
        llmParams,
        plan,
        finalText,
        collectedResults,
        1,
        { historySnapshot, contextSize: options.contextSize },
      );

      if (options.signal?.aborted) break;
      if (optResult.text.trim()) {
        finalText = optResult.text;
      }
    }
  }

  if (options.signal?.aborted) {
    yield { kind: "done" };
    return;
  }

  // ── 5. Final text ──
  if (!finalText.trim()) {
    const fallback =
      "I analysed your portfolio but couldn't generate a summary. The data is available in the agent results above.";
    yield synth.streamed ? { kind: "text_replace", text: fallback } : { kind: "text", delta: fallback };
  } else if (!synth.streamed) {
    yield { kind: "text", delta: finalText };
  } else if (finalText !== synth.text) {
    yield { kind: "text_replace", text: finalText };
  }

  yield { kind: "done" };
}

/**
 * Run `run` and yield the text it reports through `onDelta` while it is
 * still working; pieces that arrive between two reads are joined. The
 * generator's return value is the result of `run`.
 */
async function* withDeltas<T>(
  run: (onDelta: (delta: string) => void) => Promise<T>,
): AsyncGenerator<string, T> {
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  let outcome: { ok: true; value: T } | { ok: false; error: unknown } | undefined;
  run((delta) => {
    queue.push(delta);
    wake?.();
  }).then(
    (value) => { outcome = { ok: true, value }; },
    (error) => { outcome = { ok: false, error }; },
  ).finally(() => {
    finished = true;
    wake?.();
  });
  while (true) {
    if (queue.length > 0) {
      yield queue.splice(0).join("");
      continue;
    }
    if (finished) break;
    await new Promise<void>((resolve) => { wake = resolve; });
    wake = undefined;
  }
  if (!outcome || !outcome.ok) throw outcome?.error;
  return outcome.value;
}


function llmParamsFromOptions(options: OrchestratorOptions): LlmCallParams {
  return {
    endpoint: options.endpoint,
    apiKey: options.apiKey,
    secrets: options.secrets,
    model: options.model,
    advanced: options.advanced,
    messages: [],
    signal: options.signal,
    onUsage: options.onUsage,
  };
}
