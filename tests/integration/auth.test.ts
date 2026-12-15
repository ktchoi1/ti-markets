import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { provisionVerifiedSupabaseUser } from "@/lib/auth/provision";
import { enableSelfServeAllowlist } from "@/lib/auth/register";
import { resetDatabase, sql, testDatabaseUrl } from "./helpers";

const integration = describe.skipIf(!testDatabaseUrl);

integration("Supabase authentication provisioning", () => {
  beforeAll(resetDatabase, 30_000);
  afterAll(async () => { await sql?.end(); });

  it("provisions an allowlisted verified user exactly once", async () => {
    const email = `approved-${randomUUID()}@example.test`;
    const authId = randomUUID();
    await sql!`
      insert into allowlist_entries (email, expected_display_name, is_admin)
      values (${email}, 'Approved Participant', true)
    `;

    const first = await provisionVerifiedSupabaseUser(authId, email);
    const second = await provisionVerifiedSupabaseUser(authId, email);

    expect(first).toEqual({ id: expect.any(String), active: true });
    expect(second).toEqual(first);
    const [account] = await sql!<{ count: number; isAdmin: boolean; balance: string; linkedId: string }[]>`
      select count(*) over ()::int as count, u.is_admin as "isAdmin", w.available_balance as balance,
        i.supabase_auth_user_id as "linkedId"
      from users u join user_identities i on i.user_id = u.id join wallets w on w.user_id = u.id
      where i.email = ${email}
    `;
    expect(account).toEqual({ count: 1, isAdmin: true, balance: "1000.000000", linkedId: authId });
  });

  it("opens a self-serve account once and returns the same id on the next login", async () => {
    const email = `player-${randomUUID()}@example.test`;
    const authId = randomUUID();
    await enableSelfServeAllowlist(email, "Player One");

    const first = await provisionVerifiedSupabaseUser(authId, email);
    const second = await provisionVerifiedSupabaseUser(authId, email);

    expect(first).toEqual({ id: expect.any(String), active: true });
    expect(second).toEqual(first);
    const [account] = await sql!<{ count: number; displayName: string; balance: string; linkedId: string; wallets: number }[]>`
      select count(*) over ()::int as count, u.display_name as "displayName", w.available_balance as balance,
        i.supabase_auth_user_id as "linkedId",
        (select count(*)::int from wallets where user_id = u.id) as wallets
      from users u join user_identities i on i.user_id = u.id join wallets w on w.user_id = u.id
      where i.email = ${email}
    `;
    expect(account).toEqual({
      count: 1,
      displayName: "Player One",
      balance: "1000.000000",
      linkedId: authId,
      wallets: 1,
    });
  });

  it("reenables an existing allowlist email without changing its name or admin flag", async () => {
    const email = `kept-${randomUUID()}@example.test`;
    await sql!`
      insert into allowlist_entries (email, expected_display_name, is_admin, enabled)
      values (${email}, 'Kept', true, false)
    `;
    await enableSelfServeAllowlist(email, "New Name");
    const [row] = await sql!<{ displayName: string; isAdmin: boolean; enabled: boolean }[]>`
      select expected_display_name as "displayName", is_admin as "isAdmin", enabled
      from allowlist_entries where email = ${email}
    `;
    expect(row).toEqual({ displayName: "Kept", isAdmin: true, enabled: true });
  });

  it("rejects users who are not allowlisted or whose identity is already linked", async () => {
    expect(await provisionVerifiedSupabaseUser(randomUUID(), `blocked-${randomUUID()}@example.test`)).toBeNull();

    const email = `linked-${randomUUID()}@example.test`;
    await sql!`insert into allowlist_entries (email) values (${email})`;
    expect(await provisionVerifiedSupabaseUser(randomUUID(), email)).toEqual({ id: expect.any(String), active: true });
    expect(await provisionVerifiedSupabaseUser(randomUUID(), email)).toBeNull();
  });
});
