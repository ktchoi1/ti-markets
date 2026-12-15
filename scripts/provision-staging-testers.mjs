#!/usr/bin/env node
/**
 * Upsert staging allowlist rows and ensure confirmed password accounts exist.
 * Password is read privately from the TTY/stdin and never printed.
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (.env.local ok).
 */
import { existsSync, readFileSync } from "node:fs";
import { stdin as input, stdout as output, stderr } from "node:process";
import { createClient } from "@supabase/supabase-js";

const ACCOUNTS = [
  { email: "admin@example.test", displayName: "admin", isAdmin: true },
  { email: "alex@example.test", displayName: "alex", isAdmin: false },
  { email: "jordan@example.test", displayName: "jordan", isAdmin: false },
  { email: "morgan@example.test", displayName: "morgan", isAdmin: false },
  { email: "casey@example.test", displayName: "casey", isAdmin: false },
  { email: "riley@example.test", displayName: "riley", isAdmin: false },
  { email: "quinn@example.test", displayName: "quinn", isAdmin: false },
  { email: "skyler@example.test", displayName: "skyler", isAdmin: false },
  { email: "jamie@example.test", displayName: "jamie", isAdmin: false },
  { email: "drew@example.test", displayName: "drew", isAdmin: false },
  { email: "avery@example.test", displayName: "avery", isAdmin: false },
];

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

async function listAllUsers(supabase) {
  const users = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    users.push(...(data.users ?? []));
    if (!data.users?.length || data.users.length < 200) break;
  }
  return users;
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  }

  const password = await readPassword(`Password for ${ACCOUNTS.length} staging accounts (hidden): `);
  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { error: allowlistError } = await supabase.from("allowlist_entries").upsert(
    ACCOUNTS.map((account) => ({
      email: account.email,
      expected_display_name: account.displayName,
      is_admin: account.isAdmin,
      enabled: true,
    })),
    { onConflict: "email" },
  );
  if (allowlistError) throw allowlistError;
  stderr.write(`Allowlist upserted (${ACCOUNTS.length} emails).\n`);

  const { data: identities, error: identityError } = await supabase
    .from("user_identities")
    .select("user_id, email")
    .in("email", ACCOUNTS.map((account) => account.email));
  if (identityError) throw identityError;
  const displayByEmail = new Map(ACCOUNTS.map((account) => [account.email, account]));
  for (const identity of identities ?? []) {
    const account = displayByEmail.get(String(identity.email).toLocaleLowerCase());
    if (!account) continue;
    const { error } = await supabase
      .from("users")
      .update({ display_name: account.displayName, is_admin: account.isAdmin })
      .eq("id", identity.user_id);
    if (error) throw error;
  }

  const existing = await listAllUsers(supabase);
  const byEmail = new Map(existing.map((user) => [user.email?.toLocaleLowerCase(), user]));

  let created = 0;
  let updated = 0;
  for (const account of ACCOUNTS) {
    const current = byEmail.get(account.email);
    if (current) {
      const { error } = await supabase.auth.admin.updateUserById(current.id, {
        password,
        email_confirm: true,
        user_metadata: { display_name: account.displayName },
      });
      if (error) throw new Error(`${account.email}: ${error.message}`);
      updated += 1;
      stderr.write(`updated ${account.email}\n`);
    } else {
      const { error } = await supabase.auth.admin.createUser({
        email: account.email,
        password,
        email_confirm: true,
        user_metadata: { display_name: account.displayName },
      });
      if (error) throw new Error(`${account.email}: ${error.message}`);
      created += 1;
      stderr.write(`created ${account.email}\n`);
    }
  }

  stderr.write(`Done. created=${created} updated=${updated}\n`);
}

main().catch((error) => {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
