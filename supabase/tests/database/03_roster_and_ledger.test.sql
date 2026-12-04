-- Roster confirmation, transactional charges, reversals, reconfirmation,
-- optimistic concurrency, gapped waitlist ordering, Amsterdam session-date
-- guard, summary aggregation, append-only ledger guards and RLS tests
-- (A02, A04, A06, A07, A08, A10, A11, A18, A24).
begin;

create extension if not exists pgtap with schema extensions;
set local search_path to extensions, public;

select plan(37);

-- Seed two auth users (admin + non-admin).
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  (
    '33333333-3333-4333-8333-333333333333',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    's3-admin@example.test',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb,
    now(),
    now()
  ),
  (
    '44444444-4444-4444-8444-444444444444',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    's3-member@example.test',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb,
    now(),
    now()
  );

select tfh_admin.grant_admin('33333333-3333-4333-8333-333333333333', 'S3 pgTAP fixture admin');

-- Act as granted admin.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}', true);

-- Create 32 fictional players and past/today/future sessions.
do $$
declare
  v_i integer;
begin
  for v_i in 1..32 loop
    perform tfh_admin.create_player('Roster Fixture Player ' || lpad(v_i::text, 2, '0'));
  end loop;
end;
$$;

-- Past Friday (2024-02-02), past Monday (2024-02-05), past Friday for mixed waitlist (2024-02-09), today (Europe/Amsterdam), and future (+7 days).
select tfh_admin.create_session(date '2024-02-02');
select tfh_admin.create_session(date '2024-02-05');
select tfh_admin.create_session(date '2024-02-09');
do $$
declare
  v_today date := (now() at time zone 'Europe/Amsterdam')::date;
begin
  if not exists (select 1 from tfh_admin.sessions where session_date = v_today) then
    perform tfh_admin.create_session(v_today);
  end if;
  if not exists (select 1 from tfh_admin.sessions where session_date = v_today + 7) then
    perform tfh_admin.create_session(v_today + 7);
  end if;
end;
$$;

-- 1. A04: Friday session with 20 confirmed players at €3 => €60 (6000 cents) net charges, status confirmed, version 1.
select is(
  (
    with p20 as (
      select id
      from tfh_admin.players
      where display_name like 'Roster Fixture Player %'
      order by display_name
      limit 20
    )
    select (res ->> 'session_status') || ':' || (res ->> 'confirmed_count') || ':' || (res ->> 'charges_created') || ':' || (res ->> 'net_charges_cents') || ':' || (res ->> 'roster_version')
    from tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-02'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'::uuid,
      (select jsonb_agg(jsonb_build_object('player_id', id, 'status', 'confirmed')) from p20),
      0
    ) as res
  ),
  'confirmed:20:20:6000:1',
  'A04: Friday session with 20 confirmed at €3 creates 20 charges totalling 6000 cents'
);

-- 2. A04: Unconfirmed Friday cap (30) is never a hard block: adding 12 more (total 32 > 30) succeeds with reason.
select is(
  (
    with p12 as (
      select id
      from tfh_admin.players
      where display_name like 'Roster Fixture Player %'
      order by display_name
      offset 20 limit 12
    )
    select (res ->> 'confirmed_count') || ':' || (res ->> 'net_charges_cents') || ':' || (res ->> 'roster_version')
    from tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-02'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'::uuid,
      (select jsonb_agg(jsonb_build_object('player_id', id, 'status', 'confirmed')) from p12),
      1,
      'Extra Friday players joined'
    ) as res
  ),
  '32:9600:2',
  'A04: Friday session allows confirming above provisional 30 cap (32 players = 9600 cents)'
);

