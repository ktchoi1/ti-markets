begin;

create extension if not exists pgcrypto;
create extension if not exists citext;

create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function prevent_immutable_mutation()
returns trigger language plpgsql as $$
begin
  raise exception 'records in % are append-only', tg_table_name;
end;
$$;

create table users (
  id uuid primary key default gen_random_uuid(),
  pseudonym_id uuid not null unique default gen_random_uuid(),
  display_name text not null check (char_length(display_name) between 1 and 80),
  status text not null default 'active' check (status in ('active', 'suspended', 'withdrawn')),
  is_admin boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table user_identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id),
  email citext not null unique,
  supabase_auth_user_id uuid unique,
  email_verified_at timestamptz,
  created_at timestamptz not null default now()
);

create table allowlist_entries (
  email citext primary key,
  expected_display_name text,
  enabled boolean not null default true,
  is_admin boolean not null default false,
  added_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table wallets (
  user_id uuid primary key references users(id),
  available_balance numeric(20, 6) not null default 1000 check (available_balance >= 0),
  updated_at timestamptz not null default now()
);

create table consent_documents (
  version text primary key,
  title text not null,
  body_markdown text not null,
  active_from timestamptz not null default now(),
  retired_at timestamptz
);

create table consent_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  document_version text not null references consent_documents(version),
  action text not null check (action in ('accepted', 'declined', 'withdrawal_requested')),
  policy_snapshot jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

create table markets (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references users(id),
  question text not null check (char_length(question) between 5 and 280),
  description text,
  resolution_criteria text not null check (char_length(resolution_criteria) >= 5),
  status text not null default 'draft' check (status in ('draft', 'open', 'closed', 'pending_resolution', 'disputed', 'resolved', 'voided')),
  liquidity_parameter numeric(20, 6) not null check (liquidity_parameter > 0),
  trading_closes_at timestamptz not null,
  event_starts_at timestamptz,
  event_ends_at timestamptz,
  current_condition_version integer,
  first_traded_at timestamptz,
  resolved_outcome_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  check (event_starts_at is null or event_ends_at is null or event_starts_at <= event_ends_at)
);

create table market_outcomes (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 80),
  display_order smallint not null check (display_order >= 0),
  semantic_tag text,
  quantity numeric(30, 10) not null default 0,
  created_at timestamptz not null default now(),
  unique (market_id, display_order),
  unique (market_id, label),
  unique (id, market_id)
);

alter table markets
  add constraint markets_resolved_outcome_fk
  foreign key (resolved_outcome_id) references market_outcomes(id);

alter table markets
  add constraint markets_resolved_outcome_market_fk
  foreign key (resolved_outcome_id, id) references market_outcomes(id, market_id);

create table market_condition_versions (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id),
  version integer not null check (version > 0),
  market_category text not null check (market_category in ('public', 'outcome_controlled', 'information_insider')),
  experiment_condition text not null default 'baseline',
  experiment_version text not null default 'v1',
  trading_rule text not null check (trading_rule in ('unrestricted', 'subject_allowed_outcomes', 'position_cap')),
  disclosure_policy text not null check (disclosure_policy in ('named', 'anonymous', 'hidden')),
  experiment_week text,
  cohort text,
  assignment_method text not null check (assignment_method in ('manual', 'randomized')),
  restriction_config jsonb not null default '{}'::jsonb,
  effective_at timestamptz not null default now(),
  created_by uuid not null references users(id),
  change_reason text,
  emergency_change boolean not null default false,
  created_at timestamptz not null default now(),
  unique (market_id, version),
  unique (id, market_id)
);

alter table markets
  add constraint markets_current_condition_fk
  foreign key (id, current_condition_version)
  references market_condition_versions(market_id, version)
  deferrable initially deferred;

create table market_role_assignments (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id),
  condition_version integer not null,
  user_id uuid not null references users(id),
  role text not null check (role in ('outcome_controller', 'information_insider')),
  source_group text,
  effective_from timestamptz not null default now(),
  effective_until timestamptz,
  assigned_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  foreign key (market_id, condition_version) references market_condition_versions(market_id, version),
  unique (market_id, condition_version, user_id, role)
);

create table experiment_definitions (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  version text not null,
  weighted_conditions jsonb not null,
  active boolean not null default true,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  unique (name, version)
);

create table assignment_batches (
  id uuid primary key default gen_random_uuid(),
  experiment_definition_id uuid not null references experiment_definitions(id),
  seed text not null,
  algorithm_version text not null default 'sha256-counter-v1',
  created_by uuid not null references users(id),
  created_at timestamptz not null default now()
);

create table experimental_assignments (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id),
  condition_version integer not null,
  batch_id uuid not null references assignment_batches(id),
  draw_index integer not null check (draw_index >= 0),
  input_hash text not null,
  selected_condition text not null,
  assigned_by uuid not null references users(id),
  assigned_at timestamptz not null default now(),
  foreign key (market_id, condition_version) references market_condition_versions(market_id, version),
  unique (batch_id, draw_index),
  unique (market_id, condition_version)
);

