import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { database } from "@/lib/db/client";

export type ConfirmedAuthAccount = { id: string } | { error: "unavailable" | "rejected" };

function adminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function emailAlreadyRegistered(error: { message: string; code?: string }): boolean {
  return error.code === "email_exists" || /already (been )?registered|already exists/i.test(error.message);
}

async function findAuthUserId(admin: SupabaseClient, email: string): Promise<string | null> {
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const match = data.users.find((user) => user.email?.toLocaleLowerCase() === email);
    if (match) return match.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

/** Creates a confirmed password user, or sets that password when the email already exists. */
export async function ensureConfirmedPasswordAccount(
  email: string,
  password: string,
  displayName: string,
): Promise<ConfirmedAuthAccount> {
  const admin = adminClient();
  if (!admin) return { error: "unavailable" };
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: displayName },
  });
  if (!created.error && created.data.user?.id) return { id: created.data.user.id };
  if (!created.error || !emailAlreadyRegistered(created.error)) {
    console.error("Unable to create account", created.error);
    return { error: "rejected" };
  }
  try {
    const existingId = await findAuthUserId(admin, email);
    if (!existingId) return { error: "rejected" };
    const updated = await admin.auth.admin.updateUserById(existingId, {
      password,
      email_confirm: true,
      user_metadata: { display_name: displayName },
    });
    if (updated.error || !updated.data.user?.id) {
      console.error("Unable to update account password", updated.error);
      return { error: "rejected" };
    }
    return { id: updated.data.user.id };
  } catch (error) {
    console.error("Unable to find the existing account", error);
    return { error: "rejected" };
  }
}

/** Lets this email sign in. Keeps an existing display name and admin flag. */
export async function enableSelfServeAllowlist(email: string, displayName: string): Promise<void> {
  const sql = database();
  await sql`
    insert into allowlist_entries (email, expected_display_name, enabled)
    values (${email}, ${displayName}, true)
    on conflict (email) do update
      set enabled = true,
          expected_display_name = coalesce(allowlist_entries.expected_display_name, excluded.expected_display_name)
  `;
}
