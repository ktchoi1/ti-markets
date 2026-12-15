begin;

-- A proposer explains their call; the photo (if any) is in evidence_files.
alter table resolution_proposals
  add column statement text not null default '' check (char_length(statement) <= 2000);

-- One proposal per market: later disagreement goes through disputes, then an admin decision.
alter table resolution_proposals add constraint resolution_proposals_market_unique unique (market_id);

-- Each trader can dispute a proposal once.
alter table disputes add constraint disputes_one_per_user unique (proposal_id, submitted_by);

create index disputes_proposal_idx on disputes(proposal_id);

-- Resolution and settlement records are part of the audit trail, like trades.
create trigger immutable_evidence before update or delete on evidence_files for each row execute function prevent_immutable_mutation();
create trigger immutable_evidence_flags before update or delete on evidence_flags for each row execute function prevent_immutable_mutation();
create trigger immutable_proposals before update or delete on resolution_proposals for each row execute function prevent_immutable_mutation();
create trigger immutable_disputes before update or delete on disputes for each row execute function prevent_immutable_mutation();
create trigger immutable_decisions before update or delete on resolution_decisions for each row execute function prevent_immutable_mutation();
create trigger immutable_settlement_runs before update or delete on settlement_runs for each row execute function prevent_immutable_mutation();
create trigger immutable_settlement_entries before update or delete on settlement_entries for each row execute function prevent_immutable_mutation();

-- Private bucket for evidence photos. Skipped on plain PostgreSQL (local tests), which has no storage schema.
do $$
begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit)
    values ('evidence', 'evidence', false, 15728640)
    on conflict (id) do nothing;
  end if;
end;
$$;

commit;
