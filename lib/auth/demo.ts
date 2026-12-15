import "server-only";
import { database } from "@/lib/db/client";

export async function provisionDemoAdmin(email: string): Promise<string> {
  const sql = database();
  return sql.begin(async (tx) => {
    const [existing] = await tx<{ id: string }[]>`
      select user_id as id from user_identities where email = ${email}
    `;
    let id = existing?.id;
    if (!id) {
      const [created] = await tx<{ id: string }[]>`
        insert into users (display_name, is_admin) values ('Instructor Demo', true) returning id
      `;
      id = created.id;
      await tx`
        insert into user_identities (user_id, email, email_verified_at)
        values (${id}, ${email}, now())
      `;
      await tx`
        insert into research_events (event_type, actor_user_id, subject_user_id, payload)
        values ('user.provisioned', ${id}, ${id}, ${tx.json({ authenticationMode: "instructor-demo" })})
      `;
    }

    await tx`update users set is_admin = true, status = 'active' where id = ${id}`;
    const configuredBalance = Number(process.env.STARTING_BALANCE ?? 1000);
    const startingBalance = Number.isFinite(configuredBalance) && configuredBalance >= 0 ? configuredBalance : 1000;
    await tx`
      insert into wallets (user_id, available_balance) values (${id}, ${startingBalance})
      on conflict (user_id) do nothing
    `;

    const [document] = await tx<{ version: string; title: string }[]>`
      select version, title from consent_documents where retired_at is null order by active_from desc limit 1
    `;
    if (!document) throw new Error("No active consent document is configured.");
    const [consent] = await tx<{ consented: boolean }[]>`
      select exists (
        select 1 from consent_records cr
        where cr.user_id = ${id}
          and cr.document_version = ${document.version}
          and cr.action = 'accepted'
          and not exists (
            select 1 from consent_records later
            where later.user_id = cr.user_id
              and later.occurred_at > cr.occurred_at
              and later.action in ('declined', 'withdrawal_requested')
          )
      ) as consented
    `;
    if (!consent.consented) {
      await tx`
        insert into consent_records (user_id, document_version, action, policy_snapshot)
        values (${id}, ${document.version}, 'accepted', ${tx.json({ title: document.title, demo: true })})
      `;
    }
    return id;
  });
}
