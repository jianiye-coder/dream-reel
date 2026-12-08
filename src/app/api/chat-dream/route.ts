import { after, NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUserId } from "@/lib/session";
import {
  checkAiRateLimit,
  checkAndConsumeUsage,
  refundConsumedUsage,
} from "@/lib/billing";
import {
  buildDreamFollowUpAgentPrompt,
  deriveDreamAgentConversationContext,
  inferAgentStageFromConversation,
  parseDreamAgentContent,
  resolveDeterministicAgentResponse,
} from "@/lib/dreamFollowUpAgent";
import {
  createDreamAgentResponseMeta,
  logDreamAgentCompletion,
  selectDreamAgentPolicyVariant,
} from "@/lib/dreamAgentTelemetry";
import {
  scheduleDreamAgentInteraction,
  scheduleDreamAgentRequestOutcome,
  type DreamAgentRequestOutcomeInput,
} from "@/lib/dreamAgentMetrics";
import { API_ERROR_CODES } from "@/lib/apiErrors";
import { AI_BUDGETS, createAiDeadline } from "@/lib/aiDeadline";
import { createMessageFieldReader, readCompletionStream, streamRefusedBy } from "@/lib/streamedReply";
import { safeErrorMetadata } from "@/lib/safeServerLog";
import { buildDreamSupportPrompt, parseDreamSupportResponse, resolveDreamSupportResponse } from "@/lib/dreamSupport";

export const runtime = "nodejs";

// AI_BUDGETS.chat (55 s) plus generous headroom for sign-in, quota and refund round-trips
export const maxDuration = 90;

const msgSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(5000),
  questions: z.array(z.string().trim().min(1).max(200)).max(3).optional(),
  memory: z.object({
    missingDetails: z.array(z.string().trim().min(1).max(100)).max(5),
    observedSignals: z.array(z.string().trim().min(1).max(100)).max(8),
  }).optional(),
});

const bodySchema = z.object({
  messages: z.array(msgSchema).min(1).max(30),
  lang: z.enum(["zh", "en"]).default("en"),
  goal: z.enum(["recall", "support"]).default("recall"),
  preSleepMeal: z.string().trim().max(200).optional(),
  preSleepActivity: z.string().trim().max(200).optional(),
});

