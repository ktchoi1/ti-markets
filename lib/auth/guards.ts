import "server-only";
import { redirect } from "next/navigation";
import { database } from "@/lib/db/client";
import { getSessionUser, type SessionUser } from "./session";

export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.status !== "active") redirect("/login?error=account-inactive");
  return user;
}

export async function hasCurrentConsent(userId: string): Promise<boolean> {
  const sql = database();
  const [row] = await sql<{ consented: boolean }[]>`
    select exists (
      select 1
      from consent_records cr
      join consent_documents cd on cd.version = cr.document_version
      where cr.user_id = ${userId}
        and cd.retired_at is null
        and cr.action = 'accepted'
        and not exists (
          select 1 from consent_records later
          where later.user_id = cr.user_id
            and later.occurred_at > cr.occurred_at
            and later.action in ('declined', 'withdrawal_requested')
        )
    ) as consented
  `;
  return row?.consented ?? false;
}

export async function requireConsentedUser(): Promise<SessionUser> {
  const user = await requireUser();
  if (!(await hasCurrentConsent(user.id))) redirect("/consent");
  return user;
}

export async function requireAdmin(): Promise<SessionUser> {
  // Admin tools are operational, not research-participation gated.
  const user = await requireUser();
  if (!user.isAdmin) redirect("/markets");
  return user;
}
