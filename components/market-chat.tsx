"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { postChatMessageAction, removeChatMessageAction } from "@/app/actions/chat";
import type { ChatMessage } from "@/lib/chat/service";
import { SITE_TIME_ZONE, siteDayKey } from "@/lib/time";

const POLL_MS = 3000;
const MAX_LENGTH = 500;
const GROUP_GAP_MS = 5 * 60 * 1000;
const AVATAR_COLORS = ["#1d5c40", "#a1531b", "#3b5b8c", "#7a4b8c", "#8c6b1d", "#2f7a7a"];

function colorFor(key: string): string {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function initialsFor(label: string): string {
  const nickname = label.match(/^Trader (\d+)/);
  if (nickname) return `T${nickname[1]}`;
  const parts = label.replace(/\(.*\)/, "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

function dayLabel(date: Date): string {
  const now = Date.now();
  const day = siteDayKey(date);
  if (day === siteDayKey(new Date(now))) return "Today";
  // Noon-to-noon steps stay on the right calendar day across daylight-saving changes.
  if (day === siteDayKey(new Date(now - 86_400_000))) return "Yesterday";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: SITE_TIME_ZONE }).format(date);
}

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: SITE_TIME_ZONE });

export function MarketChat({ marketId, initialMessages, initialServerTime, isAdmin, viewerKey }: {
  marketId: string;
  initialMessages: ChatMessage[];
  initialServerTime: string;
  isAdmin: boolean;
  /** Avatar color key for the viewer's own messages. */
  viewerKey: string;
}) {
  const [messages, setMessages] = useState(initialMessages);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unseen, setUnseen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  const cursor = useRef({ after: initialMessages.at(-1)?.sequenceId ?? 0, removedSince: initialServerTime });

  useEffect(() => { setMounted(true); }, []);

  const poll = useCallback(async () => {
    const { after, removedSince } = cursor.current;
    try {
      const response = await fetch(`/api/markets/${marketId}/chat?after=${after}&removedSince=${encodeURIComponent(removedSince)}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json() as { messages: ChatMessage[]; removedIds: string[]; serverTime: string };
      cursor.current = {
        after: data.messages.at(-1)?.sequenceId ?? after,
        removedSince: data.serverTime,
      };
      if (!data.messages.length && !data.removedIds.length) return;
      const removed = new Set(data.removedIds);
      setMessages((current) => {
        const known = new Set(current.map((message) => message.id));
        return [...current, ...data.messages.filter((message) => !known.has(message.id))]
          .map((message) => (removed.has(message.id) ? { ...message, body: null } : message));
      });
      if (data.messages.length && !stickToBottom.current) setUnseen(true);
    } catch {
      // Network hiccups are retried on the next poll.
    }
  }, [marketId]);

  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === "visible") void poll(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void poll(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [poll]);

  // Follow new messages only when the reader is already at the bottom. Day dividers appear once
  // mounted (they depend on the viewer's time zone), so scroll again after they render.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight;
  }, [messages, mounted]);

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    stickToBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    if (stickToBottom.current) setUnseen(false);
  };

  const jumpToLatest = () => {
    const list = listRef.current;
    if (list) list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
    stickToBottom.current = true;
    setUnseen(false);
  };

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    const result = await postChatMessageAction(marketId, body);
    setSending(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setDraft("");
    if (inputRef.current) inputRef.current.style.height = "";
    stickToBottom.current = true;
    await poll();
    inputRef.current?.focus();
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  async function remove(messageId: string) {
    const result = await removeChatMessageAction(messageId);
    if (!result.ok) setError(result.message);
    else setMessages((current) => current.map((message) => (message.id === messageId ? { ...message, body: null } : message)));
  }

  return (
    <section className="chat-card" aria-labelledby="chat-title">
      <header className="chat-head">
        <h2 id="chat-title">Live chat</h2>
        <span className="chat-live"><i aria-hidden />Live</span>
      </header>

      <div className="chat-list" ref={listRef} onScroll={onScroll} role="log" aria-live="polite" aria-label="Chat messages">
        {messages.length === 0 ? (
          <div className="chat-empty">
            <strong>No messages yet</strong>
            <span>Start the conversation about this market.</span>
          </div>
        ) : messages.map((message, index) => {
          const previous = messages[index - 1];
          const created = new Date(message.createdAt);
          const newDay = mounted && (!previous || siteDayKey(new Date(previous.createdAt)) !== siteDayKey(created));
          const grouped = previous != null && !newDay && previous.authorKey === message.authorKey
            && previous.isOwn === message.isOwn && created.getTime() - new Date(previous.createdAt).getTime() < GROUP_GAP_MS;
          const color = colorFor(message.isOwn ? viewerKey : message.authorKey);
          return (
            <div key={message.id}>
              {newDay ? <div className="chat-day"><span>{dayLabel(created)}</span></div> : null}
              <div className={`chat-message${message.isOwn ? " own" : ""}${grouped ? " grouped" : ""}`}>
                {!message.isOwn ? (
                  <span className="chat-avatar" style={{ background: grouped ? "transparent" : color }} aria-hidden>
                    {grouped ? "" : initialsFor(message.authorLabel)}
                  </span>
                ) : null}
                <div className="chat-content">
                  {!grouped ? (
                    <div className="chat-meta">
                      <strong>{message.authorLabel}</strong>
                      {mounted ? <time dateTime={message.createdAt}>{timeFormat.format(created)}</time> : null}
                    </div>
                  ) : null}
                  <div className="chat-bubble-row">
                    <p className={`chat-bubble${message.body === null ? " removed" : ""}`}>
                      {message.body ?? "Message removed by an admin"}
                    </p>
                    {isAdmin && message.body !== null ? (
                      <button type="button" className="chat-remove" onClick={() => void remove(message.id)} aria-label="Remove message">Remove</button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {unseen ? <button type="button" className="chat-jump" onClick={jumpToLatest}>New messages ↓</button> : null}

      <form className="chat-compose" onSubmit={send}>
        <textarea
          ref={inputRef}
          value={draft}
          rows={1}
          maxLength={MAX_LENGTH}
          placeholder="Write a message…"
          aria-label="Message"
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setDraft(event.target.value);
            event.target.style.height = "";
            event.target.style.height = `${Math.min(event.target.scrollHeight, 120)}px`;
          }}
        />
        <button type="submit" className="chat-send" disabled={sending || !draft.trim()} aria-label="Send message">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M12 19V5M5 12l7-7 7 7" />
          </svg>
        </button>
      </form>
      <div className="chat-foot">
        {error ? <span className="chat-error" role="alert">{error}</span> : <span>Enter to send · Shift+Enter for a new line</span>}
        {draft.length > MAX_LENGTH - 100 ? <span>{draft.length}/{MAX_LENGTH}</span> : null}
      </div>
    </section>
  );
}
