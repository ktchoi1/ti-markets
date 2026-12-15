import "server-only";
import { database } from "@/lib/db/client";

export type ProvisionedSupabaseUser = { id: string; active: boolean };

export async function provisionVerifiedSupabaseUser(supabaseAuthUserId: string, email: string): Promise<ProvisionedSupabaseUser | null> {
  const normalizedEmail = email.trim().toLocaleLowerCase();
  if (!normalizedEmail || normalizedEmail.length > 320) return null;
  const sql = database();
  return sql.begin(async (tx) => {
    const [allowed] = await tx<{ expectedDisplayName: string | null; isAdmin: boolean; enabled: boolean }[]>`
      select expected_display_name as "expectedDisplayName", is_admin as "isAdmin", enabled
      from allowlist_entries where email = ${normalizedEmail} for update
    `;
    if (!allowed?.enabled) return null;
    const [byAuthId] = await tx<{ id: string; status: "active" | "suspended" | "withdrawn" }[]>`
      select u.id, u.status from users u join user_identities i on i.user_id = u.id
      where i.supabase_auth_user_id = ${supabaseAuthUserId}
    `;
    if (byAuthId) return { id: byAuthId.id, active: byAuthId.status === "active" };
    const [byEmail] = await tx<{ id: string; status: "active" | "suspended" | "withdrawn"; linkedId: string | null }[]>`
      select u.id, u.status, i.supabase_auth_user_id as "linkedId"
      from users u join user_identities i on i.user_id = u.id
      where i.email = ${normalizedEmail} for update
    `;
    if (byEmail) {
      if (byEmail.linkedId && byEmail.linkedId !== supabaseAuthUserId) return null;
      await tx`update user_identities set supabase_auth_user_id = ${supabaseAuthUserId}, email_verified_at = now() where user_id = ${byEmail.id}`;
      return { id: byEmail.id, active: byEmail.status === "active" };
    }
    const [created] = await tx<{ id: string }[]>`
      insert into users (display_name, is_admin)
      values (${allowed.expectedDisplayName ?? normalizedEmail.split("@")[0]}, ${allowed.isAdmin}) returning id
    `;
    await tx`insert into user_identities (user_id, email, supabase_auth_user_id, email_verified_at)
      values (${created.id}, ${normalizedEmail}, ${supabaseAuthUserId}, now())`;
    const configuredBalance = Number(process.env.STARTING_BALANCE ?? 1000);
    const balance = Number.isFinite(configuredBalance) && configuredBalance >= 0 ? configuredBalance : 1000;
    await tx`insert into wallets (user_id, available_balance) values (${created.id}, ${balance})`;
    await tx`insert into research_events (event_type, actor_user_id, subject_user_id, payload)
      values ('user.provisioned', ${created.id}, ${created.id}, ${tx.json({ authenticationMode: "supabase-email" })})`;
    return { id: created.id, active: true };
  });
}
