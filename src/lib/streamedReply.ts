// Helpers for streaming a model reply that is a JSON object while it is still being written.
//
// The follow-up agent answers with {"message": "...", "questions": [...], ...}. Readers only need
// to see `message` early; everything else (questions, stage, memory) goes through the server-side
// guards first and arrives in the final event. So while tokens stream in we decode just the
// `message` string value from the partial JSON, and the final, sanitized reply replaces it.

const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/**
 * Feed it the whole partial text each time; it returns the part of `message` not returned before.
 * Stops at `limit` characters, the length the server keeps.
 */
export function createMessageFieldReader(limit = 1000) {
  let valueStart = -1;
  let emitted = 0;
  return function read(partial: string): string {
    if (valueStart < 0) {
      valueStart = findTopLevelMessageValue(partial);
      if (valueStart < 0) return "";
    }
    let decoded = "";
    for (let i = valueStart; i < partial.length && decoded.length < limit; i++) {
      const ch = partial[i];
      if (ch === '"') break; // end of the string value
      if (ch !== "\\") {
        decoded += ch;
        continue;
      }
      const next = partial[i + 1];
      if (next === undefined) break; // escape split across chunks: wait for more
      if (next === "u") {
        const hex = partial.slice(i + 2, i + 6);
        if (hex.length < 4) break;
        decoded += String.fromCharCode(parseInt(hex, 16));
        i += 5;
        continue;
      }
      decoded += ESCAPES[next] ?? next;
      i += 1;
    }
    // a lone high surrogate may be completed by the next \u escape
    const settled = /[\uD800-\uDBFF]$/.test(decoded) ? decoded.slice(0, -1) : decoded;
    const delta = settled.slice(emitted);
    emitted = Math.max(emitted, settled.length);
    return delta;
  };
}

/**
 * Index just after the opening quote of the top-level "message" value, or -1 if it hasn't arrived.
 * Walks the JSON (a stack of open brackets) so a "message" key nested inside memory, or the word
 * inside another string, can't match.
 */
function findTopLevelMessageValue(text: string): number {
  const open: Array<"{" | "["> = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{" || ch === "[") {
      open.push(ch);
      expectKey = ch === "{";
    } else if (ch === "}" || ch === "]") {
      open.pop();
      expectKey = false;
    } else if (ch === ",") {
      expectKey = open.at(-1) === "{";
    } else if (ch === ":") {
      expectKey = false;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      if (j >= text.length) return -1; // the string is still arriving
      const isKey = expectKey;
      const token = text.slice(i + 1, j);
      i = j;
      if (isKey && open.length === 1 && token === "message") {
        const after = /^\s*:\s*"/.exec(text.slice(j + 1));
        return after ? j + 1 + after[0].length : -1; // -1: the value hasn't started yet
      }
    }
  }
  return -1;
}

/**
 * Providers (name:model) that answered a streaming request with 400, e.g. because JSON mode can't
 * stream. Kept per warm instance, so later turns ask them the ordinary way at once.
 */
export const streamRefusedBy = new Set<string>();

export type StreamedCompletion = {
  content: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

/**
 * Reads an OpenAI-compatible SSE chat completion stream, calling onContent with the text so far.
 * Answer text comes from delta.content; reasoning deltas, if a provider sends them, are ignored.
 */
export async function readCompletionStream(
  body: ReadableStream<Uint8Array>,
  onContent: (soFar: string) => void,
): Promise<StreamedCompletion> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let usage: StreamedCompletion["usage"];
  let finishReason: string | null = null;
  const finished = () => {
    // a cut-off or length-truncated reply is not an answer; the caller tries the next provider
    if (finishReason !== "stop") throw new Error(`stream ended without a complete reply (${finishReason ?? "no finish_reason"})`);
    return { content, usage };
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return finished();
        let chunk: {
          error?: unknown;
          choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>;
          usage?: StreamedCompletion["usage"] | null;
          x_groq?: { usage?: StreamedCompletion["usage"] };
        };
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        if (chunk.error) throw new Error("provider sent an error in the stream");
        finishReason = chunk.choices?.[0]?.finish_reason ?? finishReason;
        const piece = chunk.choices?.[0]?.delta?.content;
        if (piece) {
          content += piece;
          onContent(content);
        }
        usage = chunk.usage ?? chunk.x_groq?.usage ?? usage;
      }
    }
  } catch (error) {
    // close the connection now rather than when the provider or garbage collection does
    await reader.cancel().catch(() => {});
    throw error;
  }
  return finished(); // body closed without [DONE]: complete only if the model said it stopped
}
