import { describe, expect, it } from "vitest";
import { parseRegistration } from "@/lib/auth/register-input";

describe("registration input", () => {
  it("accepts a name, email, and password", () => {
    expect(parseRegistration({
      email: "  Player@Example.com ",
      password: "correct-horse",
      displayName: "  Player  One ",
    })).toEqual({
      ok: true,
      email: "player@example.com",
      password: "correct-horse",
      displayName: "Player One",
    });
  });

  it("uses the mailbox name when the display name is blank", () => {
    expect(parseRegistration({ email: "ada@example.com", password: "12345678", displayName: "   " })).toMatchObject({
      ok: true,
      displayName: "ada",
    });
  });

  it("rejects a missing email or a short password", () => {
    expect(parseRegistration({ email: "not-an-email", password: "12345678", displayName: "Ada" }).ok).toBe(false);
    expect(parseRegistration({ email: "ada@example.com", password: "short", displayName: "Ada" })).toEqual({
      ok: false,
      error: "weak-password",
    });
  });
});
