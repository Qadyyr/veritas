#!/usr/bin/env node
/**
 * Apply db/schema.sql to a hosted SQLite database (Turso).
 *
 * Usage:
 *   TURSO_DATABASE_URL=libsql://<db>.turso.io TURSO_AUTH_TOKEN=<token> bun run db:turso
 *
 * The script is idempotent (CREATE ... IF NOT EXISTS), so it is safe to run
 * again after schema changes.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@libsql/client";

const url = process.env.TURSO_DATABASE_URL;
if (!url) {
  console.error("TURSO_DATABASE_URL is required (e.g. libsql://<your-db>.turso.io)");
  process.exit(1);
}

const db = createClient({
  url,
  authToken: process.env.TURSO_AUTH_TOKEN || undefined,
});

const script = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
const statements = script
  .split(";")
  .map((s) =>
    s
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .trim()
  )
  .filter((s) => s.length > 0);

for (const sql of statements) {
  await db.execute(sql);
}

console.log(`[turso] applied ${statements.length} statements to ${url}`);
