-- 0132: only the server's own role uses the app's tables, counters and functions. Hosted PostgreSQL such as Supabase
-- gives its web roles (anon, authenticated) rights on everything new in schema public; the app never uses them, so
-- they are taken away here, for what exists and for what later migrations create. PUBLIC loses the same rights
-- (PostgreSQL itself lets everybody run a new function). Plain PostgreSQL and Cloud SQL have no web roles: then only
-- the part for PUBLIC runs. Rights that were given to any other role by name (service_role has its own) stay.
-- Left alone: what belongs to an extension, and what another role owns; the server may not change those.
-- No data and no structure changes, and the previous server keeps working: it owns these objects. Safe to run again:
-- scripts/db-restore.sh does so, because a backup carries no rights.
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  grantees text := concat_ws(', ', 'PUBLIC', (SELECT string_agg(quote_ident(rolname), ', ' ORDER BY rolname)
                                                FROM pg_roles WHERE rolname IN ('anon', 'authenticated')));
  item text;
BEGIN
  FOR item IN
    SELECT format('%s %I.%I', CASE c.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, 'public', c.relname)
      FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND pg_has_role(current_user, c.relowner, 'USAGE')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    UNION ALL
    SELECT format('ROUTINE %s', p.oid::regprocedure)
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND pg_has_role(current_user, p.proowner, 'USAGE')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('REVOKE ALL ON %s FROM %s CASCADE', item, grantees);
  END LOOP;

  -- What this role creates from now on. The rights of the web roles are set for schema public; the right of everybody
  -- to run a function is set for the whole database and can only be taken away there.
  FOREACH item IN ARRAY ARRAY['TABLES', 'SEQUENCES', 'FUNCTIONS'] LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON %s FROM %s', item, grantees);
    EXECUTE format('ALTER DEFAULT PRIVILEGES REVOKE ALL ON %s FROM %s', item, grantees);
  END LOOP;
END $$;
