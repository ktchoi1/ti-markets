import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { createMarket } from "@/lib/markets/service";

export const testDatabaseUrl = process.env.TEST_DATABASE_URL;
// Migration files contain an explicit BEGIN/COMMIT and therefore use one connection.
export const sql = testDatabaseUrl ? postgres(testDatabaseUrl, { max: 1, prepare: false }) : null;

export type TestUser = { id: string; email: string };

/** Drops and recreates the public schema. Integration files must run sequentially. */
export async function resetDatabase(): Promise<void> {
  process.env.DATABASE_URL = testDatabaseUrl;
  await sql!.unsafe("drop schema public cascade; create schema public;");
  const migrations = path.resolve("supabase/migrations");
  for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
    await sql!.file(path.join(migrations, file));
  }
}

export async function createUser(name: string, isAdmin = false, balance = 1000): Promise<TestUser> {
  const email = `${name.toLocaleLowerCase().replaceAll(" ", "-")}-${randomUUID()}@example.test`;
  const [user] = await sql!<{ id: string }[]>`
    insert into users (display_name, is_admin) values (${name}, ${isAdmin}) returning id
  `;
  await sql!`insert into user_identities (user_id, email) values (${user.id}, ${email})`;
  await sql!`insert into wallets (user_id, available_balance) values (${user.id}, ${balance})`;
  await sql!`
    insert into consent_records (user_id, document_version, action)
    values (${user.id}, '2026-10-draft', 'accepted')
  `;
  return { id: user.id, email };
}

export async function createTestMarket(creatorId: string, outcomes: string[] = ["YES", "NO"], liquidityParameter = 100) {
  const id = await createMarket(creatorId, {
    question: `Will integration test ${randomUUID()} pass?`,
    resolutionCriteria: "Resolve YES when the test passes.",
    tradingClosesAt: new Date(Date.now() + 86_400_000),
    liquidityParameter,
    outcomes,
  });
  const rows = await sql!<{ id: string; label: string }[]>`
    select id, label from market_outcomes where market_id = ${id} order by display_order
  `;
  return { id, outcomeIds: rows.map((row) => row.id), labels: rows.map((row) => row.label) };
}
