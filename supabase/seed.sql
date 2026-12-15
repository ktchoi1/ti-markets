-- Local demonstration accounts.
insert into allowlist_entries (email, expected_display_name, is_admin) values
  ('admin@example.test', 'admin', true),
  ('alex@example.test', 'alex', false),
  ('jordan@example.test', 'jordan', false),
  ('morgan@example.test', 'morgan', false),
  ('casey@example.test', 'casey', false),
  ('riley@example.test', 'riley', false),
  ('quinn@example.test', 'quinn', false),
  ('skyler@example.test', 'skyler', false),
  ('jamie@example.test', 'jamie', false),
  ('drew@example.test', 'drew', false),
  ('avery@example.test', 'avery', false)
on conflict (email) do update
  set expected_display_name = excluded.expected_display_name,
      is_admin = excluded.is_admin,
      enabled = true;
