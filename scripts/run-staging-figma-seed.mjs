#!/usr/bin/env node
/**
 * Drive the staged figma seed endpoint in small chunks so Netlify
 * request timeouts do not abort demo population.
 */
import { existsSync, readFileSync } from "node:fs";
import { stderr } from "node:process";

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(".env.local");
loadEnvFile(".env");

const site = (process.env.NEXT_PUBLIC_SITE_URL || "https://derivative-market.netlify.app").replace(/\/$/, "");
const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required.");

async function call(search) {
  const url = `${site}/api/dev/seed-figma?${search}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: text.slice(0, 400) };
  }
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body)}`);
  return body;
}

async function main() {
  stderr.write(`Seeding via ${site}\n`);
  const users = await call("phase=users&force=1");
  stderr.write(`users=${users.users} markets=${users.marketCount}\n`);

  let marketIndex = 0;
  let tradeIndex = 0;
  let trades = 0;
  while (marketIndex != null) {
    const result = await call(
      `phase=market&marketIndex=${marketIndex}&tradeIndex=${tradeIndex}&force=1`,
    );
    trades += result.trades ?? 0;
    stderr.write(
      `market ${marketIndex + 1}/${result.marketCount} tradeIndex=${tradeIndex} -> +${result.trades} trades\n`,
    );
    if (result.nextTradeIndex != null && result.nextIndex === marketIndex) {
      tradeIndex = result.nextTradeIndex;
      continue;
    }
    marketIndex = result.nextIndex;
    tradeIndex = result.nextTradeIndex ?? 0;
  }

  const balances = await call("phase=balances&force=1");
  stderr.write(`balances updated users=${balances.users}; total trades=${trades}\n`);
}

main().catch((error) => {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
