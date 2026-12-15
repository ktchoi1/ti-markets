begin;

-- Per-market live chat. Messages are never deleted; an admin removal hides the text but keeps the record.
create table market_messages (
  id uuid primary key default gen_random_uuid(),
  -- Monotonic cursor for clients polling for new messages.
  sequence_id bigint generated always as identity unique,
  market_id uuid not null references markets(id),
  user_id uuid not null references users(id),
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references users(id),
  check ((removed_at is null) = (removed_by is null))
);

create index market_messages_market_sequence_idx on market_messages(market_id, sequence_id);
create index market_messages_user_time_idx on market_messages(user_id, created_at);

alter table market_messages enable row level security;

commit;
