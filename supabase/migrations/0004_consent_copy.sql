begin;

update consent_documents
set body_markdown = 'Your trades, market activity, and resolution activity are recorded for a Tokenized Finance class research project. Authorized project administrators can access identifiable records. Research exports use a pseudonymous identifier.'
where version = '2026-10-draft'
  and retired_at is null;

commit;
