import type { AssistantBlock } from "./use-chat";
import { SYNTHESIS_FAILED_PREFIX } from "@/middlelayers/ai/orchestrator/types";

export type RequestError = {
  before: string;
  detail: string;
  httpStatus?: string;
  // Set when the tools ran but writing the answer failed.
  stage?: "synthesis";
  timedOut?: boolean;
};

// A failed request is stored inside the reply text as "\n\n[error] <reason>".
// The marker only counts at the start of the text or of a line, so a model
// that writes "[error]" inside a sentence is not shown as a failure.
export function splitRequestError(text: string): RequestError | null {
  const marker = /(?:^|\n)\[error\][ \t]*/i.exec(text);
  if (!marker) return null;
  const detail = text.slice(marker.index + marker[0].length).trim();
  const synthesis = detail.startsWith(SYNTHESIS_FAILED_PREFIX);
  return {
    before: text.slice(0, marker.index).trim(),
    detail,
    httpStatus: /\b(?:HTTP|status)\s+(\d{3})\b/i.exec(detail)?.[1],
    ...(synthesis ? { stage: "synthesis" as const, timedOut: /timed out/i.test(detail) } : {}),
  };
}

// Translation keys for the failure card. The desktop card adds the 429 hint
// to its generic body; the iOS card passes its own generic body.
export function requestErrorCopyKeys(
  failure: RequestError,
  genericBody = failure.httpStatus === "429" ? "fidelity.assistant.rateLimitError" : "fidelity.assistant.genericRequestError",
): { title: string; body: string } {
  if (failure.stage === "synthesis") {
    return {
      title: "fidelity.assistant.synthesisFailed",
      body: failure.httpStatus === "429" ? "fidelity.assistant.rateLimitError"
        : failure.timedOut ? "fidelity.assistant.synthesisTimeout" : "fidelity.assistant.synthesisError",
    };
  }
  return { title: "fidelity.assistant.requestFailed", body: genericBody };
}

export function isRequestError(block: AssistantBlock): boolean {
  return block.kind === "text" && splitRequestError(block.text) !== null;
}
