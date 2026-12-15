"use server";

import { requireConsentedUser } from "@/lib/auth/guards";
import { ChatError, postMessage, removeMessage } from "@/lib/chat/service";

export type ChatActionResult = { ok: true } | { ok: false; message: string };

async function asResult(step: () => Promise<void>): Promise<ChatActionResult> {
  try {
    await step();
    return { ok: true };
  } catch (error) {
    if (error instanceof ChatError) return { ok: false, message: error.message };
    throw error;
  }
}

export async function postChatMessageAction(marketId: string, body: string): Promise<ChatActionResult> {
  const user = await requireConsentedUser();
  return asResult(() => postMessage(user.id, { marketId, body }));
}

export async function removeChatMessageAction(messageId: string): Promise<ChatActionResult> {
  const user = await requireConsentedUser();
  return asResult(() => removeMessage(user.id, messageId));
}
