-- Grant lifecycle, admin RPC validation, RLS isolation and append-only audit
-- log tests (A01, A02, A03, A24).
begin;

create extension if not exists pgtap with schema extensions;
set local search_path to extensions, public;

select plan(29);

-- Seed two made-up auth users inside the transaction.
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  (
    '11111111-1111-4111-8111-111111111111',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'admin-fixture@example.test',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb,
    now(),
    now()
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'member-fixture@example.test',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb,
    now(),
    now()
  );

-- 1-2. grant_admin rejects unknown auth user and short reason.
select throws_ok(
  $$select tfh_admin.grant_admin('99999999-9999-4999-8999-999999999999', 'valid reason')$$,
  '22023',
  'unknown auth user',
  'grant_admin refuses unknown auth user id'
);

select throws_ok(
  $$select tfh_admin.grant_admin('11111111-1111-4111-8111-111111111111', 'no')$$,
  '22023',
  'grant reason must be 3 to 500 characters',
  'grant_admin refuses reason shorter than 3 chars'
);

-- 3-4. grant_admin succeeds and logs an audit event with actor_role = session_user.
select lives_ok(
  $$select tfh_admin.grant_admin('11111111-1111-4111-8111-111111111111', 'initial test grant')$$,
  'grant_admin grants an existing auth user'
);

select is(
  (
    select count(*)::integer
    from tfh_admin.audit_events
    where event_type = 'admin_granted'
      and entity_id = '11111111-1111-4111-8111-111111111111'
      and reason = 'initial test grant'
      and actor_role = session_user
  ),
  1,
  'grant_admin records an audit_events entry'
);

-- 5. Default settings row is seeded with expected defaults.
select is(
  (select row(default_fee_cents, monday_capacity, friday_capacity, friday_capacity_provisional, timezone, payment_url)::text from tfh_admin.settings where id = true),
  '(300,18,30,t,Europe/Amsterdam,)',
  'settings singleton starts with 300 cents, Mon 18, Fri 30 provisional, Europe/Amsterdam'
);

-- Switch to granted admin context.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- 6-7. is_admin() and my_access() for active admin.
select is(tfh_admin.is_admin(), true, 'A01: is_admin() is true for active admin');
select is(tfh_admin.my_access() ->> 'status', 'active', 'A01: my_access() reports active');

-- 8-9. A03: active admin cannot execute grant_admin or revoke_admin.
select throws_ok(
  $$select tfh_admin.grant_admin('22222222-2222-4222-8222-222222222222', 'unauthorized attempt')$$,
  '42501',
  null,
  'A03: active admin cannot run grant_admin'
);

select throws_ok(
  $$select tfh_admin.revoke_admin('11111111-1111-4111-8111-111111111111', 'unauthorized attempt')$$,
  '42501',
  null,
  'A03: active admin cannot run revoke_admin'
);

-- 10-13. create_session snapshots Monday (18, not provisional) and Friday (30, provisional), rejects duplicate date.
select is(
  (select (fee_cents, capacity, capacity_provisional, day_type, status)::text from tfh_admin.create_session(date '2026-12-07')),
  '(300,18,f,monday,draft)',
  'A01: Monday session snapshots 300 cents and capacity 18 non-provisional'
);

select is(
  (select (fee_cents, capacity, capacity_provisional, day_type, status)::text from tfh_admin.create_session(date '2026-12-11')),
  '(300,30,t,friday,draft)',
  'A01: Friday session snapshots 300 cents and capacity 30 provisional'
);

select is(
  (select (fee_cents, capacity, capacity_provisional)::text from tfh_admin.create_session(date '2026-12-18', 350, 24)),
  '(350,24,f)',
  'A01: explicit session overrides clear provisional flag'
);

select throws_ok(
  $$select tfh_admin.create_session(date '2026-12-07')$$,
  '23505',
  null,
  'create_session rejects duplicate session date'
);

-- 14-18. Players & aliases RPCs: create, normalize, rename, add/remove alias, reject duplicates.
select is(
  (select display_name from tfh_admin.create_player('  Mila   Vermeer  ')),
  'Mila Vermeer',
  'A01: create_player collapses whitespace cleanly'
);

