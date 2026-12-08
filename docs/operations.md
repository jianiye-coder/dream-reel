# Operating Dream Reel

The owner's runbook: configuration, AI providers, payments, troubleshooting, tests and the automated quality sweep. The product overview is in the [README](../README.md).

## Stack

| Layer | Implementation |
| --- | --- |
| Application | Next.js 16 App Router, React 19, TypeScript |
| Styling | Plain CSS notebook design system (`notebook.css` + per-page CSS modules, see [DESIGN.md](../DESIGN.md)); a small base reset in `globals.css`; no CSS framework |
| Server | Next.js Route Handlers on the Node.js runtime; Zod validation |
| Database | PostgreSQL through `pg`, parameterized SQL, no ORM |
| Authentication | Auth.js v5 beta (credentials provider), JWT sessions, bcrypt password hashes |
| Text AI | Groq and OpenAI HTTP APIs; custom conversation and structured-output logic |
| Image AI | Flatkey or OpenAI Images API |
| Image storage | Vercel Blob, with Sharp-generated WebP thumbnails |
| Billing | Stripe REST API, signed webhooks, PostgreSQL usage accounting |
| Verification | ESLint, TypeScript, Vitest, Playwright, synthetic agent evaluations |

## Local Setup

Use Node.js 22 (the version used by CI), npm, and a PostgreSQL database. A hosted PostgreSQL service such as Supabase is compatible; the app connects directly through `DATABASE_URL`.

```bash
git clone https://github.com/jianiye-coder/Dream-Reel.git
cd Dream-Reel
npm ci
```

Create `.env.local` in the repository root. Replace the placeholders below and omit unused providers rather than keeping dummy credentials:

```dotenv
DATABASE_URL=postgresql://username:password@localhost:5432/dream_web
AUTH_SECRET=replace-with-a-random-secret
DREAM_TEXT_ENCRYPTION_KEY=replace-with-a-different-random-secret
DREAM_TEXT_ENCRYPTION_KEY_ID=primary
NEXT_PUBLIC_APP_URL=http://localhost:3000

# Text analysis and chat prefer Groq when configured.
GROQ_API_KEY=your-groq-key

# Text fallback, standalone title generation, and optional direct image generation.
OPENAI_API_KEY=your-openai-key

# Optional: selects Flatkey instead of OpenAI for images only.
FLATKEY_API_KEY=your-flatkey-key

# Local image uploads to a public Vercel Blob store.
BLOB_READ_WRITE_TOKEN=your-blob-read-write-token
```

Generate each secret independently, for example with `openssl rand -base64 32`. Never commit `.env.local` or put API keys in `NEXT_PUBLIC_*` variables. `NEXT_PUBLIC_APP_URL` is a public origin, not a secret.

`DATABASE_URL`, `AUTH_SECRET`, and a dedicated dream encryption key are the baseline configuration. AI features require the relevant provider credentials; image generation also requires Blob storage. Stripe is optional for local journaling.

```bash
npm run dev
```

