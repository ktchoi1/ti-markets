#!/usr/bin/env node
/**
 * Set a password on an existing Supabase Auth user via the Admin API.
 *
 * Requires:
 *   NEXT_PUBLIC_SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *
 * Usage:
 *   npm run auth:set-password -- --user-id <uuid> --email <email>
 * Both flags are required.
 *
 * The password is read privately from the TTY (or stdin when piped).
 * It is never printed, logged, or written to disk by this script.
 */
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output, stderr } from "node:process";
import { createClient } from "@supabase/supabase-js";

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(".env.local");
loadEnvFile(".env");

function parseArgs(argv) {
  const args = { email: "", userId: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--email" && value) {
      args.email = value.trim().toLocaleLowerCase();
      i += 1;
    } else if (flag === "--user-id" && value) {
      args.userId = value.trim();
      i += 1;
    } else if (flag === "--help" || flag === "-h") {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return args;
}

async function readPassword(prompt) {
  if (!input.isTTY) {
    const chunks = [];
    for await (const chunk of input) chunks.push(chunk);
    const value = Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
    if (!value) throw new Error("Password was empty on stdin.");
    return value;
  }

  output.write(prompt);
  input.setRawMode?.(true);
  input.resume();
  input.setEncoding("utf8");

  let value = "";
  await new Promise((resolve, reject) => {
    const onData = (char) => {
      if (char === "\n" || char === "\r" || char === "\u0004") {
        input.setRawMode?.(false);
        input.pause();
        input.off("data", onData);
        output.write("\n");
        resolve(undefined);
        return;
      }
      if (char === "\u0003") {
        input.setRawMode?.(false);
        input.pause();
        input.off("data", onData);
        output.write("\n");
        reject(new Error("Interrupted."));
        return;
      }
      if (char === "\u007f" || char === "\b") {
        value = value.slice(0, -1);
        return;
      }
      value += char;
    };
    input.on("data", onData);
  });

  if (!value) throw new Error("Password was empty.");
  return value;
}

async function confirm(question) {
  if (!input.isTTY) return true;
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(question)).trim().toLocaleLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    stderr.write(
      "Usage: npm run auth:set-password -- --user-id <uuid> --email <email>\n" +
        "Reads the password privately from the TTY. Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.\n",
    );
    return;
  }
  if (!args.email || !args.userId) {
    throw new Error("Both --email and --user-id are required.");
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  }

  stderr.write(`Updating password for existing Supabase user ${args.userId} (${args.email}).\n`);
  stderr.write("No email will be sent. The account ID will be preserved.\n");
  if (!(await confirm("Continue? [y/N] "))) {
    stderr.write("Cancelled.\n");
    process.exitCode = 1;
    return;
  }

  const password = await readPassword("New password (input hidden): ");
  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { data: existing, error: getError } = await supabase.auth.admin.getUserById(args.userId);
  if (getError) throw getError;
  const existingEmail = existing.user?.email?.trim().toLocaleLowerCase();
  if (!existing.user) throw new Error("User was not found.");
  if (existingEmail !== args.email) {
    throw new Error(`Refusing to update: expected ${args.email}, found ${existingEmail ?? "(missing email)"}.`);
  }

  const { data, error } = await supabase.auth.admin.updateUserById(args.userId, {
    password,
    email_confirm: true,
  });

  if (error) throw error;
  if (!data.user || data.user.id !== args.userId) {
    throw new Error("Password update did not return the expected user ID.");
  }

  stderr.write(`Password updated for ${data.user.id}. Email remains ${data.user.email}.\n`);
}

main().catch((error) => {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