type ChatResponse = {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

const OPENAI_MODEL = process.env.OPENAI_MODEL ?? "gpt-5.5";
const GROQ_MODEL = process.env.GROQ_MODEL ?? "openai/gpt-oss-120b";

type ModelProvider = {
  name: "openai" | "groq";
  apiKey: string;
  model: string;
  url: string;
};

function configuredModelProviders(): ModelProvider[] {
  return [
    process.env.GROQ_API_KEY && {
      name: "groq" as const,
      apiKey: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL ?? GROQ_MODEL,
      url: "https://api.groq.com/openai/v1/chat/completions",
    },
    process.env.OPENAI_API_KEY && {
      name: "openai" as const,
      apiKey: process.env.OPENAI_API_KEY,
      model: OPENAI_MODEL,
      url: "https://api.openai.com/v1/chat/completions",
    },
  ].filter((provider): provider is ModelProvider => Boolean(provider));
}

function buildContextLines(
  lang: "zh" | "en",
  preSleepMeal?: string,
  preSleepActivity?: string,
) {
  const meal = preSleepMeal?.trim();
  const activity = preSleepActivity?.trim();
  return [
    meal && (lang === "en" ? `ate: ${meal}` : `睡前吃了：${meal}`),
    activity && (lang === "en" ? `did before sleep: ${activity}` : `睡前活动：${activity}`),
  ]
    .filter(Boolean)
    .join(lang === "en" ? ", " : "\n");
}

export async function POST(req: NextRequest) {
  const requestStartedAt = Date.now();
  const signedIn = await requireUserId();
  if (signedIn instanceof NextResponse) return signedIn;
  const userId = signedIn; // a plain number, so the nested functions below see it narrowed

  let consumedUsagePeriodId: number | undefined;

  async function refundChatUsageOnce() {
    if (!consumedUsagePeriodId) return;
    const usagePeriodId = consumedUsagePeriodId;
    consumedUsagePeriodId = undefined;
    try {
      await refundConsumedUsage(usagePeriodId, "analysis");
    } catch (refundError) {
      console.error(
        "POST /api/chat-dream usage refund failed",
        safeErrorMetadata(refundError),
      );
    }
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: API_ERROR_CODES.invalidRequest }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: API_ERROR_CODES.invalidRequest, details: parsed.error.flatten() }, { status: 400 });
  }

  const { messages, lang, goal, preSleepMeal, preSleepActivity } = parsed.data;
  const policyVariant = goal === "support" ? "support-v1" : selectDreamAgentPolicyVariant(userId, process.env.DREAM_AGENT_GUARDED_PERCENT);
  const guardedRecall = policyVariant === "guarded-v2";
  const requestId = crypto.randomUUID();
  let requestOutcomeRecorded = false;
  function recordRequestOutcome(
    input: Omit<DreamAgentRequestOutcomeInput, "requestId" | "policyVariant" | "latencyMs">,
  ) {
    if (requestOutcomeRecorded) return;
    requestOutcomeRecorded = true;
    scheduleDreamAgentRequestOutcome(userId, {
      requestId,
      policyVariant,
      latencyMs: Math.max(0, Date.now() - requestStartedAt),
      ...input,
    });
  }
  const contextLines = buildContextLines(lang, preSleepMeal, preSleepActivity);
  const conversationContext = deriveDreamAgentConversationContext(messages, lang, Boolean(contextLines));
  // Support controls concern the current turn; older stop/privacy requests must
  // not permanently trap a user after they choose to continue.
  const supportContext = goal === "support"
    ? deriveDreamAgentConversationContext(messages.filter((message) => message.role === "user").slice(-1), lang)
    : conversationContext;
  const deterministicResponse = goal === "support"
    ? resolveDreamSupportResponse(supportContext, lang)
    : resolveDeterministicAgentResponse(conversationContext, lang, guardedRecall);
  if (deterministicResponse) {
    const meta = createDreamAgentResponseMeta(
      "deterministic-v1",
      "deterministic",
      Date.now() - requestStartedAt,
      userId,
      "deterministic",
      policyVariant,
    );
    logDreamAgentCompletion(deterministicResponse, meta);
    scheduleDreamAgentInteraction(userId, deterministicResponse, meta);
    recordRequestOutcome({
      outcome: "success",
      source: "deterministic",
      provider: "deterministic",
      providerAttempts: 0,
      fallbackUsed: false,
    });
    return NextResponse.json({ ...deterministicResponse, meta });
  }
  const modelProviders = configuredModelProviders();
  if (!modelProviders.length) {
    recordRequestOutcome({
      outcome: "configuration_error",
      source: "none",
      provider: "none",
      providerAttempts: 0,
      fallbackUsed: false,
    });
    return NextResponse.json({ error: API_ERROR_CODES.configurationError }, { status: 500 });
  }
  const forwardedFor = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ipAddress = forwardedFor || req.headers.get("x-real-ip")?.trim() || "unknown";
  const rateLimit = await checkAiRateLimit(userId, ipAddress);
  if (!rateLimit.allowed) {
    recordRequestOutcome({
      outcome: "app_rate_limited",
      source: "none",
      provider: "none",
      providerAttempts: 0,
      fallbackUsed: false,
    });
    return NextResponse.json(
      { error: API_ERROR_CODES.rateLimited },
      {
        status: 429,
        headers: { "Retry-After": String(rateLimit.retryAfterSeconds) },
      },
    );
  }

  const usage = await checkAndConsumeUsage(userId, "analysis");
  if (!usage.allowed) {
    recordRequestOutcome({
      outcome: "quota_exceeded",
      source: "none",
      provider: "none",
      providerAttempts: 0,
      fallbackUsed: false,
    });
    return NextResponse.json(
      {
        error: API_ERROR_CODES.quotaExceeded,
        billingStatus: usage.status,
      },
      { status: 402 },
    );
  }
  consumedUsagePeriodId = usage.usagePeriodId;

  const userTurns = messages.filter((m) => m.role === "user").length;
  const stage = goal === "support" ? "deepening" : inferAgentStageFromConversation(messages, lang, conversationContext, guardedRecall);
  const variant = "json-object-v1";
  const systemPrompt = goal === "support"
    ? buildDreamSupportPrompt(lang, contextLines)
    : buildDreamFollowUpAgentPrompt(lang, userTurns, stage, contextLines, conversationContext);
  const upstreamMessages = messages.map((message) => {
    if (message.role === "user") return { role: message.role, content: message.content };
    const workingMemory = message.memory
      ? `\nWorking memory: ${JSON.stringify(message.memory)}`
      : "";
    const shownQuestions = message.questions?.length
      ? `\nQuestions shown to the user: ${message.questions.join(" | ")}`
      : "";
    return { role: message.role, content: `${message.content}${shownQuestions}${workingMemory}` };
  });

  type ModelOutcome =
    | { ok: true; reply: Record<string, unknown> }
    | { ok: false; error: string; status: number };

  // Recall replies may stream: readers see the `message` text as it is written. Support replies never
  // do (dreamSupport never shows unvalidated model output), and every reply still ends with the same
  // sanitized result the non-streaming path returns, which replaces the streamed text.
  const wantsStream = goal === "recall" && (req.headers.get("accept") ?? "").includes("application/x-ndjson");

  async function runModel(onMessageDelta?: (event: { type: "delta"; text: string } | { type: "reset" }) => void): Promise<ModelOutcome> {
    let lastFailureWasTimeout = false;
    let providerAttempts = 0;
    let lastProvider: ModelProvider["name"] | "none" = "none";
    let sawProviderRateLimit = false;
    let streamedSomething = false;
    const deadline = createAiDeadline(AI_BUDGETS.chat.totalMs, AI_BUDGETS.chat.perAttemptMs);

    async function request(provider: ModelProvider, signal: AbortSignal, stream: boolean) {
      return fetch(provider.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${provider.apiKey}`,
          "Content-Type": "application/json",
        },
        signal,
        body: JSON.stringify({
          model: provider.model,
          messages: [{ role: "system", content: systemPrompt }, ...upstreamMessages],
          max_completion_tokens: provider.name === "groq" ? 1600 : 800,
          reasoning_effort: provider.name === "groq" && provider.model.startsWith("openai/gpt-oss-") ? "low" : undefined,
          response_format: { type: "json_object" },
          ...(stream ? { stream: true } : {}),
          ...(stream && provider.name === "openai" ? { stream_options: { include_usage: true } } : {}),
        }),
      });
    }

    for (const provider of modelProviders) {
      const attempt = deadline.attempt();
      if (!attempt) {
        lastFailureWasTimeout = true;
        break;
      }
      lastFailureWasTimeout = false;
      providerAttempts += 1;
      lastProvider = provider.name;
      if (streamedSomething) {
        // the previous provider's partial text is not this provider's answer
        onMessageDelta?.({ type: "reset" });
        streamedSomething = false;
      }
      try {
        const providerKey = `${provider.name}:${provider.model}`;
        let streaming = Boolean(onMessageDelta) && !streamRefusedBy.has(providerKey);
        let upstream = await request(provider, attempt.signal, streaming);
        if (streaming && upstream.status === 400) {
          // a provider that refuses streaming with JSON mode still answers the ordinary way
          await upstream.body?.cancel().catch(() => {});
          console.info("POST /api/chat-dream provider refused streaming; retrying without", { provider: provider.name });
          streaming = false;
          upstream = await request(provider, attempt.signal, false);
          // remember only a refusal of streaming itself: a 400 the plain request repeats is a bad request
          if (upstream.ok) streamRefusedBy.add(providerKey);
        }

        if (!upstream.ok) {
          if (upstream.status === 429) sawProviderRateLimit = true;
          console.error("POST /api/chat-dream provider failed", {
            provider: provider.name,
            status: upstream.status,
          });
          continue;
        }

        let content: string;
        let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
        if (streaming && upstream.body) {
          const readMessage = createMessageFieldReader();
          ({ content, usage } = await readCompletionStream(upstream.body, (soFar) => {
            const text = readMessage(soFar);
            if (text) {
              streamedSomething = true;
              onMessageDelta?.({ type: "delta", text });
            }
          }));
        } else {
          const payload = (await upstream.json()) as ChatResponse;
          content = payload.choices?.[0]?.message?.content ?? "";
          usage = payload.usage;
        }
        if (!content.trim()) {
          console.error("POST /api/chat-dream provider returned empty content", {
            provider: provider.name,
          });
          continue;
        }
        const result = goal === "support"
          ? parseDreamSupportResponse(content, lang)
          : parseDreamAgentContent(content, lang, stage, conversationContext, guardedRecall);
        const meta = createDreamAgentResponseMeta(
          variant,
          "model",
          Date.now() - requestStartedAt,
          userId,
          provider.name,
          policyVariant,
        );
        const tokenUsage = {
          promptTokens: usage?.prompt_tokens,
          completionTokens: usage?.completion_tokens,
        };
        logDreamAgentCompletion(result, meta, tokenUsage);
        scheduleDreamAgentInteraction(userId, result, meta, tokenUsage);
        recordRequestOutcome({
          outcome: "success",
          source: "model",
          provider: provider.name,
          providerAttempts,
          fallbackUsed: providerAttempts > 1,
        });
        return { ok: true, reply: { ...result, meta } };
      } catch (err) {
        lastFailureWasTimeout = err instanceof Error && err.name === "AbortError";
        console.error("POST /api/chat-dream provider request failed", {
          provider: provider.name,
          ...safeErrorMetadata(err),
        });
      } finally {
        // armed until here, so a provider that stalls mid-body is cut off too
        attempt.done();
      }
    }

    await refundChatUsageOnce();
    recordRequestOutcome({
      outcome: lastFailureWasTimeout
        ? "timeout"
        : sawProviderRateLimit ? "provider_rate_limited" : "upstream_error",
      source: "model",
      provider: lastProvider,
      providerAttempts,
      fallbackUsed: providerAttempts > 1,
    });
    return lastFailureWasTimeout
      ? { ok: false, error: API_ERROR_CODES.timeout, status: 504 }
      : { ok: false, error: API_ERROR_CODES.upstreamError, status: 502 };
  }

  if (!wantsStream) {
    const outcome = await runModel();
    return outcome.ok
      ? NextResponse.json(outcome.reply)
      : NextResponse.json({ error: outcome.error }, { status: outcome.status });
  }

  // NDJSON: {"type":"delta","text"} while the message is written, {"type":"reset"} if a fallback
  // provider starts over, then exactly one {"type":"done","reply"} or {"type":"error","error"}.
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: unknown) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // the reader left; keep going so refunds and telemetry still complete
        }
      };
      const work = (async () => {
        try {
          const outcome = await runModel(send);
          send(outcome.ok ? { type: "done", reply: outcome.reply } : { type: "error", error: outcome.error });
        } catch (error) {
          console.error("POST /api/chat-dream stream failed", safeErrorMetadata(error));
          await refundChatUsageOnce();
          recordRequestOutcome({ outcome: "upstream_error", source: "model", provider: "none", providerAttempts: 0, fallbackUsed: false });
          send({ type: "error", error: API_ERROR_CODES.upstreamError });
        } finally {
          try {
            controller.close();
          } catch {
            // already closed by a cancelled reader
          }
        }
      })();
      // a reader who leaves (a phone screen locking) cancels the response stream; keep the
      // invocation alive until refunds and telemetry are done
      try {
        after(work);
      } catch {
        // outside a request scope (unit tests): the promise still runs to completion
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
