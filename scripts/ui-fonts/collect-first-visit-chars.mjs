// Collects the Chinese characters a first-time Chinese reader sees (landing, sign-in, pricing),
// so build.py can put them in the small first tier of the UI font subsets.
//
//   node scripts/ui-fonts/collect-first-visit-chars.mjs [base-url]   (default: the live site)
//
// Writes scripts/ui-fonts/first-visit-chars.txt. Needs Playwright's Chromium (npx playwright install chromium).
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";

const base = process.argv[2] ?? "https://dream-reel.vercel.app";
const PAGES = ["/", "/login", "/pricing"];
const CJK = /[　-〿㐀-䶿一-鿿＀-￯⺀-⿟㄀-ㄯ]/gu;

const browser = await chromium.launch();
const chars = new Set();
// desktop and phone: the phone layout has its own words (目录 sheet, 首页 link)
for (const [path, width] of PAGES.flatMap((p) => [[p, 1280], [p, 390]])) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await context.addInitScript(() => localStorage.setItem("dreamreel-lang", "zh"));
  const page = await context.newPage();
  await page.goto(base + path, { waitUntil: "networkidle" });
  // scroll through (lazy sections) and let the landing's handwriting finish writing itself out
  for (let y = 0; y < 12; y++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(250); }
  await page.waitForTimeout(12_000);
  const text = await page.evaluate(() =>
    document.body.innerText + " " + [...document.querySelectorAll("input,textarea")].map((el) => el.placeholder).join(" "));
  for (const ch of text.match(CJK) ?? []) chars.add(ch);
  await context.close();
}
await browser.close();

const out = new URL("./first-visit-chars.txt", import.meta.url);
writeFileSync(out, [...chars].sort().join("") + "\n");
console.log(`${chars.size} characters → ${out.pathname}`);
