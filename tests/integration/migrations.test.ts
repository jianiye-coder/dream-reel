import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { ensureSchema, getPool, migrateSchema, SCHEMA_VERSION } from "@/lib/db";

const hasDatabase = Boolean(process.env.TEST_DATABASE_URL);
const databaseDescribe = hasDatabase ? describe : describe.skip;

databaseDescribe("schema migrations in PostgreSQL", () => {
  const extra: Pool[] = [];
  const pool = () => {
    const p = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
    extra.push(p);
    return p;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.DREAM_TEXT_ENCRYPTION_KEY = "integration-encryption-secret";
    await ensureSchema();
  });

  afterAll(async () => {
    await Promise.all(extra.map((p) => p.end()));
  });

  it("is a no-op when the version is already applied", async () => {
    expect(await migrateSchema(pool())).toBe(false);
  });

  it("lets exactly one of several racing deploys apply it, and leaves one version row", async () => {
    await getPool().query("DELETE FROM schema_version WHERE version = $1", [SCHEMA_VERSION]);
    const results = await Promise.all([migrateSchema(pool()), migrateSchema(pool()), migrateSchema(pool())]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const { rows } = await getPool().query("SELECT count(*)::int AS n FROM schema_version WHERE version = $1", [SCHEMA_VERSION]);
    expect(rows[0].n).toBe(1);
  });
});