create table market_maker_accounts (
  market_id uuid primary key references markets(id),
  cash_collected numeric(20, 6) not null default 0,
  maximum_payout_liability numeric(20, 6) not null default 0 check (maximum_payout_liability >= 0),
  subsidy_used numeric(20, 6) not null default 0 check (subsidy_used >= 0),
  subsidy_limit numeric(20, 6) not null check (subsidy_limit >= 0),
  updated_at timestamptz not null default now()
);

create table positions (
  user_id uuid not null references users(id),
  market_id uuid not null references markets(id),
  outcome_id uuid not null references market_outcomes(id),
  share_quantity numeric(30, 10) not null default 0 check (share_quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, outcome_id)
);

alter table positions
  add constraint positions_outcome_market_fk
  foreign key (outcome_id, market_id) references market_outcomes(id, market_id);

create table trades (
  id uuid primary key default gen_random_uuid(),
  idempotency_key uuid not null,
  user_id uuid not null references users(id),
  market_id uuid not null references markets(id),
  outcome_id uuid not null references market_outcomes(id),
  signed_shares numeric(30, 10) not null check (signed_shares <> 0),
  wallet_cash_delta numeric(20, 6) not null,
  raw_lmsr_cost numeric(30, 12) not null,
  quantities_before jsonb not null,
  quantities_after jsonb not null,
  prices_before jsonb not null,
  prices_after jsonb not null,
  position_after numeric(30, 10) not null check (position_after >= 0),
  balance_after numeric(20, 6) not null check (balance_after >= 0),
  condition_version integer not null,
  trading_rule_at_execution text not null,
  disclosure_policy_at_execution text not null,
  market_category_at_execution text not null,
  experiment_condition_at_execution text not null,
  experiment_version_at_execution text not null,
  trader_was_outcome_controller boolean not null,
  trader_was_information_insider boolean not null,
  liquidity_parameter numeric(20, 6) not null,
  occurred_at timestamptz not null default now(),
  foreign key (market_id, condition_version) references market_condition_versions(market_id, version),
  unique (user_id, idempotency_key)
);

alter table trades
  add constraint trades_outcome_market_fk
  foreign key (outcome_id, market_id) references market_outcomes(id, market_id);

create table trade_attempts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null,
  idempotency_key uuid not null,
  user_id uuid not null references users(id),
  market_id uuid references markets(id),
  outcome_id uuid references market_outcomes(id),
  requested_action text not null check (requested_action in ('buy_shares', 'buy_budget', 'sell_shares')),
  requested_amount numeric(30, 10) not null,
  result text not null check (result in ('accepted', 'rejected')),
  rejection_code text,
  trade_id uuid references trades(id),
  condition_snapshot jsonb,
  occurred_at timestamptz not null default now(),
  check ((result = 'accepted' and rejection_code is null) or (result = 'rejected' and rejection_code is not null))
);

create table research_events (
  sequence_id bigint generated always as identity primary key,
  id uuid not null unique default gen_random_uuid(),
  event_type text not null,
  schema_version integer not null default 1,
  actor_user_id uuid references users(id),
  subject_user_id uuid references users(id),
  market_id uuid references markets(id),
  trade_id uuid references trades(id),
  condition_version integer,
  correlation_id uuid,
  payload jsonb not null default '{}'::jsonb,
  previous_hash text,
  event_hash text,
  occurred_at timestamptz not null default now()
);

create table market_price_snapshots (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id),
  snapshot_kind text not null check (snapshot_kind in ('creation', 'pre_close', 'close', 'resolution', 'ad_hoc')),
  intended_at timestamptz,
  captured_at timestamptz not null default now(),
  quantities jsonb not null,
  prices jsonb not null,
  condition_version integer not null,
  unique nulls not distinct (market_id, snapshot_kind, intended_at)
);

-- Phase 2 tables are present now so the Phase 1 event model and identifiers remain stable.
create table evidence_files (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id),
  submitted_by uuid not null references users(id),
  storage_path text not null unique,
  sha256 text not null,
  exif_metadata jsonb not null default '{}'::jsonb,
  capture_method text not null check (capture_method in ('camera', 'file_upload')),
  uploaded_at timestamptz not null default now()
);

create table resolution_proposals (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id),
  proposed_outcome_id uuid not null references market_outcomes(id),
  proposed_by uuid not null references users(id),
  evidence_file_id uuid references evidence_files(id),
  requires_admin_review boolean not null default false,
  dispute_closes_at timestamptz not null,
  proposed_at timestamptz not null default now()
);