-- 3. A07 + gapped reserves (R2, R5): Monday session with 2 confirmed + 2 waitlisted at R2 & R5.
select is(
  (
    with p4 as (
      select id, row_number() over (order by display_name) as rn
      from tfh_admin.players
      where display_name like 'Roster Fixture Player %'
      limit 4
    )
    select (res ->> 'confirmed_count') || ':' || (res ->> 'waitlisted_count') || ':' || (res ->> 'charges_created') || ':' || (res ->> 'net_charges_cents')
    from tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'::uuid,
      (
        select jsonb_agg(
          case
            when rn <= 2 then jsonb_build_object('player_id', id, 'status', 'confirmed')
            when rn = 3 then jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', 2)
            else jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', 5)
          end
        )
        from p4
      ),
      0
    ) as res
  ),
  '2:2:2:600',
  'A07: confirmed and waitlisted pasted together charges only confirmed players (0 charge for waitlisted)'
);

-- 4. A07 check in ledger_entries: zero rows exist for waitlisted players on Monday.
select is(
  (
    select count(*)::integer
    from tfh_admin.ledger_entries as l
    join tfh_admin.registrations as r on r.id = l.registration_id
    where r.session_id = (select id from tfh_admin.sessions where session_date = date '2024-02-05')
      and r.status = 'waitlisted'
  ),
  0,
  'A07: waitlisted registrations have zero ledger_entries'
);

-- 5. Blocker 3: appending a late waitlisted player with null position after gapped R2, R5 assigns R6 (not R3).
select is(
  (
    select (res ->> 'status') || ':' || (res ->> 'waitlist_position')
    from tfh_admin.correct_registration(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      (select id from tfh_admin.players where display_name = 'Roster Fixture Player 06'),
      'waitlisted',
      'Late reserve joined after R5',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000020'::uuid,
      null
    ) as res
  ),
  'waitlisted:6',
  'gapped waitlist (R2, R5) appends late waitlisted player at R6'
);

-- 5b-5c. Blocker 3 (round 2): single confirm_roster reimport that adds explicit R2 and R5 while moving an omitted confirmed player (smallest UUID) to waitlist produces R2, R5, R6 + 1 reversal.
select is(
  (
    with ordered as (
      select id, row_number() over (order by id) as rn
      from tfh_admin.players
      where display_name like 'Roster Fixture Player %'
      limit 4
    ),
    init_confirm as (
      select tfh_admin.confirm_roster(
        (select id from tfh_admin.sessions where session_date = date '2024-02-09'),
        'aaaaaaaa-aaaa-4aaa-8aaa-000000000030'::uuid,
        (
          select jsonb_agg(jsonb_build_object('player_id', id, 'status', 'confirmed'))
          from ordered
          where rn in (1, 2)
        ),
        0
      ) as res
    )
    select (reimp ->> 'charges_reversed') || ':' || (reimp ->> 'waitlisted_count') || ':' || (reimp ->> 'net_charges_cents')
    from init_confirm,
    lateral tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-09'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000031'::uuid,
      (
        select jsonb_agg(
          case rn
            when 1 then jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', null)
            when 2 then jsonb_build_object('player_id', id, 'status', 'confirmed')
            when 3 then jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', 2)
            when 4 then jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', 5)
          end
        )
        from ordered
      ),
      1,
      'Moved omitted player to waitlist during reimport'
    ) as reimp
  ),
  '1:3:300',
  'mixed reimport with explicit R2/R5 and omitted confirmed player moved to waitlist reverses 1 charge'
);

select is(
  (
    with ordered as (
      select id, row_number() over (order by id) as rn
      from tfh_admin.players
      where display_name like 'Roster Fixture Player %'
      limit 4
    )
    select string_agg(o.rn::text || '@' || r.waitlist_position::text, ',' order by r.waitlist_position)
    from tfh_admin.registrations as r
    join ordered as o on o.id = r.player_id
    where r.session_id = (select id from tfh_admin.sessions where session_date = date '2024-02-09')
      and r.status = 'waitlisted'
  ),
  '3@2,4@5,1@6',
  'mixed reimport places smallest-UUID omitted player at R6 after explicit R2 and R5'
);

