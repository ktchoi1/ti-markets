import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createHash } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";
import { database } from "@/lib/db/client";

const MOCK_COOKIE = "ti_mock_session";
const DEMO_COOKIE = "ti_demo_session";

export type SessionUser = {
  id: string;
  displayName: string;
  email: string;
  isAdmin: boolean;
  status: "active" | "suspended" | "withdrawn";
};

export function mockAuthIsEnabled(): boolean {
  return process.env.NODE_ENV === "development" && process.env.ENABLE_LOCAL_MOCK_AUTH === "true";
}

export function demoAdminIsEnabled(): boolean {
  // This bypasses normal participant authentication, so it must never be
  // enabled implicitly by a hosting environment or site name.
  return process.env.ENABLE_DEMO_ADMIN === "true";
}

function mockSecret(): Uint8Array {
  const secret = process.env.MOCK_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("MOCK_AUTH_SECRET must contain at least 32 characters.");
  return new TextEncoder().encode(secret);
}

function demoSecret(): Uint8Array {
  const secret = process.env.DEMO_AUTH_SECRET;
  if (secret && secret.length >= 32) return new TextEncoder().encode(secret);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DEMO_AUTH_SECRET or DATABASE_URL is required for demo authentication.");
  return createHash("sha256").update("tiger-markets-instructor-demo\0").update(databaseUrl).digest();
}

export async function createMockSession(userId: string): Promise<string> {
  if (!mockAuthIsEnabled()) throw new Error("Mock authentication is disabled.");
  return new SignJWT({ userId, mode: "local-mock" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("12h")
    .sign(mockSecret());
}

export async function createDemoAdminSession(userId: string): Promise<string> {
  if (!demoAdminIsEnabled()) throw new Error("Demo administrator authentication is disabled.");
  return new SignJWT({ userId, mode: "demo-admin" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("8h")
    .sign(demoSecret());
}

async function userForId(userId: string): Promise<SessionUser | null> {
  const sql = database();
  const [user] = await sql<SessionUser[]>`
    select u.id, u.display_name as "displayName", i.email::text, u.is_admin as "isAdmin", u.status
    from users u join user_identities i on i.user_id = u.id
    where u.id = ${userId}
  `;
  return user ?? null;
}

async function mockUser(): Promise<SessionUser | null> {
  if (!mockAuthIsEnabled()) return null;
  const token = (await cookies()).get(MOCK_COOKIE)?.value;
  if (!token) return null;
  try {
    const verified = await jwtVerify(token, mockSecret());
    if (verified.payload.mode !== "local-mock" || typeof verified.payload.userId !== "string") return null;
    return userForId(verified.payload.userId);
  } catch {
    return null;
  }
}

async function demoAdminUser(): Promise<SessionUser | null> {
  if (!demoAdminIsEnabled()) return null;
  const token = (await cookies()).get(DEMO_COOKIE)?.value;
  if (!token) return null;
  try {
    const verified = await jwtVerify(token, demoSecret());
    if (verified.payload.mode !== "demo-admin" || typeof verified.payload.userId !== "string") return null;
    const user = await userForId(verified.payload.userId);
    return user?.isAdmin ? user : null;
  } catch {
    return null;
  }
}

async function verifiedSupabaseUser(): Promise<SessionUser | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  const cookieStore = await cookies();
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (values) => {
        try {
          values.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Server Components may be read-only; proxy.ts refreshes those requests.
        }
      },
    },
  });
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user?.email_confirmed_at) return null;
  const sql = database();
  const [user] = await sql<SessionUser[]>`
    select u.id, u.display_name as "displayName", i.email::text, u.is_admin as "isAdmin", u.status
    from users u join user_identities i on i.user_id = u.id
    where i.supabase_auth_user_id = ${data.user.id}
  `;
  return user ?? null;
}

export async function getSessionUser(): Promise<SessionUser | null> {
  return (await demoAdminUser()) ?? (await mockUser()) ?? verifiedSupabaseUser();
}

export async function setMockSessionCookie(token: string): Promise<void> {
  if (!mockAuthIsEnabled()) throw new Error("Mock authentication is disabled.");
  (await cookies()).set(MOCK_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    path: "/",
    maxAge: 60 * 60 * 12,
  });
}

export async function setDemoAdminSessionCookie(token: string): Promise<void> {
  if (!demoAdminIsEnabled()) throw new Error("Demo administrator authentication is disabled.");
  (await cookies()).set(DEMO_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 8,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(MOCK_COOKIE);
  cookieStore.delete(DEMO_COOKIE);
}
