import { redirect } from "next/navigation";
import { demoAdminLogin, mockLogin, passwordLogin, registerAccount } from "@/app/actions/auth";
import { demoAdminIsEnabled, getSessionUser, mockAuthIsEnabled } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; message?: string }> }) {
  if (await getSessionUser()) redirect("/markets");
  const { error } = await searchParams;
  const messages: Record<string, string> = {
    "not-allowed": "No account for that email yet. Create one below.",
    "invalid-email": "Enter a valid email.",
    "invalid-name": "Enter a name up to 80 characters.",
    "weak-password": "Use a password of at least 8 characters.",
    "invalid-credentials": "Incorrect email or password.",
    "signup-unavailable": "Account creation is not available right now. Try again shortly.",
    "signup-rejected": "That email could not be used. Try a different email.",
    "mock-disabled": "Local mock login is disabled.",
    "demo-disabled": "Instructor demo login is disabled.",
    "account-inactive": "This account is not active.",
    "auth-failed": "Your sign-in session is invalid or has expired. Try again.",
    "email-unavailable": "We could not send a sign-in email. Please try again shortly.",
  };
  return (
    <main className="login-screen">
      <section className="login-panel">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="login-crest" src="/ti-crest.png" alt="" width={123} height={123} />
        <div className="login-copy">
          <h1>Welcome to TI Markets.</h1>
          <p className="login-lead">Create an account, then sign in again with the same email and password.</p>
          <div className="login-rule" aria-hidden />
          {error ? <p className="login-alert" role="alert">{messages[error] ?? "Could not log in."}</p> : null}
          {mockAuthIsEnabled() ? (
            <form className="login-form" action={mockLogin}>
              <label htmlFor="email">
                <span>Email</span>
                <input id="email" name="email" type="email" autoCapitalize="none" autoComplete="email" required placeholder="Type your email" />
              </label>
              <button type="submit">Continue with email</button>
            </form>
          ) : (
            <>
            <form className="login-form" action={passwordLogin}>
              <label htmlFor="email">
                <span>Email</span>
                <input id="email" name="email" type="email" autoCapitalize="none" autoComplete="username" required placeholder="you@example.com" />
              </label>
              <label htmlFor="password">
                <span>Password</span>
                <input id="password" name="password" type="password" autoComplete="current-password" required minLength={8} maxLength={256} />
              </label>
              <button type="submit">Sign in</button>
            </form>
            <form className="login-form" action={registerAccount}>
              <label htmlFor="signup-name">
                <span>Name</span>
                <input id="signup-name" name="displayName" autoComplete="nickname" required maxLength={80} placeholder="Your name" />
              </label>
              <label htmlFor="signup-email">
                <span>Email</span>
                <input id="signup-email" name="email" type="email" autoCapitalize="none" autoComplete="email" required placeholder="you@example.com" />
              </label>
              <label htmlFor="signup-password">
                <span>Password</span>
                <input id="signup-password" name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={256} />
              </label>
              <button type="submit">Create account</button>
              <p className="login-note">The same email and password will sign you in next time.</p>
            </form>
            </>
          )}
          {demoAdminIsEnabled() ? (
            <div className="login-form">
              <form action={demoAdminLogin}>
                <button type="submit">Enter instructor demo</button>
              </form>
              <p className="login-note">Opens a shared play-money administrator account for course evaluation.</p>
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}
