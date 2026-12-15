import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { provisionVerifiedSupabaseUser } from "@/lib/auth/provision";

function safeNext(value: string | null): string {
  return value?.startsWith("/") && !value.startsWith("//") ? value : "/markets";
}

export async function GET(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const code = request.nextUrl.searchParams.get("code");
  if (!url || !key || !code) return NextResponse.redirect(new URL("/login?error=auth-failed", request.url));
  const response = NextResponse.redirect(new URL(safeNext(request.nextUrl.searchParams.get("next")), request.url));
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookies) => cookies.forEach(({ name, value, options }) => response.cookies.set(name, value, options)),
    },
  });
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  const user = data.user;
  if (error || !user?.email || !user.email_confirmed_at) {
    return NextResponse.redirect(new URL("/login?error=auth-failed", request.url));
  }
  const provisioned = await provisionVerifiedSupabaseUser(user.id, user.email);
  if (!provisioned) return NextResponse.redirect(new URL("/login?error=not-allowed", request.url));
  if (!provisioned.active) return NextResponse.redirect(new URL("/login?error=account-inactive", request.url));
  return response;
}