-- 6. A06: Repeating confirm_roster with the SAME operation_id is an idempotent no-op even after roster_version moved.
select is(
  (
    with p4 as (
      select id, row_number() over (order by display_name) as rn
      from tfh_admin.players
      where display_name like 'Roster Fixture Player %'
      limit 4
    )
    select (res ->> 'already_applied') || ':' || (res ->> 'charges_created') || ':' || (res ->> 'net_charges_cents')
    from tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'::uuid,
      (
        select jsonb_agg(
          case
            when rn <= 2 then jsonb_build_object('player_id', id, 'status', 'confirmed')
            when rn = 3 then jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', 2)
            else jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', 5)
          end
        )
        from p4
      ),
      0
    ) as res
  ),
  'true:0:600',
  'A06: retrying confirm_roster with same operation_id returns already_applied=true even when roster_version advanced'
);

-- 7. A06: Re-confirming the exact same roster with current roster_version (2) and a NEW operation_id creates 0 charges.
select is(
  (
    with p4 as (
      select id, row_number() over (order by display_name) as rn
      from tfh_admin.players
      where display_name like 'Roster Fixture Player %'
      limit 4
    )
    select (res ->> 'already_applied') || ':' || (res ->> 'registrations_changed') || ':' || (res ->> 'charges_created') || ':' || (res ->> 'net_charges_cents')
    from tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000004'::uuid,
      (
        select jsonb_agg(
          case
            when rn <= 2 then jsonb_build_object('player_id', id, 'status', 'confirmed')
            when rn = 3 then jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', 2)
            else jsonb_build_object('player_id', id, 'status', 'waitlisted', 'waitlist_position', 5)
          end
        )
        from p4
      ),
      2
    ) as res
  ),
  'false:0:0:600',
  'A06: pasting the same list again with current roster_version has zero financial effect'
);

-- 8. Omitting existing confirmed players from confirm_roster never silently removes them.
select is(
  (
    select (res ->> 'confirmed_count') || ':' || (res ->> 'charges_reversed') || ':' || (res ->> 'net_charges_cents')
    from tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000005'::uuid,
      '[]'::jsonb,
      2
    ) as res
  ),
  '2:0:600',
  'confirm_roster never removes registrations omitted from payload'
);

-- 9. A08: Explicit promotion of waitlisted player 03 creates exactly one charge (-300) and bumps roster_version to 3.
select is(
  (
    select (res ->> 'status') || ':' || (res ->> 'charge_effect_cents') || ':' || (res ->> 'roster_version')
    from tfh_admin.correct_registration(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      (select id from tfh_admin.players where display_name = 'Roster Fixture Player 03'),
      'confirmed',
      'Player confirmed promotion after dropout',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000006'::uuid
    ) as res
  ),
  'confirmed:300:3',
  'A08: promoting waitlisted player creates one charge (300 cents) and bumps roster_version'
);

-- 10. A08/A06: Retrying the same promotion operation_id is idempotent.
select is(
  (
    select (res ->> 'already_applied') || ':' || (res ->> 'charge_effect_cents')
    from tfh_admin.correct_registration(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      (select id from tfh_admin.players where display_name = 'Roster Fixture Player 03'),
      'confirmed',
      'Player confirmed promotion after dropout',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000006'::uuid
    ) as res
  ),
  'true:0',
  'A08: retrying correct_registration with same operation_id has no duplicate effect'
);

-- 11. A10: Removing a confirmed player without a valid reason fails.
select throws_ok(
  $$
    select tfh_admin.correct_registration(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'),
      'withdrawn',
      'no',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000007'::uuid
    )
  $$,
  '22023',
  'reason must be 3 to 500 characters',
  'A10: removing a confirmed player requires a reason of at least 3 chars'
);

-- 12. A10: Approved removal reverses the charge with actor and reason (roster_version -> 4).
select is(
  (
    select (res ->> 'status') || ':' || (res ->> 'charge_effect_cents') || ':' || (res ->> 'roster_version')
    from tfh_admin.correct_registration(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'),
      'withdrawn',
      'Did not play due to injury',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000008'::uuid
    ) as res
  ),
  'withdrawn:-300:4',
  'A10: withdrawing confirmed player reverses their charge (-300 effect on session total)'
);