create table evidence_flags (
  id uuid primary key default gen_random_uuid(),
  evidence_file_id uuid not null references evidence_files(id),
  flag_type text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table disputes (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references resolution_proposals(id),
  submitted_by uuid not null references users(id),
  reason text not null,
  submitted_at timestamptz not null default now()
);

create table resolution_decisions (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id),
  final_outcome_id uuid references market_outcomes(id),
  decision text not null check (decision in ('resolved', 'voided', 'corrected')),
  decided_by uuid not null references users(id),
  rationale text not null,
  created_at timestamptz not null default now()
);

create table settlement_runs (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets(id),
  decision_id uuid not null references resolution_decisions(id),
  run_kind text not null check (run_kind in ('payout', 'void_refund', 'correction')),
  created_at timestamptz not null default now(),
  unique (decision_id, run_kind)
);

create table settlement_entries (
  id uuid primary key default gen_random_uuid(),
  settlement_run_id uuid not null references settlement_runs(id),
  user_id uuid not null references users(id),
  wallet_delta numeric(20, 6) not null,
  position_delta jsonb not null,
  created_at timestamptz not null default now(),
  unique (settlement_run_id, user_id)
);

create or replace function reject_condition_change_after_trade()
returns trigger language plpgsql as $$
begin
  if exists (select 1 from markets where id = new.market_id and first_traded_at is not null)
     and not new.emergency_change then
    raise exception 'experimental conditions are frozen after the first trade';
  end if;
  if new.emergency_change and coalesce(trim(new.change_reason), '') = '' then
    raise exception 'an emergency condition change requires a reason';
  end if;
  return new;
end;
$$;

create or replace function enforce_current_condition_change()
returns trigger language plpgsql as $$
declare is_emergency boolean;
begin
  if old.first_traded_at is not null
     and new.current_condition_version is distinct from old.current_condition_version then
    select emergency_change into is_emergency
    from market_condition_versions
    where market_id = new.id and version = new.current_condition_version;
    if not coalesce(is_emergency, false) then
      raise exception 'only an audited emergency condition may become current after the first trade';
    end if;
  end if;
  return new;
end;
$$;

create trigger market_condition_freeze
before insert on market_condition_versions
for each row execute function reject_condition_change_after_trade();

create trigger current_market_condition_freeze
before update of current_condition_version on markets
for each row execute function enforce_current_condition_change();

create trigger users_updated_at before update on users for each row execute function set_updated_at();
create trigger wallets_updated_at before update on wallets for each row execute function set_updated_at();
create trigger markets_updated_at before update on markets for each row execute function set_updated_at();
create trigger market_maker_updated_at before update on market_maker_accounts for each row execute function set_updated_at();
create trigger positions_updated_at before update on positions for each row execute function set_updated_at();

create trigger immutable_consent before update or delete on consent_records for each row execute function prevent_immutable_mutation();
create trigger immutable_conditions before update or delete on market_condition_versions for each row execute function prevent_immutable_mutation();
create trigger immutable_roles before update or delete on market_role_assignments for each row execute function prevent_immutable_mutation();
create trigger immutable_assignments before update or delete on experimental_assignments for each row execute function prevent_immutable_mutation();
create trigger immutable_trades before update or delete on trades for each row execute function prevent_immutable_mutation();
create trigger immutable_attempts before update or delete on trade_attempts for each row execute function prevent_immutable_mutation();
create trigger immutable_events before update or delete on research_events for each row execute function prevent_immutable_mutation();

create index markets_status_close_idx on markets(status, trading_closes_at);
create index trades_market_time_idx on trades(market_id, occurred_at);
create index trades_user_time_idx on trades(user_id, occurred_at);
create index attempts_market_time_idx on trade_attempts(market_id, occurred_at);
create index events_market_sequence_idx on research_events(market_id, sequence_id);
create index roles_market_user_idx on market_role_assignments(market_id, user_id, condition_version);
create index evidence_sha_idx on evidence_files(sha256);

-- Browser roles have no table access unless a deliberately narrow RLS policy is added later.
do $$
declare table_name text;
begin
  foreach table_name in array array[
    'users', 'user_identities', 'allowlist_entries', 'wallets', 'consent_records',
    'markets', 'market_outcomes', 'market_condition_versions', 'market_role_assignments',
    'experiment_definitions', 'assignment_batches', 'experimental_assignments',
    'market_maker_accounts', 'positions', 'trades', 'trade_attempts', 'research_events',
    'market_price_snapshots', 'evidence_files', 'resolution_proposals', 'evidence_flags',
    'disputes', 'resolution_decisions', 'settlement_runs', 'settlement_entries'
  ] loop
    execute format('alter table %I enable row level security', table_name);
  end loop;
end;
$$;

insert into consent_documents (version, title, body_markdown)
values (
  '2026-10-draft',
  'Class research participation',
  'Your trades, market activity, and resolution activity are recorded for a Tokenized Finance class research project. Authorized project administrators can access identifiable records. Research exports use a pseudonymous identifier.'
);

commit;
