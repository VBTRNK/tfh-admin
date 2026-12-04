-- Effective-rights sweep over every object in schema `tfh_admin` (ADR-003,
-- S2 step 6, FLUT condition FC2).
-- Fails if any table, column, sequence, function, view or default ACL in
-- `tfh_admin` drifts outside the checked-in allow list.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path to extensions, public;

-- Stand-in role with no grants, modelling FLUT's `kut_backup` role (FC2).
-- Rolled back at the end of the transaction.
create role tfh_audit_standin nologin noinherit;

select plan(17);

-- 1. Schema exists.
select has_schema('tfh_admin', 'A02: schema tfh_admin exists');

-- 2. Exact allow list of tables in tfh_admin (relkind r/p).
select is(
  (
    select coalesce(array_agg(c.relname::text order by c.relname), '{}'::text[])
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'tfh_admin'
      and c.relkind in ('r', 'p')
  ),
  array['admins', 'audit_events', 'ledger_entries', 'player_aliases', 'players', 'registrations', 'sessions', 'settings'],
  'A02: tfh_admin table inventory matches the checked-in allow list'
);

-- 3. RLS enabled on EVERY table in tfh_admin.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'tfh_admin'
      and c.relkind in ('r', 'p')
      and not c.relrowsecurity
  ),
  0,
  'A02: row-level security is enabled on every table in tfh_admin'
);

-- 4. No views in tfh_admin (any future view must be audited with security_invoker = true).
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'tfh_admin'
      and c.relkind in ('v', 'm')
  ),
  0,
  'A02: no unaudited views exist in tfh_admin'
);

-- 5. Schema privileges for denied roles (public, anon, service_role, ungranted stand-in).
select is(
  (
    select count(*)::integer
    from (values ('public'), ('anon'), ('service_role'), ('tfh_audit_standin')) as r(role_name)
    cross join (values ('USAGE'), ('CREATE')) as p(priv)
    where pg_catalog.has_schema_privilege(r.role_name, 'tfh_admin', p.priv)
  ),
  0,
  'A02/FC2: public, anon, service_role and an ungranted role have zero rights on schema tfh_admin'
);

-- 6. Schema privileges for authenticated: USAGE only, never CREATE.
select ok(
  pg_catalog.has_schema_privilege('authenticated', 'tfh_admin', 'USAGE')
  and not pg_catalog.has_schema_privilege('authenticated', 'tfh_admin', 'CREATE'),
  'A02: authenticated has USAGE only (no CREATE) on schema tfh_admin'
);

-- 7. Table privileges for public, anon, service_role and ungranted stand-in: zero on every table.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    cross join (values ('public'), ('anon'), ('service_role'), ('tfh_audit_standin')) as r(role_name)
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as p(priv)
    where n.nspname = 'tfh_admin'
      and c.relkind in ('r', 'p')
      and pg_catalog.has_table_privilege(r.role_name, c.oid, p.priv)
  ),
  0,
  'A02/FC2: public, anon, service_role and ungranted role have zero table privileges in tfh_admin'
);

-- 8. Column privileges for public, anon, service_role and ungranted stand-in: zero on every column.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute as a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('public'), ('anon'), ('service_role'), ('tfh_audit_standin')) as r(role_name)
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) as p(priv)
    where n.nspname = 'tfh_admin'
      and c.relkind in ('r', 'p')
      and pg_catalog.has_column_privilege(r.role_name, c.oid, a.attnum, p.priv)
  ),
  0,
  'A02/FC2: public, anon, service_role and ungranted role have zero column privileges in tfh_admin'
);

-- 9. authenticated table privileges: SELECT only on the exact allow-listed tables; zero on admins; zero DML anywhere.
select is(
  (
    select coalesce(array_agg(c.relname || ':' || p.priv order by c.relname, p.priv), '{}'::text[])
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as p(priv)
    where n.nspname = 'tfh_admin'
      and c.relkind in ('r', 'p')
      and pg_catalog.has_table_privilege('authenticated', c.oid, p.priv)
  ),
  array[
    'audit_events:SELECT',
    'ledger_entries:SELECT',
    'player_aliases:SELECT',
    'players:SELECT',
    'registrations:SELECT',
    'sessions:SELECT',
    'settings:SELECT'
  ],
  'A02: authenticated has SELECT only on operational tables and zero privileges on admins'
);

-- 10. authenticated column privileges: no INSERT/UPDATE/REFERENCES on any column, and no SELECT on admins columns.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute as a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) as p(priv)
    where n.nspname = 'tfh_admin'
      and c.relkind in ('r', 'p')
      and pg_catalog.has_column_privilege('authenticated', c.oid, a.attnum, p.priv)
      and not (
        p.priv = 'SELECT'
        and c.relname in ('audit_events', 'ledger_entries', 'player_aliases', 'players', 'registrations', 'sessions', 'settings')
      )
  ),
  0,
  'A02: authenticated has no unexpected column privileges in tfh_admin'
);

