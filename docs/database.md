# Database: migrations and connection pooling

## How the schema is applied

`src/lib/db.ts` owns the schema. `SCHEMA_VERSION` is the version the code expects. `migrateSchema()` applies the DDL in **one transaction on one connection**, guarded by `pg_advisory_xact_lock`, so concurrent deploys or cold starts serialise and a failed migration leaves nothing half done.

It runs in two places:

1. **Right after `next build`, before a production deployment takes traffic.** `npm run build` runs `next build && tsx scripts/migrate.ts` (also available on its own as `npm run migrate`). Running it after the build means a failed build never leaves the schema ahead of the live code.
   - On Vercel it runs only for production builds; preview builds skip it. Without `DATABASE_URL` it skips.
   - The Vercel project's Build Command must stay the default (`npm run build`). An override to `next build` would skip the migration, and the request fallback below would do it instead.
   - Failures are classified in `scripts/migrate-errors.ts`:
     - If the database is unreachable (refused, timed out, dropped, too many connections), it warns and the build continues.
     - A lock timeout or deadlock is retried once.
     - Anything else fails the build. That includes configuration mistakes: a wrong password, an unknown database or host, or a pooler that doesn't know the tenant.
2. **As a fallback on a request.** `ensureSchema()` checks `schema_version` once per instance (a single `SELECT`). If the version is missing, as in local development, tests or preview deployments, it calls the same `migrateSchema()`.
   - On the Hobby plan, environment variables usually apply to every environment. If a preview shares the production `DATABASE_URL`, its first request migrates production. Give previews their own database if that matters.

The migration sets `lock_timeout = 5s`. `ALTER TABLE` holds strong locks until `COMMIT`, so it gives up instead of making live requests queue behind it.

## Changing the schema: expand, then contract

Production migrates at the end of the build, while the previous deployment is still serving. Instant Rollback can also bring an older deployment back onto the newer schema. So:

- A release may **add** tables, columns and indexes. Keep new columns nullable or give them defaults.
- A release must **not drop or rename** anything the previous release still reads or writes. Stop using it first, and drop it one release later (as v12 did for the unused tables).

Edit `applySchema()` and bump `SCHEMA_VERSION`.

## Connection pooling (Supabase)

Nothing in the app needs a session-mode connection any more:

- The schema lock is transaction-scoped.
- Queries use unnamed statements.
- The transactions in billing and rate limiting run on one checked-out client.

This was verified by running the whole integration suite through PgBouncer in `pool_mode = transaction`, including two migrations racing on a fresh database.

That means `DATABASE_URL` can use Supabase's **transaction pooler** (port **6543**) instead of the session pooler (5432). This is the setup Supabase recommends for serverless, because connections are returned to the pool after each transaction instead of being held by every warm instance.

To switch:

1. In Supabase, open Project Settings → Database → Connection string and pick "Transaction pooler".
2. In Vercel, open the project's Environment Variables and set `DATABASE_URL` for Production to that string.
3. Redeploy.

The production build's migration step and the app both work through the transaction pooler.
