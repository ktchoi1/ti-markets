import "server-only";
import { z } from "zod";
import { database } from "@/lib/db/client";

export const MAX_MESSAGE_LENGTH = 500;
const MIN_SECONDS_BETWEEN_MESSAGES = 2;
const PAGE_SIZE = 60;

/** An expected, user-facing chat failure. */
export class ChatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatError";
  }
}

export type ChatMessage = {
  id: string;
  sequenceId: number;
  /** Real name in named markets (and always for admins); otherwise a stable "Trader N" nickname. */
  authorLabel: string;
  /** Stable per author within a market; used for avatar color and grouping. */
  authorKey: string;
  isOwn: boolean;
  /** null once an admin has removed the message. */
  body: string | null;
  createdAt: string;
};

export type ChatViewer = { id: string; isAdmin: boolean };

const postSchema = z.object({
  marketId: z.string().uuid(),
  body: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
});

/**
 * Messages after `afterSequence` (or the latest page when omitted), oldest first.
 * Nicknames number authors in the order they first spoke in the market, so they stay stable.
 */
export async function listMessages(marketId: string, viewer: ChatViewer, afterSequence = 0): Promise<ChatMessage[]> {
  const sql = database();
  const rows = await sql<{
    id: string; sequenceId: string; userId: string; displayName: string; body: string; removed: boolean;
    createdAt: Date; authorNumber: string; disclosurePolicy: string;
  }[]>`
    with authors as (
      select user_id, row_number() over (order by min(sequence_id)) as author_number
      from market_messages where market_id = ${marketId}
      group by user_id
    ),
    page as (
      select * from market_messages
      where market_id = ${marketId} and sequence_id > ${afterSequence}
      order by sequence_id ${afterSequence > 0 ? sql`asc` : sql`desc`}
      limit ${PAGE_SIZE}
    )
    select p.id, p.sequence_id::text as "sequenceId", p.user_id as "userId", u.display_name as "displayName",
      p.body, p.removed_at is not null as removed, p.created_at as "createdAt",
      a.author_number::text as "authorNumber", c.disclosure_policy as "disclosurePolicy"
    from page p
    join users u on u.id = p.user_id
    join authors a on a.user_id = p.user_id
    join markets m on m.id = p.market_id
    join market_condition_versions c on c.market_id = m.id and c.version = m.current_condition_version
    order by p.sequence_id asc
  `;
  return rows.map((row) => {
    const nickname = `Trader ${row.authorNumber}`;
    const named = row.disclosurePolicy === "named";
    const authorLabel = named ? row.displayName : viewer.isAdmin ? `${row.displayName} (${nickname})` : nickname;
    return {
      id: row.id,
      sequenceId: Number(row.sequenceId),
      authorLabel: row.userId === viewer.id ? "You" : authorLabel,
      authorKey: named || viewer.isAdmin ? row.displayName : nickname,
      isOwn: row.userId === viewer.id,
      body: row.removed ? null : row.body,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

/** IDs of messages in this market removed after `since`, so open chats can hide them. */
export async function removedMessageIds(marketId: string, since: Date): Promise<string[]> {
  const rows = await database()<{ id: string }[]>`
    select id from market_messages where market_id = ${marketId} and removed_at > ${since}
  `;
  return rows.map((row) => row.id);
}

export async function postMessage(userId: string, raw: z.input<typeof postSchema>): Promise<void> {
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) throw new ChatError(`Messages must be 1 to ${MAX_MESSAGE_LENGTH} characters.`);
  const input = parsed.data;
  const sql = database();
  await sql.begin(async (tx) => {
    // Serializes a user's posts so the rate limit cannot be raced.
    await tx`select pg_advisory_xact_lock(hashtextextended(${`chat:${userId}`}, 0))`;
    const [market] = await tx<{ status: string }[]>`select status from markets where id = ${input.marketId}`;
    if (!market || market.status === "draft") throw new ChatError("This market's chat is not available.");
    const [recent] = await tx<{ tooSoon: boolean }[]>`
      select exists (
        select 1 from market_messages
        where user_id = ${userId} and created_at > now() - make_interval(secs => ${MIN_SECONDS_BETWEEN_MESSAGES})
      ) as "tooSoon"
    `;
    if (recent.tooSoon) throw new ChatError("You're sending messages too quickly. Wait a moment.");
    await tx`insert into market_messages (market_id, user_id, body) values (${input.marketId}, ${userId}, ${input.body})`;
  });
}

export async function removeMessage(adminId: string, messageId: string): Promise<void> {
  if (!z.string().uuid().safeParse(messageId).success) throw new ChatError("Message not found.");
  const sql = database();
  await sql.begin(async (tx) => {
    const [admin] = await tx<{ isAdmin: boolean }[]>`select is_admin as "isAdmin" from users where id = ${adminId}`;
    if (!admin?.isAdmin) throw new ChatError("Only admins can remove messages.");
    const [message] = await tx<{ marketId: string; userId: string }[]>`
      update market_messages set removed_at = now(), removed_by = ${adminId}
      where id = ${messageId} and removed_at is null
      returning market_id as "marketId", user_id as "userId"
    `;
    if (!message) throw new ChatError("Message not found or already removed.");
    await tx`
      insert into research_events (event_type, actor_user_id, subject_user_id, market_id, payload)
      values ('chat.message_removed', ${adminId}, ${message.userId}, ${message.marketId}, ${tx.json({ messageId })})
    `;
  });
}
