import { NextResponse } from "next/server";
import { hasCurrentConsent } from "@/lib/auth/guards";
import { getSessionUser } from "@/lib/auth/session";
import { listMessages, removedMessageIds } from "@/lib/chat/service";

export const dynamic = "force-dynamic";

/** Polled by open chats: messages after `after`, and IDs removed since `removedSince`. */
export async function GET(request: Request, { params }: { params: Promise<{ marketId: string }> }) {
  const user = await getSessionUser();
  if (!user || user.status !== "active" || !(await hasCurrentConsent(user.id))) {
    return NextResponse.json({ error: "Sign in to view the chat." }, { status: 401 });
  }
  const { marketId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(marketId)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const url = new URL(request.url);
  const after = Math.max(0, Math.floor(Number(url.searchParams.get("after")) || 0));
  const removedSince = new Date(url.searchParams.get("removedSince") ?? 0);
  const serverTime = new Date();
  const [messages, removedIds] = await Promise.all([
    listMessages(marketId, { id: user.id, isAdmin: user.isAdmin }, after),
    removedMessageIds(marketId, Number.isNaN(removedSince.getTime()) ? new Date(0) : removedSince),
  ]);
  return NextResponse.json(
    { messages, removedIds, serverTime: serverTime.toISOString() },
    { headers: { "cache-control": "no-store" } },
  );
}
