// Applies the database schema right after `next build` (package.json "build"), before the new
// deployment takes traffic, so requests don't run DDL. Running after the build means a failed
// build never leaves the schema ahead of the code that is live. It skips when there is nothing to
// migrate against:
//   - no DATABASE_URL (a plain local build)
//   - a Vercel preview build. Previews still migrate on their first request, as before; if a
//     preview shares the production DATABASE_URL, that request migrates production. Give previews
//     their own database to avoid it.
// See scripts/migrate-errors.ts for which failures stop the build. docs/database.md has the rules.
import { getPool, migrateSchema, SCHEMA_VERSION } from "../src/lib/db";
import { classifyMigrationError } from "./migrate-errors";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("migrate: no DATABASE_URL, skipping");
    return;
  }
  if (process.env.VERCEL && process.env.VERCEL_ENV !== "production") {
    console.log(`migrate: ${process.env.VERCEL_ENV ?? "non-production"} build, skipping (migrates on first request)`);
    return;
  }
  const pool = getPool();
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        const applied = await migrateSchema(pool);
        console.log(applied ? `migrate: applied schema v${SCHEMA_VERSION}` : `migrate: schema v${SCHEMA_VERSION} already applied`);
        return;
      } catch (error) {
        const kind = classifyMigrationError(error);
        const code = (error as { code?: string }).code ?? "no code";
        if (kind === "retry" && attempt === 1) {
          console.warn(`migrate: ${code}, retrying once`);
          await new Promise((resolve) => setTimeout(resolve, 3000));
          continue;
        }
        if (kind === "outage") {
          console.warn(`migrate: database unreachable (${code}); the first request will migrate instead`);
          return;
        }
        throw error;
      }
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((error) => {
  const code = (error as { code?: string }).code;
  console.error(`migrate: failed${code ? ` (${code})` : ""}:`, error instanceof Error ? error.message : error);
  process.exit(1);
});