Open [localhost:3000](http://localhost:3000) and register an account. Locally, `ensureSchema()` creates and upgrades the database schema on first access. Production migrates at the end of `npm run build` (`npm run migrate` runs it on its own). Either way the configured database role needs permission to create and alter tables. Back up an existing database before deploying schema changes, and follow the expand-then-contract rule in [database.md](database.md).

## AI Routing and Models

These are the defaults in the source code, not a guarantee of availability from an external provider.

| Feature | Provider selection | Model configuration |
| --- | --- | --- |
| Dream analysis | Groq first; OpenAI fallback when configured | `GROQ_ANALYSIS_MODEL` → `GROQ_MODEL` → `openai/gpt-oss-120b`; `OPENAI_ANALYSIS_MODEL` → `gpt-4o-mini` |
| Dream conversation | Groq first; OpenAI fallback when configured. Recall replies stream as NDJSON; support and deterministic replies arrive whole | `GROQ_MODEL` → `openai/gpt-oss-120b`; `OPENAI_MODEL` → `gpt-5.5` |
| Standalone title generation | OpenAI only | `gpt-4o-mini` |
| Image generation | Flatkey if `FLATKEY_API_KEY` is set; otherwise OpenAI | `gpt-image-2`, medium quality, one image per request |

Flatkey uses `https://router.flatkey.ai/v1/images/generations`. It does not replace the text providers. An image request that fails through Flatkey does **not** automatically retry through OpenAI.

Image prompts are assembled from dream content and structured fields in `src/lib/imagePrompt.ts`. Manual edits stop automatic rebuilding until the user restores autofill. At the image endpoint, a visual brief longer than 200 characters takes precedence over the assembled prompt; original dream text and optional gender context are also included.

## Optional Configuration

| Variables | Purpose |
| --- | --- |
| `DREAM_TEXT_PREVIOUS_ENCRYPTION_KEYS` | Key rotation: comma-separated `old-id=old-secret` pairs; retain keys needed to read existing data |
| `DREAM_AGENT_FEEDBACK_SECRET` | Separate signing secret for short-lived, user-bound feedback tokens; otherwise falls back to the auth secret |
| `DREAM_AGENT_GUARDED_PERCENT` | Guarded recall-policy canary allocation; defaults to `0` |
| `ADMIN_EMAIL` | Access to the admin agent-feedback endpoint |
| `ADMIN_UNLIMITED_EMAILS` | Comma-separated accounts exempt from quotas; set explicitly rather than relying on the creator-account default in `billing.ts` |
| `STRIPE_SECRET_KEY`, `STRIPE_PLUS_PRICE_ID_USD`, `STRIPE_WEBHOOK_SECRET` | Plus subscriptions; see [Payments (Stripe)](#payments-stripe). All three or none |

## Payments (Stripe)

Stripe is called through the official Node SDK (`stripe`, pinned exactly), one client created lazily in `src/lib/stripe.ts`. The client pins API version `2026-08-26.dahlia` (`STRIPE_API_VERSION`), so the response shapes the code reads don't follow the account's default version; change it only together with the parsing in `stripe.ts`, after reading the [changelog](https://docs.stripe.com/changelog). Create the webhook endpoint on the same API version. Until **all four** of these are set (and, in production, `NEXT_PUBLIC_APP_URL`), `/api/billing/status` reports `checkoutAvailable: false`, every upgrade button shows "Plus 即将开放 / Plus is coming soon", and checkout answers `503 BILLING_UNAVAILABLE`. No setting name ever reaches the browser.

| Variable | Value |
| --- | --- |
| `STRIPE_SECRET_KEY` | A **restricted key** (`rk_live_…` / `rk_test_…`), not the account's `sk_` secret key; see [Keys and secrets](#keys-and-secrets) |
| `STRIPE_PLUS_PRICE_ID_USD` | The Plus price for everyone: recurring, monthly, USD 1.99 |
| `STRIPE_WEBHOOK_SECRET` | Signing secret (`whsec_…`) of the webhook endpoint below |
| `NEXT_PUBLIC_APP_URL` | Public origin for Stripe's return URLs, e.g. `https://dream-reel.vercel.app`. **Required in production and must be `https://`** (the request Host header is not trusted); locally the request origin is used |
| `STRIPE_PLUS_PRICE_IDS_LEGACY` | Optional comma list of earlier Plus price ids that still grant Plus. **If you ever change a price id above, move the old one here**, or every reader still billed on it silently drops to Free at their next webhook |

Everyone pays the same USD price, whatever language they read in; Chinese pages show `$1.99` too. (Alipay and WeChat Pay don't support Checkout in subscription mode, so a CNY price wouldn't reach readers who only use them; cards in other currencies are converted by the reader's bank.) A reader who already has a Stripe customer (from an earlier subscription) checks out on that customer.

Webhook endpoint: `https://<your domain>/api/billing/webhook`, subscribed to exactly

- `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
- `invoice.paid` (Stripe's recommended signal to provision and extend access), `invoice.payment_failed`
- `charge.refunded`
- `charge.dispute.created`, `radar.early_fraud_warning.created`

Readers are found from Stripe ids: Checkout Session events link the new customer to the reader who opened the session (`client_reference_id`, trusted only on sessions this app created: `metadata.plan=plus` and our `integration_identifier`); every other event is mapped through the exact subscription already linked in our database, else its customer, with subscription metadata only as a fallback. A linked subscription never changes hands, and a customer linked to two readers is not guessed at; both are recorded as `needs_action`. `async_payment_succeeded` fulfils only when `payment_status` is `paid`. Subscription, invoice and checkout events all go through the same locked re-sync: the subscription (found on the invoice via `parent.subscription_details.subscription`) is read back from Stripe. A **full** refund of a subscription payment (`charge.refunded`, resolved charge → PaymentIntent → invoice payments → invoice → subscription) cancels that subscription immediately, as the refund policy says; partial refunds and one-off charges are left alone. Disputes and early fraud warnings are recorded as `needs_action` rows (ids only) for the owner.

Dream Reel sends no billing emails itself. In Dashboard → Billing → Revenue recovery, turn on **Smart Retries** and Stripe's customer emails for failed payments and expiring cards (and the upcoming-renewal reminder if you want one).

The handler verifies the signature (raw body, 5-minute tolerance, any of several `v1` signatures), records each event id once in `payment_events` (a failed event is not recorded, so Stripe's retry runs it again), and reads the subscription back from Stripe instead of trusting event order. Only a subscription billing one of the two configured price ids grants Plus; any other subscription is recorded as `free` and logged by id. If a reader ends up with two active Plus subscriptions (two Checkout tabs both paid), they keep the one that is paid and staying (active, no cancellation scheduled, not in trial; then the older), and the other is cancelled immediately. It is refunded (reason `duplicate`) only if the charge is its first invoice (`billing_reason=subscription_create`). Anything the code won't settle alone (a duplicate found after a renewal, a refund or cancel Stripe refuses, a payment it can't find) is still cancelled where possible, returns 2xx so later events keep flowing, and is recorded for the owner: `SELECT * FROM payment_events WHERE status = 'needs_action';`. Only transient Stripe failures (network, timeouts, 409/429, 5xx) and 401/403 make the webhook fail so Stripe retries; a 401/403 usually means the restricted key lacks a permission, so the log says so (code only) and Stripe emails the owner about the failing endpoint. `active` and `trialing` mean Plus until `current_period_end`; `past_due`, `unpaid`, `incomplete`, `incomplete_expired`, `paused` and `canceled` do not. The billing period is read from the subscription items (`items.data[].current_period_*`). Plan limits and usage periods are defined in `src/lib/billing.ts`.

Readers manage and cancel in the Stripe customer portal (Account → Manage Subscription), which needs a saved portal configuration in **both** test and live mode. **Turn plan switching (and quantity changes) off** in the portal: a reader switched to any other price would lose Plus, and there is nothing else to switch to. Stripe also asks for the policy pages at `/terms`, `/privacy` and `/refund` before activation. Their text is a draft the owner must review.

**Before going live, do a duplicate-refund dry run in test mode**: open Checkout in two tabs, pay both with a test card, and check that one subscription is cancelled and its payment refunded in the Dashboard (this exercises the invoice/payment shapes of your account's API version for real).

Test renewals, failed renewals and cancellation at period end with **test clocks** in the sandbox (Billing → Subscriptions → Test clocks): create a customer on a clock, subscribe via Checkout, then advance the clock past the period end and watch `invoice.paid` / `invoice.payment_failed` arrive.

### Keys and secrets

- **Restricted key, least privilege.** In Developers → API keys → Create restricted key, give it only what the code calls (everything else **None**):

  | Resource | Access | Used for |
  | --- | --- | --- |
  | Checkout Sessions | Write | `checkout.sessions.create` |
  | Customer portal | Write | `billingPortal.sessions.create` |
  | Subscriptions | Write | `subscriptions.retrieve`, `subscriptions.cancel` (duplicates, refunded subscriptions) |
  | Invoices | Read | `invoices.retrieve` (with `expand[]=payments`) |
  | Invoice payments | Read | `invoicePayments.list` (charge → invoice, refund lookup) |
  | Refunds | Write | `refunds.create` (duplicate subscriptions) |

  Write includes Read. Webhook verification needs no API permission (only the signing secret). Dashboard labels can differ slightly from these names; build and exercise the key in a sandbox first and add exactly what a `403` names (for example Customers: Read if Checkout asks for it when reusing a customer), then create the live key and expire any `sk_` key in use.
- **Vercel:** store `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` as **Sensitive** environment variables (write-only once saved), with live values only in the Production environment.
- **Sandboxes:** use separate [sandboxes](https://docs.stripe.com/sandboxes) rather than the shared test mode: one for local development (with `stripe listen`), one for the owner's acceptance tests (test clocks, the duplicate dry run). CI needs no Stripe key at all (every Stripe call in the test suite is mocked); if that ever changes, give CI its own sandbox and key.
- **GitHub:** keep secret scanning and push protection on (Settings → Code security), so a pushed Stripe key is blocked or flagged. Never commit `.env*` files or paste keys into issues.
- **Tax:** US sales tax and EU/UK VAT can apply to digital subscriptions. `automatic_tax` stays **off** on purpose: with Stripe Tax but no active registration Stripe collects nothing while it looks switched on. Before turning it on, add registrations under Tax → Registrations, then enable `automatic_tax` (and address collection) in `checkout/route.ts` together with prices set to the right tax behaviour.

Local check with the Stripe CLI: `stripe listen --forward-to localhost:3000/api/billing/webhook` prints a `whsec_…` for `STRIPE_WEBHOOK_SECRET`.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `CONFIGURATION_ERROR` / service not configured during image generation | Neither `FLATKEY_API_KEY` nor `OPENAI_API_KEY` is available to that deployment. Check project, environment scope, and redeployment. |
| `UPSTREAM_ERROR` / AI temporarily unavailable | The provider returned an unsuccessful response. Check provider status, model access, account limits, and sanitized server logs; this is not the same as a missing key. |
| Image upload fails after generation | Public Blob store access and credentials, image response format, and server logs. The provider and storage are separate services. |
| Title generation fails while analysis works | The standalone title endpoint still requires `OPENAI_API_KEY`, even when analysis uses Groq. |
| `/api/health` returns `503` | PostgreSQL is unreachable or the dedicated `DREAM_TEXT_ENCRYPTION_KEY` is missing. This endpoint does not test AI, Stripe, or Blob availability. |
| `QUOTA_EXCEEDED` | Review account usage and plan state; provider credits and application quotas are separate. |

## Architecture

```text
src/
  app/
    journal/page.tsx       Capture, conversation, analysis, autosave, image workflow
    journal/Darkroom.tsx   The developing ceremony for a generated image
    morning-pages/        Private daily freewriting and sketching (never sent to AI)
    archive/              Server-loaded archive, calendar, search, editor
    account/              Profile and account management
    pricing/              Subscription plans
    api/                  Authenticated data/AI/billing routes and health check
    notebook.css          Notebook design system (see DESIGN.md); globals.css holds only the base outside it
  auth.ts                 Credentials authentication and JWT sessions
  lib/
    db.ts                 Shared connection pool, versioned schema in one transaction (migrateSchema)
    dreams.ts             Validation, user-scoped SQL, row mapping
    dreamTextEncryption.ts Narrative encryption and key rotation
    dreamFollowUpAgent.ts Conversation state and recall policy
    dreamSupport.ts       Optional emotional support and self-report notes
    imagePrompt.ts        Content-specific image prompt assembly
    billing.ts            Subscriptions, quotas, usage refunds, webhook deduplication
    dreamAgentTelemetry.ts Feedback tokens and interaction telemetry
tests/                    Unit, database integration, and browser tests
evals/dream-agent/         Synthetic evaluations, replay, review and canary tools
docs/                     Agent evaluation and design documentation
```

## Privacy and Limits

- Raw and cleaned dream narratives are encrypted at rest with AES-256-GCM. This is **not** end-to-end encryption: the server decrypts text for the application, and requested AI operations send relevant content to external providers.
- Structured metadata such as titles, people, locations, and analysis fields is not covered by narrative encryption. Generated images use **public Blob URLs**; anyone with the URL can access them.
- Use a dedicated encryption key independent of `AUTH_SECRET`; production refuses to store or read dream text without it, and the health check reports `"encryption": "missing"`. To rotate, set a new `DREAM_TEXT_ENCRYPTION_KEY_ID` and list the old key in `DREAM_TEXT_PREVIOUS_ENCRYPTION_KEYS`: while that list is set, cold starts re-encrypt dream entries in batches. Morning Pages are not re-encrypted: keep the old key listed until existing pages have been re-saved, then clear `DREAM_TEXT_PREVIOUS_ENCRYPTION_KEYS`, which also stops the cold-start scan.
- Person relationships, person genders, and keyword aliases in the archive are stored in browser `localStorage`; they are not server-synchronized records.
- Keep application logs limited to operational metadata. Do not log dream text, prompts, model responses, credentials, or encryption keys. Agent aggregates are designed to exclude journal content.
- AI-generated emotions, stress scores, images, and interpretations can be inaccurate. They are not diagnoses or validated clinical measurements.

## Tests and Evaluation

```bash
npm run lint
npm run typecheck
npm run test:unit
npm run build
npm run start
```

Integration tests require `TEST_DATABASE_URL` and are skipped without it. **They truncate application tables: use a disposable test database, never production or a database containing personal records.** Vitest does not automatically load Next.js `.env.local`; export test variables in the shell.

```bash
export TEST_DATABASE_URL=postgresql://username:password@localhost:5432/dream_reel_test
npm run test:integration

npx playwright install chromium
npm run test:e2e
```

Playwright starts a development server on port 3000 and may reuse an existing one outside CI. Stop any server connected to a real database before running it. Browser tests create users and records. `npm test` runs the Vitest unit and integration suites, not Playwright.

CI uses Node.js 22 and the PostgreSQL preinstalled on the GitHub Ubuntu runner (16 on `ubuntu-latest`) to run lint, type checking (with unused locals and parameters as errors), knip, unit tests (including the i18n parity and dead-key test), integration tests, and a production build. A separate workflow runs a high-severity dependency audit. Browser tests and live AI evaluations are not part of that CI workflow.

`npm run eval:agent` makes real provider calls on synthetic cases and may incur charges. It defaults to OpenAI; set `DREAM_AGENT_EVAL_PROVIDER=groq` to use Groq. Evaluation artifacts default to a temporary directory outside the repository. Additional commands support replay, blind review, and canary checks.

See [Agent Improvement Loop](agent-improvement-loop.md) and [Evaluation Baseline](agent-eval-baseline.md) for the procedures and limitations. As the configured administrator, `/api/admin/agent-feedback?days=14&download=1` exports content-free aggregate metrics for `npm run eval:agent:canary -- snapshot.json`.

## Code quality

[docs/golden-principles.md](golden-principles.md) lists ten rules for this codebase (the notebook design system only, zh/en parity with no dead keys, no dead code, files under ~800 lines, dream text encrypted and never logged, error codes instead of internals, tested payments and auth, small PRs, reduced motion and accessible names, one helper per concern), each with how it is checked.

```bash
npm run knip      # unused files, exports and dependencies (a CI gate)
npm run quality   # writes quality/score.json and quality/REPORT.md: a 0–100 score per principle
```

Every day at 13:00 UTC (or by hand from the Actions tab), `.github/workflows/quality-sweep.yml` scores `main` and, unless a `quality-sweep` PR is already open, runs Claude through `anthropics/claude-code-action` with a read-only token. Main is scored first in a job without secrets; the sweep job then holds only the checkout, that score and the action, so no repository code runs next to the token. Claude can only read the checkout and edit files under `src/`, `docs/` and `tests/unit/` (plus its PR or issue draft); it has no shell, git, GitHub access or web. Its diff and drafts are size-limited and scanned for secret-like strings before they leave the job. A separate job with no secrets and no npm cache applies the diff and runs lint, tsc, knip, the unit tests and the score; that is the only place the agent's code runs. A third job, which runs no repository code, checks the diff against an allowlist (`src/`, `docs/`, new files in `tests/unit/`, minus API routes, server entry points, billing, auth, data and privacy modules, `package.json` files, `CLAUDE.md` / `AGENTS.md` and the gates; regular ASCII-named text files only; at most 150 lines in 10 files; no edited or deleted tests), commits it as `github-actions[bot]`, pushes `quality-sweep/<date>-<slug>`, opens the PR labelled `quality-sweep` and dispatches CI, the dependency audit and the merge gate with the run's id. When the fix needs a protected path it files Claude's drafted issue instead. Full lists: `.github/quality-sweep-prompt.md` and the `ALLOWED` / `PROTECTED` patterns in both workflows.

`.github/workflows/quality-automerge.yml` is the merge gate. It always runs from `main`'s copy, never checks out the PR, switches auto-merge off first on every run, and turns it back on (squash, pinned to the checked head commit) only when the PR provably comes from that sweep run (the run is `quality-sweep.yml` on `main`, named in the PR body, and the PR's single commit sits on the commit the run started from), every commit belongs to the GitHub-linked `github-actions[bot]` account, and the same path, mode and size rules hold. Any human push, label or reopen on a sweep PR leaves auto-merge off with a comment asking for review. A last job fails the run if `main` was force-pushed or gained a commit that did not come through a merged PR while the sweep ran.

**Branch protection on `main` is the backstop for all of this**: nothing above should be able to land code on `main` without a pull request and a green CI run, and nothing (not GitHub Actions, not the Claude GitHub App) may be on the bypass list.

Owner setup (once):

1. Run `claude setup-token` locally (Claude Pro or Max) and add the token as the repository secret `CLAUDE_CODE_OAUTH_TOKEN` (Settings → Secrets and variables → Actions). Sweep runs draw from that subscription's usage limits. Until the secret exists, the sweep skips itself with a notice instead of failing. The Claude GitHub App (https://github.com/apps/claude) is not needed for the sweep, which runs Claude with the workflow's own read-only token; install it only if you also want `@claude` on issues and PRs.
2. Settings → Actions → General → Workflow permissions: enable **Allow GitHub Actions to create and approve pull requests** (the publish job opens the PR with the workflow token).
3. Settings → General → enable **Allow auto-merge**.
4. Settings → Branches (or Rules) → protect `main`: **Require a pull request before merging** and **Require status checks to pass** with the checks **verify** (CI) and **audit** (dependency audit; the sweep dispatches both on its PR branch), plus **Vercel** if you require the preview deploy; no bypass for anyone automated. Auto-merge only waits for required checks. Requiring one approval instead of zero keeps every sweep PR waiting for you, which is a fine stricter setting.

Merges done by auto-merge are made with the workflow token, so the `push` runs of CI and the dependency audit on `main` do not start for them; the PR's dispatched runs are the checks.
