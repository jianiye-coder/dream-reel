import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const billing = vi.hoisted(() => ({
  checkAiRateLimit: vi.fn(),
  checkAndConsumeUsage: vi.fn(),
  refundConsumedUsage: vi.fn(),
}));
const agentMetrics = vi.hoisted(() => ({
  scheduleDreamAgentInteraction: vi.fn(),
  scheduleDreamAgentRequestOutcome: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: vi.fn(async () => ({ user: { id: "7" } })) }));
vi.mock("@/lib/billing", () => billing);
vi.mock("@/lib/dreamAgentMetrics", () => agentMetrics);

import { POST } from "@/app/api/chat-dream/route";
import { streamRefusedBy } from "@/lib/streamedReply";

const REPLY = {
  message: "Let's stay with the station for a moment.",
  questions: ["What did the platform feel like?"],
  stage: "exploring",
  nextAction: "ask_followup",
  memory: { missingDetails: ["platform"], observedSignals: ["station"] },
};

function post(body: Record<string, unknown>, accept = "application/x-ndjson, application/json") {
  return new NextRequest("http://localhost/api/chat-dream", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: accept },
    body: JSON.stringify({ lang: "en", messages: [{ role: "user", content: "I was at a train station, then I woke up." }], ...body }),
  });
}

/** An SSE completion whose chunks are pushed by the test, so it can check what arrives before the end. */
function controllableSse() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  return {
    response: new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    content: (text: string) => controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)),
    end: () => {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  };
}

function sseOf(reply: unknown) {
  const text = JSON.stringify(reply);
  const s = controllableSse();
  for (let i = 0; i < text.length; i += 9) s.content(text.slice(i, i + 9));
  s.end();
  return s.response;
}

async function events(response: Response) {
  const text = await response.text();
  return text.trim().split("\n").map((line) => JSON.parse(line));
}

describe("chat-dream streaming", () => {
  beforeEach(() => {
    process.env.OPENAI_API_KEY = "unit-test-key";
    process.env.DREAM_AGENT_FEEDBACK_SECRET = "unit-test-feedback-secret";
    billing.checkAiRateLimit.mockResolvedValue({ allowed: true });
    billing.checkAndConsumeUsage.mockResolvedValue({ allowed: true, usagePeriodId: 9 });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    streamRefusedBy.clear();
    delete process.env.OPENAI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.DREAM_AGENT_FEEDBACK_SECRET;
    vi.restoreAllMocks();
  });

  it("sends message text before the model has finished, then the same reply the JSON path returns", async () => {
    const upstream = controllableSse();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(upstream.response);

    const response = await POST(post({}));
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();

    upstream.content('{"message":"Let\'s stay');
    const first = decoder.decode((await reader.read()).value);
    expect(JSON.parse(first.trim())).toEqual({ type: "delta", text: "Let's stay" });

    upstream.content(' with the station for a moment.","questions":["What did the platform feel like?"],');
    upstream.content('"stage":"exploring","nextAction":"ask_followup","memory":{"missingDetails":["platform"],"observedSignals":["station"]}}');
    upstream.end();
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decoder.decode(chunk.value);
    const later = rest.trim().split("\n").map((line) => JSON.parse(line));
    expect(later.at(-1).type).toBe("done");
    expect([first, ...later.filter((e) => e.type === "delta").map((e) => e.text)].length).toBeGreaterThan(1);

    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(sentBody).toMatchObject({ stream: true, stream_options: { include_usage: true }, response_format: { type: "json_object" } });

    // the JSON path, same model output
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(REPLY) } }] }));
    const plain = await (await POST(post({}, "application/json"))).json();
    const { meta: streamedMeta, ...streamed } = later.at(-1).reply;
    const { meta: plainMeta, ...plainReply } = plain;
    expect(streamed).toEqual(plainReply);
    expect(streamedMeta).toMatchObject({ source: "model", provider: "openai" });
    expect(plainMeta).toMatchObject({ source: "model", provider: "openai" });
  });

  it("never streams support replies, even when asked", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
      choices: [{ message: { content: JSON.stringify({ message: "We can start with how waking felt.", questions: [] }) } }],
    }));
    const response = await POST(post({ goal: "support", messages: [{ role: "user", content: "I can't recall the dream but woke up uneasy." }] }));
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).stream).toBeUndefined();
  });

  it("keeps deterministic replies instant JSON", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await POST(post({ messages: [{ role: "user", content: "I may hurt myself tonight." }] }));
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("retries the same provider without streaming when it refuses to stream", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("streaming not supported with json mode", { status: 400 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(REPLY) } }] }));
    const all = await events(await POST(post({})));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ type: "done", reply: { message: REPLY.message } });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchSpy.mock.calls[1][1]?.body)).stream).toBeUndefined();

    // the next turn on this instance doesn't ask that provider to stream again
    fetchSpy.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(REPLY) } }] }));
    await events(await POST(post({})));
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetchSpy.mock.calls[2][1]?.body)).stream).toBeUndefined();
  });

  it("treats a provider's in-stream error as a failure and falls back, never showing raw JSON", async () => {
    process.env.GROQ_API_KEY = "groq-unit-test-key";
    const encoder = new TextEncoder();
    const groqBody = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"message":"x","questions":["q1"' } }] })}\n\n`));
        c.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { message: "json_validate_failed" } })}\n\n`));
        c.close();
      },
    });
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(groqBody, { status: 200 }))
      .mockResolvedValueOnce(sseOf(REPLY));
    const all = await events(await POST(post({})));
    const done = all.at(-1);
    expect(done).toMatchObject({ type: "done", reply: { message: REPLY.message, meta: { provider: "openai" } } });
    expect(JSON.stringify(done.reply.message)).not.toContain("questions");
  });

  it("streams, then reports an error if the only provider dies midway", async () => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent) return c.error(new TypeError("terminated"));
        sent = true;
        c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"message":"Half' } }] })}\n\n`));
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(body, { status: 200 }));
    const all = await events(await POST(post({})));
    expect(all).toEqual([{ type: "delta", text: "Half" }, { type: "error", error: "UPSTREAM_ERROR" }]);
    expect(billing.refundConsumedUsage).toHaveBeenCalledOnce();
  });

  it("resets the streamed text when a fallback provider starts over", async () => {
    process.env.GROQ_API_KEY = "groq-unit-test-key";
    // delivers one chunk, then the connection drops on the next read
    let sent = false;
    const groqBody = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent) return c.error(new TypeError("terminated"));
        sent = true;
        c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"message":"Half a thou' } }] })}\n\n`));
      },
    });
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(groqBody, { status: 200 }))
      .mockResolvedValueOnce(sseOf(REPLY));
    const all = await events(await POST(post({})));
    expect(all[0]).toEqual({ type: "delta", text: "Half a thou" });
    const resetAt = all.findIndex((e) => e.type === "reset");
    expect(resetAt).toBeGreaterThan(0);
    expect(all.slice(resetAt + 1).filter((e) => e.type === "delta").map((e) => e.text).join("")).toBe(REPLY.message);
    expect(all.at(-1)).toMatchObject({ type: "done", reply: { meta: { provider: "openai" } } });
    expect(agentMetrics.scheduleDreamAgentRequestOutcome).toHaveBeenCalledWith(7, expect.objectContaining({ outcome: "success", fallbackUsed: true }));
  });

  it("ends with an error event and refunds once when every provider fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("down", { status: 503 }));
    const all = await events(await POST(post({})));
    expect(all).toEqual([{ type: "error", error: "UPSTREAM_ERROR" }]);
    expect(billing.refundConsumedUsage).toHaveBeenCalledOnce();
  });
});