-- 13. Blocker 1: applying a stale preview (expected roster_version=3 after withdrawal bumped to 4) is rejected with 40001.
select throws_ok(
  $$
    select tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000021'::uuid,
      jsonb_build_array(
        jsonb_build_object(
          'player_id',
          (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'),
          'status',
          'confirmed'
        ),
        jsonb_build_object(
          'player_id',
          (select id from tfh_admin.players where display_name = 'Roster Fixture Player 02'),
          'status',
          'withdrawn'
        )
      ),
      3,
      'Withdrawing Player 02 from stale preview'
    )
  $$,
  '40001',
  'roster changed since preview; refresh and review again',
  'stale preview rejected atomically under session lock without recharging withdrawn player'
);

-- 14. A10: Verify reversal row has positive +300 cents, actor, reason, and links to original charge.
select is(
  (
    select count(*)::integer
    from tfh_admin.ledger_entries as rev
    join tfh_admin.ledger_entries as orig on orig.id = rev.reversal_of_id
    where rev.player_id = (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01')
      and rev.session_id = (select id from tfh_admin.sessions where session_date = date '2024-02-05')
      and rev.entry_type = 'charge_reversal'
      and rev.amount_cents = 300
      and orig.entry_type = 'charge'
      and orig.amount_cents = -300
      and rev.created_by = '33333333-3333-4333-8333-333333333333'::uuid
      and rev.note = 'Did not play due to injury'
  ),
  1,
  'A10: charge_reversal links to original charge with +300 cents, actor and reason'
);

-- 15. A06 stale retry check: replaying initial op-0003 AFTER player 01 was withdrawn does NOT re-confirm them!
select is(
  (
    select (
      (
        select (res ->> 'already_applied')
        from tfh_admin.confirm_roster(
          (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
          'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'::uuid,
          jsonb_build_array(
            jsonb_build_object(
              'player_id',
              (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'),
              'status',
              'confirmed'
            )
          ),
          0
        ) as res
      )
      || ':' ||
      (
        select status
        from tfh_admin.registrations
        where session_id = (select id from tfh_admin.sessions where session_date = date '2024-02-05')
          and player_id = (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01')
      )
    )
  ),
  'true:withdrawn',
  'A06: stale retry of an earlier confirm_roster operation_id never undoes a later withdrawal'
);

-- 16. A11: Reconfirming previously withdrawn player creates a new charge while keeping prior charge and reversal visible.
select is(
  (
    select (res ->> 'status') || ':' || (res ->> 'charge_effect_cents')
    from tfh_admin.correct_registration(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'),
      'confirmed',
      'Player returned and played second half',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000009'::uuid
    ) as res
  ),
  'confirmed:300',
  'A11: reconfirming withdrawn player creates a fresh charge'
);

-- 17. A11: Player 01 has 3 ledger rows (charge -300, reversal +300, new charge -300) summing to -300.
select is(
  (
    select count(*)::text || ':' || sum(amount_cents)::text
    from tfh_admin.ledger_entries
    where player_id = (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01')
      and session_id = (select id from tfh_admin.sessions where session_date = date '2024-02-05')
  ),
  '3:-300',
  'A11: reconfirmed player has 3 visible ledger rows (charge, reversal, new charge) netting -300 cents'
);

-- 18. Blocker 4: Future draft session (+7 days in Europe/Amsterdam) cannot be confirmed or charged.
select throws_ok(
  $$
    select tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = ((now() at time zone 'Europe/Amsterdam')::date + 7)),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000022'::uuid,
      jsonb_build_array(
        jsonb_build_object(
          'player_id',
          (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'),
          'status',
          'confirmed'
        )
      ),
      0
    )
  $$,
  '22023',
  'cannot confirm or charge a session before its session date',
  'ADR-006: future draft session cannot be confirmed or charged before its session date'
);

-- 19. Blocker 4: Session dated today (Europe/Amsterdam) CAN be confirmed once play ends.
select is(
  (
    select (res ->> 'session_status') || ':' || (res ->> 'charges_created')
    from tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = (now() at time zone 'Europe/Amsterdam')::date),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000023'::uuid,
      jsonb_build_array(
        jsonb_build_object(
          'player_id',
          (select id from tfh_admin.players where display_name = 'Roster Fixture Player 32'),
          'status',
          'confirmed'
        )
      ),
      (select roster_version from tfh_admin.sessions where session_date = (now() at time zone 'Europe/Amsterdam')::date),
      'Same-day confirmation check'
    ) as res
  ),
  'confirmed:1',
  'ADR-006: session dated today in Europe/Amsterdam can be confirmed and charged'
);

-- 20. Blocker 2: list_sessions_summary aggregates counts and net charges accurately on the server.
select is(
  (
    select confirmed_count::text || ':' || waitlisted_count::text || ':' || net_charges_cents::text
    from tfh_admin.list_sessions_summary(100)
    where session_date = date '2024-02-05'
  ),
  '3:2:900',
  'list_sessions_summary reports exact confirmed, waitlisted and net_charges_cents'
);

-- 21. A18: Changing default fee to €4.50 leaves historical session fee and charges untouched.
select lives_ok(
  $$select tfh_admin.update_settings(450, 18, 30, true, 'Europe/Amsterdam', null)$$,
  'A18: update_settings changes default fee to 450 cents'
);

-- 22. A18: Historical Monday session fee and net charges stay unchanged.
select is(
  (
    select (
      (select fee_cents from tfh_admin.sessions where session_date = date '2024-02-05')::text
      || ':' ||
      (
        select (-sum(amount_cents))::text
        from tfh_admin.ledger_entries
        where session_id = (select id from tfh_admin.sessions where session_date = date '2024-02-05')
      )
    )
  ),
  '300:900',
  'A18: historical Monday session fee (300) and net charges (900) stay unchanged after default fee change'
);

-- 23. A18: Adding a late player to that historical Monday session still uses the session's snapshotted €3 fee, not €4.50.
select is(
  (
    select (res ->> 'charge_effect_cents')
    from tfh_admin.correct_registration(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      (select id from tfh_admin.players where display_name = 'Roster Fixture Player 05'),
      'confirmed',
      'Late joiner played on Monday',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000010'::uuid
    ) as res
  ),
  '300',
  'A18: late player added to historical session is charged the session snapshot fee (300), not new default (450)'
);

-- 24. Validation: duplicate player_id in confirm_roster payload is rejected.
select throws_ok(
  $$
    select tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000011'::uuid,
      jsonb_build_array(
        jsonb_build_object('player_id', (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'), 'status', 'confirmed'),
        jsonb_build_object('player_id', (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'), 'status', 'waitlisted', 'waitlist_position', 1)
      ),
      (select roster_version from tfh_admin.sessions where session_date = date '2024-02-05'),
      'Duplicate attempt'
    )
  $$,
  '22023',
  'duplicate player_id in roster entries',
  'confirm_roster rejects duplicate player_id in payload'
);

-- 25-28. A02/A24: non-admin sees 0 rows in registrations & ledger_entries and cannot run confirm_roster, correct_registration, or list_sessions_summary.
select set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}', true);

select is(
  (
    (select count(*) from tfh_admin.registrations) +
    (select count(*) from tfh_admin.ledger_entries)
  )::integer,
  0,
  'A02: non-admin reads zero rows from registrations and ledger_entries'
);

select throws_ok(
  $$
    select tfh_admin.confirm_roster(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000012'::uuid,
      '[]'::jsonb,
      0
    )
  $$,
  '42501',
  'admin access required',
  'A24: non-admin cannot run confirm_roster'
);

select throws_ok(
  $$
    select tfh_admin.correct_registration(
      (select id from tfh_admin.sessions where session_date = date '2024-02-05'),
      (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01'),
      'withdrawn',
      'Unauthorized removal attempt',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000013'::uuid
    )
  $$,
  '42501',
  'admin access required',
  'A24: non-admin cannot run correct_registration'
);

select throws_ok(
  $$select * from tfh_admin.list_sessions_summary(100)$$,
  '42501',
  'admin access required',
  'A24: non-admin cannot run list_sessions_summary'
);

-- 29-35. Switch back to postgres to prove append-only and trigger-level financial invariants.
reset role;
select set_config('request.jwt.claims', '', true);

select throws_ok(
  $$update tfh_admin.ledger_entries set amount_cents = -100$$,
  '42501',
  'ledger_entries is append-only',
  'ledger_entries refuses UPDATE even as postgres'
);

select throws_ok(
  $$delete from tfh_admin.ledger_entries$$,
  '42501',
  'ledger_entries is append-only',
  'ledger_entries refuses DELETE even as postgres'
);

select throws_ok(
  $$truncate table tfh_admin.ledger_entries$$,
  '42501',
  'ledger_entries is append-only',
  'ledger_entries refuses TRUNCATE even as postgres'
);

-- 32. Trigger refuses inserting a second active charge on a registration that already has an unreversed charge.
select throws_ok(
  $$
    insert into tfh_admin.ledger_entries (
      player_id, session_id, registration_id, entry_type, amount_cents, source, operation_id, created_by
    )
    select
      r.player_id,
      r.session_id,
      r.id,
      'charge',
      -300,
      'roster',
      'direct-duplicate-charge-test',
      '33333333-3333-4333-8333-333333333333'::uuid
    from tfh_admin.registrations as r
    where r.session_id = (select id from tfh_admin.sessions where session_date = date '2024-02-05')
      and r.player_id = (select id from tfh_admin.players where display_name = 'Roster Fixture Player 01')
  $$,
  '23505',
  'registration already has an active charge',
  'ledger_entries trigger enforces at most one active charge per registration'
);

-- 33. UNIQUE(reversal_of_id) refuses reversing the same charge a second time.
select throws_ok(
  $$
    insert into tfh_admin.ledger_entries (
      player_id, session_id, registration_id, entry_type, amount_cents, source, reversal_of_id, operation_id, note, created_by
    )
    select
      orig.player_id,
      orig.session_id,
      orig.registration_id,
      'charge_reversal',
      -orig.amount_cents,
      'roster',
      orig.id,
      'direct-duplicate-reversal-test',
      'Second reversal attempt',
      '33333333-3333-4333-8333-333333333333'::uuid
    from tfh_admin.ledger_entries as orig
    where orig.id = (
      select reversal_of_id
      from tfh_admin.ledger_entries
      where reversal_of_id is not null
      limit 1
    )
  $$,
  '23505',
  null,
  'ledger_entries unique(reversal_of_id) prevents duplicate reversal of the same charge'
);

-- 34. Trigger refuses a reversal whose amount does not negate the original charge.
select throws_ok(
  $$
    insert into tfh_admin.ledger_entries (
      player_id, session_id, registration_id, entry_type, amount_cents, source, reversal_of_id, operation_id, note, created_by
    )
    select
      c.player_id,
      c.session_id,
      c.registration_id,
      'charge_reversal',
      250,
      'roster',
      c.id,
      'wrong-reversal-amount-test',
      'Wrong amount reversal attempt',
      '33333333-3333-4333-8333-333333333333'::uuid
    from tfh_admin.ledger_entries as c
    where c.entry_type = 'charge'
      and not exists (select 1 from tfh_admin.ledger_entries as rev where rev.reversal_of_id = c.id)
    limit 1
  $$,
  '22023',
  'charge_reversal amount must negate original charge',
  'ledger_entries trigger enforces exact negated reversal amount'
);

-- 35. Verify future draft session stayed draft with zero registrations and zero ledger rows.
select is(
  (
    select s.status || ':' ||
      (select count(*) from tfh_admin.registrations r where r.session_id = s.id)::text || ':' ||
      (select count(*) from tfh_admin.ledger_entries l where l.session_id = s.id)::text
    from tfh_admin.sessions as s
    where s.session_date = ((now() at time zone 'Europe/Amsterdam')::date + 7)
  ),
  'draft:0:0',
  'ADR-006: future draft remains draft with zero registrations and zero ledger entries after rejected confirm'
);

select * from finish();
rollback;
