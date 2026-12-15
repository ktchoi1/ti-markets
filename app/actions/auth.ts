"use server";

import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { provisionDemoAdmin } from "@/lib/auth/demo";
import { provisionVerifiedSupabaseUser } from "@/lib/auth/provision";
import { enableSelfServeAllowlist, ensureConfirmedPasswordAccount } from "@/lib/auth/register";
import { parseRegistration } from "@/lib/auth/register-input";
import { database } from "@/lib/db/client";
import {
  clearSessionCookie,
  createDemoAdminSession,
  createMockSession,
  demoAdminIsEnabled,
  mockAuthIsEnabled,
  setDemoAdminSessionCookie,
  setMockSessionCookie,
} from "@/lib/auth/session";
import { hasCurrentConsent, requireUser } from "@/lib/auth/guards";

export async function mockLogin(formData: FormData): Promise<void> {
  if (!mockAuthIsEnabled()) redirect("/login?error=mock-disabled");
  const email = String(formData.get("email") ?? "").trim().toLocaleLowerCase();
  if (!email || email.length > 320) redirect("/login?error=invalid-email");
  const sql = database();
  const userId = await sql.begin(async (tx) => {
    const [allowed] = await tx<{ expectedDisplayName: string | null; isAdmin: boolean }[]>`
      select expected_display_name as "expectedDisplayName", is_admin as "isAdmin"
      from allowlist_entries where email = ${email} and enabled = true
    `;
    if (!allowed) return null;
    const [existing] = await tx<{ id: string }[]>`
      select user_id as id from user_identities where email = ${email}
    `;
    if (existing) return existing.id;
    const [created] = await tx<{ id: string }[]>`
      insert into users (display_name, is_admin)
      values (${allowed.expectedDisplayName ?? email.split("@")[0]}, ${allowed.isAdmin}) returning id
    `;
    await tx`insert into user_identities (user_id, email) values (${created.id}, ${email})`;
    const configuredBalance = Number(process.env.STARTING_BALANCE ?? 1000);
    const startingBalance = Number.isFinite(configuredBalance) && configuredBalance >= 0 ? configuredBalance : 1000;
    await tx`insert into wallets (user_id, available_balance) values (${created.id}, ${startingBalance})`;
    await tx`
      insert into research_events (event_type, actor_user_id, subject_user_id, payload)
      values ('user.provisioned', ${created.id}, ${created.id}, ${tx.json({ authenticationMode: "local-mock" })})
    `;
    return created.id;
  });
  if (!userId) redirect("/login?error=not-allowed");
  await setMockSessionCookie(await createMockSession(userId));
  redirect((await hasCurrentConsent(userId)) ? "/markets" : "/consent");
}

async function loginRedirectUrl(): Promise<string> {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured) {
    const url = new URL(configured);
    if (url.protocol !== "https:" && url.hostname !== "localhost") {
      throw new Error("NEXT_PUBLIC_SITE_URL must use HTTPS outside local development.");
    }
    return new URL("/auth/callback", url).toString();
  }
  if (process.env.NODE_ENV !== "development") {
    throw new Error("NEXT_PUBLIC_SITE_URL is required for production authentication.");
  }
  const origin = (await headers()).get("origin");
  if (!origin) throw new Error("Could not determine the local application URL.");
  return new URL("/auth/callback", origin).toString();
}

function supabaseBrowserClient(cookieStore: Awaited<ReturnType<typeof cookies>>) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Supabase public authentication settings are required.");
  return createServerClient(url, key, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (values) => values.forEach(({ name, value, options }) => cookieStore.set(name, value, options)),
    },
  });
}

export async function requestEmailLogin(formData: FormData): Promise<void> {
  const email = String(formData.get("email") ?? "").trim().toLocaleLowerCase();
  if (!email || email.length > 320) redirect("/login?error=invalid-email");

  const sql = database();
  const [allowed] = await sql<{ enabled: boolean }[]>`
    select enabled from allowlist_entries where email = ${email}
  `;
  if (!allowed?.enabled) redirect("/login?error=not-allowed");

  // Supabase stores the PKCE verifier in this cookie so the link callback can
  // exchange its code in the same browser securely.
  const supabase = supabaseBrowserClient(await cookies());
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: await loginRedirectUrl() },
  });
  if (error) {
    console.error("Unable to request Supabase email sign-in", error);
    redirect("/login?error=email-unavailable");
  }
  redirect("/login?message=check-email");
}