-- 11. Sequences in tfh_admin: zero privileges for any API or ungranted role.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    cross join (values ('public'), ('anon'), ('authenticated'), ('service_role'), ('tfh_audit_standin')) as r(role_name)
    cross join (values ('USAGE'), ('SELECT'), ('UPDATE')) as p(priv)
    where n.nspname = 'tfh_admin'
      and c.relkind = 'S'
      and pg_catalog.has_sequence_privilege(r.role_name, c.oid, p.priv)
  ),
  0,
  'A02: no API or ungranted role has privileges on sequences in tfh_admin'
);

-- 12. Exact inventory of every function in tfh_admin (with full argument signature).
select is(
  (
    select coalesce(
      array_agg(p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' order by p.proname, p.oid),
      '{}'::text[]
    )
    from pg_catalog.pg_proc as p
    join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where n.nspname = 'tfh_admin'
  ),
  array[
    'add_player_alias(p_player_id uuid, p_alias text)',
    'confirm_roster(p_session_id uuid, p_operation_id uuid, p_entries jsonb, p_expected_roster_version integer, p_reason text)',
    'correct_registration(p_session_id uuid, p_player_id uuid, p_status text, p_reason text, p_operation_id uuid, p_waitlist_position integer)',
    'create_player(p_display_name text)',
    'create_session(p_session_date date, p_fee_cents integer, p_capacity integer)',
    'grant_admin(p_user_id uuid, p_reason text)',
    'is_admin()',
    'list_sessions_summary(p_limit integer)',
    'my_access()',
    'normalize_label(p_value text)',
    'prevent_audit_mutation()',
    'prevent_ledger_mutation()',
    'remove_player_alias(p_alias_id uuid)',
    'rename_player(p_player_id uuid, p_display_name text)',
    'require_admin()',
    'revoke_admin(p_user_id uuid, p_reason text)',
    'update_settings(p_default_fee_cents integer, p_monday_capacity integer, p_friday_capacity integer, p_friday_capacity_provisional boolean, p_timezone text, p_payment_url text)',
    'validate_ledger_entry_insert()'
  ],
  'A02: tfh_admin function inventory matches the checked-in allow list'
);

-- 13. public, anon, service_role and ungranted stand-in have ZERO EXECUTE on any function in tfh_admin.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_proc as p
    join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    cross join (values ('public'), ('anon'), ('service_role'), ('tfh_audit_standin')) as r(role_name)
    where n.nspname = 'tfh_admin'
      and pg_catalog.has_function_privilege(r.role_name, p.oid, 'EXECUTE')
  ),
  0,
  'A02/FC2: public, anon, service_role and ungranted role cannot execute any tfh_admin function'
);

-- 14. authenticated EXECUTE matches the exact 11-function allow list (never grant_admin/revoke_admin/internals).
select is(
  (
    select coalesce(
      array_agg(p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' order by p.proname, p.oid),
      '{}'::text[]
    )
    from pg_catalog.pg_proc as p
    join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where n.nspname = 'tfh_admin'
      and pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ),
  array[
    'add_player_alias(p_player_id uuid, p_alias text)',
    'confirm_roster(p_session_id uuid, p_operation_id uuid, p_entries jsonb, p_expected_roster_version integer, p_reason text)',
    'correct_registration(p_session_id uuid, p_player_id uuid, p_status text, p_reason text, p_operation_id uuid, p_waitlist_position integer)',
    'create_player(p_display_name text)',
    'create_session(p_session_date date, p_fee_cents integer, p_capacity integer)',
    'is_admin()',
    'list_sessions_summary(p_limit integer)',
    'my_access()',
    'remove_player_alias(p_alias_id uuid)',
    'rename_player(p_player_id uuid, p_display_name text)',
    'update_settings(p_default_fee_cents integer, p_monday_capacity integer, p_friday_capacity integer, p_friday_capacity_provisional boolean, p_timezone text, p_payment_url text)'
  ],
  'A02/A03: authenticated EXECUTE allow list covers only operational RPCs, is_admin and my_access'
);

-- 15. Every security definer function in tfh_admin pins an empty search_path.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_proc as p
    join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where n.nspname = 'tfh_admin'
      and p.prosecdef
      and not (coalesce(p.proconfig, '{}'::text[]) && array['search_path=', 'search_path=""'])
  ),
  0,
  'A02: every security definer function in tfh_admin pins an empty search_path'
);

-- 16. grant_admin and revoke_admin are security invoker (never definer) and pin an empty search_path.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_proc as p
    join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where n.nspname = 'tfh_admin'
      and p.proname in ('grant_admin', 'revoke_admin')
      and (p.prosecdef or not (coalesce(p.proconfig, '{}'::text[]) && array['search_path=', 'search_path=""']))
  ),
  0,
  'A03: grant_admin and revoke_admin are security invoker with empty search_path'
);

-- 17. No permissive default ACL entries scoped to schema tfh_admin.
select is(
  (
    select count(*)::integer
    from pg_catalog.pg_default_acl as d
    join pg_catalog.pg_namespace as n on n.oid = d.defaclnamespace
    where n.nspname = 'tfh_admin'
  ),
  0,
  'A02: no schema-scoped default ACL grants exist on tfh_admin'
);

select * from finish();
rollback;
