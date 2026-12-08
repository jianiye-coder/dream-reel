// How the post-build migration (scripts/migrate.ts) treats a failure.
//
// "outage": the database couldn't be reached right now. The build goes on; the first request
//           migrates instead, so an unrelated fix can still ship during a database blip.
// "retry":  lock timeout or deadlock against live traffic; worth one more try.
// "fail":   anything else, including configuration mistakes (wrong password, unknown database or
//           host, a pooler that doesn't know the tenant). Shipping would only return 500s.

export type MigrationFailure = "outage" | "retry" | "fail";

const OUTAGE_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "EPIPE", "53300", "57P03"]);
const RETRY_CODES = new Set(["55P03", "40P01"]); // lock_not_available, deadlock_detected

export function classifyMigrationError(error: unknown): MigrationFailure {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && RETRY_CODES.has(code)) return "retry";
  if (typeof code === "string" && OUTAGE_CODES.has(code)) return "outage";
  const message = error instanceof Error ? error.message : "";
  // node-postgres' own connect timeout and dropped connections carry no code
  if (!code && /connection timeout|Connection terminated/i.test(message)) return "outage";
  return "fail";
}