export async function passwordLogin(formData: FormData): Promise<void> {
  const email = String(formData.get("email") ?? "").trim().toLocaleLowerCase();
  const password = String(formData.get("password") ?? "");
  if (!email || email.length > 320) redirect("/login?error=invalid-email");
  if (!password || password.length > 256) redirect("/login?error=invalid-credentials");

  const sql = database();
  const [allowed] = await sql<{ enabled: boolean }[]>`
    select enabled from allowlist_entries where email = ${email}
  `;
  if (!allowed?.enabled) redirect("/login?error=not-allowed");

  const supabase = supabaseBrowserClient(await cookies());
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  const user = data.user;
  if (error || !user?.email || !user.email_confirmed_at) {
    redirect("/login?error=invalid-credentials");
  }

  const provisioned = await provisionVerifiedSupabaseUser(user.id, user.email);
  if (!provisioned) {
    await supabase.auth.signOut();
    redirect("/login?error=not-allowed");
  }
  if (!provisioned.active) {
    await supabase.auth.signOut();
    redirect("/login?error=account-inactive");
  }
  redirect((await hasCurrentConsent(provisioned.id)) ? "/markets" : "/consent");
}

export async function registerAccount(formData: FormData): Promise<void> {
  const parsed = parseRegistration({
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
    displayName: String(formData.get("displayName") ?? ""),
  });
  if (!parsed.ok) redirect(`/login?error=${parsed.error}`);

  const authUser = await ensureConfirmedPasswordAccount(parsed.email, parsed.password, parsed.displayName);
  if ("error" in authUser) {
    redirect(`/login?error=${authUser.error === "unavailable" ? "signup-unavailable" : "signup-rejected"}`);
  }

  let provisioned: { id: string; active: boolean } | null;
  try {
    await enableSelfServeAllowlist(parsed.email, parsed.displayName);
    provisioned = await provisionVerifiedSupabaseUser(authUser.id, parsed.email);
  } catch (error) {
    console.error("Unable to save account", error);
    redirect("/login?error=signup-unavailable");
  }
  if (!provisioned) redirect("/login?error=signup-rejected");
  if (!provisioned.active) redirect("/login?error=account-inactive");

  let supabase;
  try {
    supabase = supabaseBrowserClient(await cookies());
  } catch (error) {
    console.error("Unable to start sign-in session", error);
    redirect("/login?error=signup-unavailable");
  }
  const { data, error } = await supabase.auth.signInWithPassword({ email: parsed.email, password: parsed.password });
  if (error || !data.user?.email || !data.user.email_confirmed_at) {
    redirect("/login?error=invalid-credentials");
  }
  redirect((await hasCurrentConsent(provisioned.id)) ? "/markets" : "/consent");
}

export async function demoAdminLogin(): Promise<void> {
  if (!demoAdminIsEnabled()) redirect("/login?error=demo-disabled");
  const email = (process.env.DEMO_ADMIN_EMAIL ?? "admin@example.test").trim().toLocaleLowerCase();
  const userId = await provisionDemoAdmin(email);
  await setDemoAdminSessionCookie(await createDemoAdminSession(userId));
  redirect("/admin");
}

export async function acceptConsent(): Promise<void> {
  const user = await requireUser();
  const sql = database();
  try {
    await sql.begin(async (tx) => {
      const [document] = await tx<{ version: string; title: string }[]>`
        select version, title from consent_documents where retired_at is null order by active_from desc limit 1
      `;
      if (!document) throw new Error("No active consent document is configured.");
      await tx`
        insert into consent_records (user_id, document_version, action, policy_snapshot)
        values (${user.id}, ${document.version}, 'accepted', ${tx.json({ title: document.title })})
      `;
      await tx`
        insert into research_events (event_type, actor_user_id, subject_user_id, payload)
        values ('consent.accepted', ${user.id}, ${user.id}, ${tx.json({ documentVersion: document.version })})
      `;
    });
  } catch (error) {
    console.error("Unable to record consent", error);
    redirect("/consent?error=consent-failed");
  }
  redirect("/markets");
}

export async function logout(): Promise<void> {
  await clearSessionCookie();
  try {
    const supabase = supabaseBrowserClient(await cookies());
    await supabase.auth.signOut();
  } catch {
    // Local mock/demo sessions do not require Supabase credentials.
  }
  redirect("/login");
}
