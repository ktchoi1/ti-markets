const EMAIL = /^[^\s@]+@[^\s@]+$/;

export type Registration =
  | { ok: true; email: string; password: string; displayName: string }
  | { ok: false; error: "invalid-email" | "weak-password" | "invalid-name" };

export function parseRegistration(raw: { email: string; password: string; displayName: string }): Registration {
  const email = raw.email.trim().toLocaleLowerCase();
  const password = raw.password;
  const requestedName = raw.displayName.trim().replace(/\s+/g, " ");
  if (!EMAIL.test(email) || email.length > 320) return { ok: false, error: "invalid-email" };
  if (password.length < 8 || password.length > 256) return { ok: false, error: "weak-password" };
  const displayName = (requestedName || email.split("@")[0]).slice(0, 80);
  if (displayName.length < 1) return { ok: false, error: "invalid-name" };
  return { ok: true, email, password, displayName };
}
