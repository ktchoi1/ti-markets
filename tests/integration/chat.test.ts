import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listMessages, postMessage, removedMessageIds, removeMessage } from "@/lib/chat/service";
import { updateResearchSettings } from "@/lib/research/admin";
import { createTestMarket, createUser, resetDatabase, sql, testDatabaseUrl, type TestUser } from "./helpers";

const integration = describe.skipIf(!testDatabaseUrl);

// Lets a test post again without waiting out the per-user rate limit.
async function skipRateLimit(user: TestUser) {
  await sql!`update market_messages set created_at = created_at - interval '1 minute' where user_id = ${user.id}`;
}

integration("market chat", () => {
  let admin: TestUser;
  let alice: TestUser;
  let bob: TestUser;

  beforeAll(async () => {
    await resetDatabase();
    admin = await createUser("Admin", true);
    alice = await createUser("Alice");
    bob = await createUser("Bob");
  }, 30_000);

  afterAll(async () => { await sql?.end(); });

  it("uses stable nicknames in anonymous markets, real names for admins, and 'You' for the viewer", async () => {
    const market = await createTestMarket(admin.id);
    await updateResearchSettings(admin.id, {
      marketId: market.id, marketCategory: "public", experimentCondition: "anonymous-chat", experimentVersion: "v1",
      tradingRule: "unrestricted", disclosurePolicy: "anonymous", assignmentMethod: "manual",
      allowedOutcomeIds: [], controllerUserIds: [], informationInsiderUserIds: [], emergencyChange: false,
    });
    await postMessage(bob.id, { marketId: market.id, body: "First message" });
    await postMessage(alice.id, { marketId: market.id, body: "  A reply\nwith two lines  " });
    await skipRateLimit(bob);
    await postMessage(bob.id, { marketId: market.id, body: "Third message" });

    const asAlice = await listMessages(market.id, { id: alice.id, isAdmin: false });
    expect(asAlice.map((message) => [message.authorLabel, message.body, message.isOwn])).toEqual([
      ["Trader 1", "First message", false],
      ["You", "A reply\nwith two lines", true],
      ["Trader 1", "Third message", false],
    ]);
    // Nothing sent to a member reveals another member's real name.
    expect(JSON.stringify(asAlice)).not.toContain("Bob");

    const asAdmin = await listMessages(market.id, { id: admin.id, isAdmin: true });
    expect(asAdmin.map((message) => message.authorLabel)).toEqual(["Bob (Trader 1)", "Alice (Trader 2)", "Bob (Trader 1)"]);
  });

  it("shows real names by default, since new markets use a named disclosure policy", async () => {
    const market = await createTestMarket(admin.id);
    await skipRateLimit(bob);
    await postMessage(bob.id, { marketId: market.id, body: "Named hello" });
    const [message] = await listMessages(market.id, { id: alice.id, isAdmin: false });
    expect(message.authorLabel).toBe("Bob");
  });

  it("returns only newer messages after a cursor", async () => {
    const market = await createTestMarket(admin.id);
    await skipRateLimit(alice);
    await postMessage(alice.id, { marketId: market.id, body: "one" });
    const [first] = await listMessages(market.id, { id: bob.id, isAdmin: false });
    await skipRateLimit(alice);
    await postMessage(alice.id, { marketId: market.id, body: "two" });
    const newer = await listMessages(market.id, { id: bob.id, isAdmin: false }, first.sequenceId);
    expect(newer.map((message) => message.body)).toEqual(["two"]);
    expect(await listMessages(market.id, { id: bob.id, isAdmin: false }, newer[0].sequenceId)).toEqual([]);
  });

  it("rejects empty, overlong and too-frequent messages", async () => {
    const market = await createTestMarket(admin.id);
    await skipRateLimit(alice);
    await expect(postMessage(alice.id, { marketId: market.id, body: "   " })).rejects.toThrow("1 to 500 characters");
    await expect(postMessage(alice.id, { marketId: market.id, body: "x".repeat(501) })).rejects.toThrow("1 to 500 characters");
    await postMessage(alice.id, { marketId: market.id, body: "x".repeat(500) });
    await expect(postMessage(alice.id, { marketId: market.id, body: "again" })).rejects.toThrow("too quickly");

    // Two simultaneous posts from the same user: exactly one gets through.
    await skipRateLimit(alice);
    const results = await Promise.allSettled([
      postMessage(alice.id, { marketId: market.id, body: "race 1" }),
      postMessage(alice.id, { marketId: market.id, body: "race 2" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  });

  it("lets only admins remove messages, keeps the record, and reports the removal to open chats", async () => {
    const market = await createTestMarket(admin.id);
    await skipRateLimit(bob);
    await postMessage(bob.id, { marketId: market.id, body: "Something rude" });
    const [message] = await listMessages(market.id, { id: alice.id, isAdmin: false });
    const before = new Date(Date.now() - 1000);

    await expect(removeMessage(alice.id, message.id)).rejects.toThrow("Only admins");
    await removeMessage(admin.id, message.id);
    await expect(removeMessage(admin.id, message.id)).rejects.toThrow("already removed");

    const [after] = await listMessages(market.id, { id: alice.id, isAdmin: false });
    expect(after.body).toBeNull();
    expect(await removedMessageIds(market.id, before)).toEqual([message.id]);
    const [stored] = await sql!<{ body: string; removedBy: string }[]>`
      select body, removed_by as "removedBy" from market_messages where id = ${message.id}
    `;
    expect(stored).toEqual({ body: "Something rude", removedBy: admin.id });
    const [{ events }] = await sql!<{ events: number }[]>`
      select count(*)::int as events from research_events where event_type = 'chat.message_removed' and market_id = ${market.id}
    `;
    expect(events).toBe(1);
  });
});