select throws_ok(
  $$select tfh_admin.create_player('mila vermeer')$$,
  '23505',
  null,
  'create_player enforces case-insensitive uniqueness'
);

select is(
  (
    select display_name
    from tfh_admin.rename_player(
      (select id from tfh_admin.players where normalized_name = 'mila vermeer'),
      'Mila de Vries'
    )
  ),
  'Mila de Vries',
  'A01: rename_player updates display_name and normalized_name'
);

select is(
  (
    select normalized_alias
    from tfh_admin.add_player_alias(
      (select id from tfh_admin.players where normalized_name = 'mila de vries'),
      '  Mila  V  '
    )
  ),
  'mila v',
  'A01: add_player_alias stores normalized unique alias'
);

select throws_ok(
  $$select tfh_admin.add_player_alias((select id from tfh_admin.players where normalized_name = 'mila de vries'), 'MILA V')$$,
  '23505',
  null,
  'add_player_alias enforces unique normalized_alias'
);

-- 19. remove_player_alias deletes the alias cleanly.
select lives_ok(
  $$select tfh_admin.remove_player_alias((select id from tfh_admin.player_aliases where normalized_alias = 'mila v'))$$,
  'A01: remove_player_alias removes an alias'
);

-- 20-21. update_settings validates timezone & payment URL and saves valid updates.
select throws_ok(
  $$select tfh_admin.update_settings(300, 18, 30, true, 'Not/A_Timezone', null)$$,
  '22023',
  'invalid timezone',
  'update_settings rejects invalid timezone'
);

select is(
  (select (default_fee_cents, payment_url)::text from tfh_admin.update_settings(350, 20, 32, false, 'Europe/Amsterdam', 'https://tikkie.example/pay/tfh')),
  '(350,https://tikkie.example/pay/tfh)',
  'A01: update_settings updates defaults and https payment URL'
);

-- Switch to non-admin authenticated user.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

-- 22-24. A02/A24: non-admin sees 0 rows in seeded tables and gets 42501 on operational RPCs.
select is(tfh_admin.is_admin(), false, 'A02: is_admin() is false for non-admin');
select is(
  (
    (select count(*) from tfh_admin.settings) +
    (select count(*) from tfh_admin.sessions) +
    (select count(*) from tfh_admin.players) +
    (select count(*) from tfh_admin.player_aliases) +
    (select count(*) from tfh_admin.audit_events)
  )::integer,
  0,
  'A02: non-admin reads zero rows across all seeded operational tables'
);
select throws_ok(
  $$select tfh_admin.create_player('Unauthorized Player')$$,
  '42501',
  'admin access required',
  'A24: non-admin cannot execute operational RPC'
);

-- Back to postgres to test revoke_admin, finality, and append-only audit_events.
reset role;
select set_config('request.jwt.claims', '', true);

-- 25-26. revoke_admin succeeds and prevents re-granting the same user ID.
select lives_ok(
  $$select tfh_admin.revoke_admin('11111111-1111-4111-8111-111111111111', 'end of test role')$$,
  'revoke_admin revokes active admin'
);

select throws_ok(
  $$select tfh_admin.grant_admin('11111111-1111-4111-8111-111111111111', 'regrant attempt')$$,
  '23505',
  'admin grant already exists or was revoked',
  'revoked user id can never be granted again'
);

-- 27. Revoked admin immediately fails is_admin() and sees revoked in my_access().
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select ok(
  not tfh_admin.is_admin() and (tfh_admin.my_access() ->> 'status') = 'revoked',
  'A02: revoked admin is immediately denied on next call'
);

-- 28-29. audit_events is append-only even as postgres.
reset role;
select throws_ok(
  $$update tfh_admin.audit_events set reason = 'tampered'$$,
  '42501',
  'audit_events is append-only',
  'audit_events refuses UPDATE'
);

select throws_ok(
  $$delete from tfh_admin.audit_events$$,
  '42501',
  'audit_events is append-only',
  'audit_events refuses DELETE'
);

select * from finish();
rollback;
