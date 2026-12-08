import { expect, test } from "@playwright/test";
import { encode } from "next-auth/jwt";

// Synthetic session; /api/chat-dream is replaced in the page by a slow NDJSON stream, so the test can
// see the reply while it is still being written. No real model call.
async function signIn(context: import("@playwright/test").BrowserContext) {
  const secret = process.env.AUTH_SECRET || "e2e-auth-secret";
  const token = await encode({ secret, salt: "authjs.session-token", token: { sub: "7", id: "7", name: "Test User", email: "test@example.com" } });
  await context.addCookies([{ name: "authjs.session-token", value: token, domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax" }]);
}

async function mockOtherApis(page: import("@playwright/test").Page) {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/session") return route.fulfill({ json: { user: { id: "7", name: "Test User" }, expires: "2099-01-01T00:00:00.000Z" } });
    if (path === "/api/billing/status") return route.fulfill({ json: { isUnlimited: true, plan: "free", remaining: { analysis: 5, imageGenerations: 5 } } });
    return route.fulfill({ status: 200, json: {} });
  });
}

test("a dropped connection mid-reply shows the usual message and clears the half-written text", async ({ page, context }) => {
  await page.addInitScript(() => {
    localStorage.setItem("dreamreel-lang", "zh");
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("/api/chat-dream")) return realFetch(input, init);
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "delta", text: "我们先停在" })}\n`));
          await new Promise((resolve) => setTimeout(resolve, 800));
          controller.error(new TypeError("network error"));
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
    };
  });
  await signIn(context);
  await mockOtherApis(page);
  await page.goto("/journal?mode=chat");
  const input = page.locator('textarea[name="dreamMessage"]');
  await input.fill("我在火车站，然后醒了。");
  await input.press("Enter");
  await expect(page.locator('[aria-busy="true"]')).toContainText("我们先停在");
  await expect(page.getByText("信号断了一会儿。")).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(page.getByText("network error")).toHaveCount(0);
});

test("a recall reply appears while it is written, then settles into the final reply", async ({ page, context }) => {
  await page.addInitScript(() => {
    localStorage.setItem("dreamreel-lang", "en");
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("/api/chat-dream")) return realFetch(input, init);
      const encoder = new TextEncoder();
      const line = (event: unknown) => encoder.encode(`${JSON.stringify(event)}\n`);
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(line({ type: "delta", text: "Let's stay with" }));
          await new Promise((resolve) => setTimeout(resolve, 1500));
          controller.enqueue(line({ type: "delta", text: " the station." }));
          await new Promise((resolve) => setTimeout(resolve, 300));
          controller.enqueue(line({ type: "done", reply: {
            message: "Let's stay with the station.",
            questions: ["What did the platform feel like?"],
            stage: "exploring",
            nextAction: "ask_followup",
            memory: { missingDetails: [], observedSignals: ["station"] },
          } }));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
    };
  });
  await signIn(context);
  await mockOtherApis(page);

  await page.goto("/journal?mode=chat");
  const input = page.locator('textarea[name="dreamMessage"]');
  await input.fill("I was at a train station, then I woke up.");
  await input.press("Enter");

  // half-written, marked busy so screen readers wait for the whole reply
  const draft = page.locator('[aria-busy="true"]');
  await expect(draft).toContainText("Let's stay with");
  await expect(draft).not.toContainText("the station.");

  await expect(page.getByText("Let's stay with the station.", { exact: true })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(page.getByText("What did the platform feel like?")).toBeVisible();
  await expect(page.getByText('"type"')).toHaveCount(0);
});
