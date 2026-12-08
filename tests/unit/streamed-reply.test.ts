import { describe, expect, it } from "vitest";
import { createMessageFieldReader, readCompletionStream } from "@/lib/streamedReply";

function feed(chunks: string[]) {
  const read = createMessageFieldReader();
  let partial = "";
  return chunks.map((chunk) => {
    partial += chunk;
    return read(partial);
  });
}

describe("createMessageFieldReader", () => {
  it("emits the message value as it arrives, and nothing from other fields", () => {
    const out = feed(['{"questions":["Where', ' were you?"],"mess', 'age": "Let\'s stay', " with the station.", '","stage":"exploring"}']);
    expect(out.join("")).toBe("Let's stay with the station.");
    expect(out[0]).toBe("");
  });

  it("decodes escapes, including ones split across chunks", () => {
    const out = feed(['{"message":"line one\\', 'nline \\"two\\" \\u4e2', 'd"}']);
    expect(out.join("")).toBe('line one\nline "two" 中');
  });

  it("holds back half of a surrogate pair until the other half arrives", () => {
    const out = feed(['{"message":"moon \\ud83c', '\\udf19 rises"}']);
    expect(out[0]).toBe("moon ");
    expect(out.join("")).toBe("moon 🌙 rises");
  });

  it("stops at the server's 1,000-character limit", () => {
    const out = feed([`{"message":"${"a".repeat(1500)}"}`]);
    expect(out.join("")).toHaveLength(1000);
  });

  it("only reads the top-level message, not one nested in memory", () => {
    const out = feed(['{"memory":{"message":"nested"},', '"questions":["a, \\"message\\": b"],"message":"top"}']);
    expect(out.join("")).toBe("top");
  });

  it("ignores an escaped message key inside another string", () => {
    const out = feed(['{"memory":{"observedSignals":["said \\"message\\": hi"]},"message":"real"}']);
    expect(out.join("")).toBe("real");
  });
});

function sse(lines: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
}

describe("readCompletionStream", () => {
  it("treats an error chunk, a missing [DONE] without stop, or a length cut-off as a failed reply", async () => {
    await expect(readCompletionStream(sse([
      'data: {"choices":[{"delta":{"content":"{\\"message\\":\\"hi"}}]}\n',
      'data: {"error":{"message":"json_validate_failed"}}\n',
    ]), () => {})).rejects.toThrow(/error in the stream/);
    await expect(readCompletionStream(sse([
      'data: {"choices":[{"delta":{"content":"{\\"message\\":\\"hi"}}]}\n',
    ]), () => {})).rejects.toThrow(/without a complete reply/);
    await expect(readCompletionStream(sse([
      'data: {"choices":[{"delta":{"content":"{\\"message\\":\\"hi"},"finish_reason":"length"}]}\n',
      "data: [DONE]\n",
    ]), () => {})).rejects.toThrow(/length/);
  });

  it("joins content deltas across split lines, skips reasoning, and keeps usage", async () => {
    const seen: string[] = [];
    const result = await readCompletionStream(sse([
      'data: {"choices":[{"delta":{"reasoning":"thinking..."}}]}\n',
      'data: {"choices":[{"delta":{"content":"{\\"mess"}}]}\n\ndata: {"choi',
      'ces":[{"delta":{"content":"age\\":\\"hi\\"}"},"finish_reason":"stop"}]}\n',
      'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5}}\n',
      "data: [DONE]\n",
    ]), (soFar) => seen.push(soFar));
    expect(result.content).toBe('{"message":"hi"}');
    expect(result.usage).toEqual({ prompt_tokens: 12, completion_tokens: 5 });
    expect(seen).toEqual(['{"mess', '{"message":"hi"}']);
  });

  it("reads Groq's x_groq usage", async () => {
    const result = await readCompletionStream(sse([
      'data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}],"x_groq":{"usage":{"prompt_tokens":3,"completion_tokens":1}}}\n',
      "data: [DONE]\n",
    ]), () => {});
    expect(result.usage).toEqual({ prompt_tokens: 3, completion_tokens: 1 });
  });
});
