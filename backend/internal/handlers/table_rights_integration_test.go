package handlers

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/mandalika/pos-backend/internal/db"
)

const tableRightsMigration = "0132_table_rights.sql"

// openRights lists every right on a table, view, counter or function of the app in schema public that everybody
// ("public") or a web role has, also through another role. What belongs to an extension or to "wr_provider" is not the app's.
const openRights = `
WITH who AS (SELECT 'public' AS name UNION ALL SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated'))
SELECT who.name || ' ' || c.relname FROM who, pg_class c
 WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
   AND c.relowner IS DISTINCT FROM to_regrole('wr_provider')
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
   AND (has_table_privilege(who.name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
     OR has_any_column_privilege(who.name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
UNION ALL
SELECT who.name || ' ' || c.relname FROM who, pg_class c
 WHERE c.relnamespace='public'::regnamespace AND c.relkind='S' AND has_sequence_privilege(who.name,c.oid,'USAGE,SELECT,UPDATE')
UNION ALL
SELECT who.name || ' ' || p.oid::regprocedure::text FROM who, pg_proc p
 WHERE p.pronamespace='public'::regnamespace AND has_function_privilege(who.name,p.oid,'EXECUTE')
   AND p.proowner IS DISTINCT FROM to_regrole('wr_provider')
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
ORDER BY 1`

func TestTableRightsPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "WR", 26517)
	run := func(t *testing.T, p *pgxpool.Pool, sql string) {
		t.Helper()
		if _, err := p.Exec(ctx, sql); err != nil {
			t.Fatalf("%v: %s", err, sql)
		}
	}
	list := func(t *testing.T, p *pgxpool.Pool, sql string) (out []string) {
		t.Helper()
		rows, err := p.Query(ctx, sql)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				t.Fatal(err)
			}
			out = append(out, s)
		}
		if rows.Err() != nil {
			t.Fatal(rows.Err())
		}
		return out
	}
	connect := func(t *testing.T, database, user string) *pgxpool.Pool {
		t.Helper()
		cfg := pool.Config().Copy()
		cfg.ConnConfig.Database = database
		if user != "" {
			cfg.ConnConfig.User = user
		}
		cfg.MaxConns = 4
		p, err := pgxpool.NewWithConfig(ctx, cfg)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(p.Close)
		return p
	}
	none := func(t *testing.T, p *pgxpool.Pool, when string) {
		t.Helper()
		if got := list(t, p, openRights); len(got) != 0 {
			t.Errorf("%s: %d open rights: %v", when, len(got), got)
		}
	}
	file, err := os.ReadFile("../db/migrations/" + tableRightsMigration)
	if err != nil {
		t.Fatal(err)
	}
	const later = `CREATE TABLE later_t (id serial PRIMARY KEY); CREATE VIEW later_v AS SELECT id FROM later_t;
		CREATE MATERIALIZED VIEW later_m AS SELECT id FROM later_t;
		CREATE FUNCTION later_f() RETURNS int LANGUAGE sql AS 'SELECT 1'`

	t.Run("plain_postgres_without_web_roles", func(t *testing.T) {
		none(t, pool, "after the migrations")
		if len(list(t, pool, `SELECT 'x' WHERE has_function_privilege('public','similarity(text,text)','EXECUTE')`)) != 1 {
			t.Error("a function of an extension was changed")
		}
		run(t, pool, later)
		none(t, pool, "new objects")
	})

	t.Run("hosted_database_with_web_roles", func(t *testing.T) {
		pw := pool.Config().ConnConfig.Password
		for _, q := range []string{`CREATE ROLE anon`, `CREATE ROLE authenticated`, `CREATE ROLE service_role`, `CREATE ROLE wr_provider`,
			`CREATE ROLE wr_app LOGIN PASSWORD '` + pw + `'`, `GRANT anon, authenticated, service_role TO wr_app`,
			`CREATE DATABASE mandalika_wr_hosted OWNER wr_app`} {
			run(t, pool, q)
		}
		owner, app := connect(t, "mandalika_wr_hosted", ""), connect(t, "mandalika_wr_hosted", "wr_app")
		run(t, owner, `CREATE SCHEMA extensions; GRANT USAGE ON SCHEMA extensions TO PUBLIC; CREATE EXTENSION pgcrypto SCHEMA extensions;
			CREATE EXTENSION pg_trgm SCHEMA public;
			CREATE TABLE provider_t (id int); ALTER TABLE provider_t OWNER TO wr_provider;
			CREATE FUNCTION provider_f() RETURNS int LANGUAGE sql AS 'SELECT 1'; ALTER FUNCTION provider_f() OWNER TO wr_provider;
			REVOKE ALL ON FUNCTION provider_f() FROM PUBLIC;
			ALTER DEFAULT PRIVILEGES FOR ROLE wr_app IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
			ALTER DEFAULT PRIVILEGES FOR ROLE wr_app IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
			ALTER DEFAULT PRIVILEGES FOR ROLE wr_app IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
			ALTER DEFAULT PRIVILEGES FOR ROLE wr_app GRANT ALL ON TABLES TO anon, authenticated;
			ALTER DEFAULT PRIVILEGES FOR ROLE wr_app GRANT ALL ON SEQUENCES TO anon, authenticated;
			CREATE TABLE ext_t (id int); ALTER TABLE ext_t OWNER TO wr_app; ALTER EXTENSION pg_trgm ADD TABLE ext_t;
			GRANT SELECT ON ext_t TO anon;
			CREATE FOREIGN DATA WRAPPER wr_fdw; CREATE SERVER wr_srv FOREIGN DATA WRAPPER wr_fdw; GRANT USAGE ON FOREIGN SERVER wr_srv TO wr_app`)
		migrate := func() {
			t.Helper()
			if err := (&db.DB{Pool: app}).Migrate(context.Background()); err != nil {
				t.Fatal(err)
			}
		}
		// A database from before this migration: it and everything after it are held back, as on a server that is updated.
		run(t, app, `CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`)
		entries, err := os.ReadDir("../db/migrations")
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if e.Name() >= tableRightsMigration {
				run(t, app, `INSERT INTO schema_migrations (name) VALUES ('`+e.Name()+`')`)
			}
		}
		migrate()
		// Kinds of relation that no migration has made yet.
		run(t, app, `CREATE VIEW old_v AS SELECT id FROM customers; CREATE MATERIALIZED VIEW old_m AS SELECT id FROM customers;
			CREATE TABLE old_p (id int) PARTITION BY RANGE (id); CREATE FOREIGN TABLE old_f (id int) SERVER wr_srv`)
		before := strings.Join(list(t, app, openRights), "\n")
		for _, want := range []string{"anon customers", "authenticated orders", "anon order_no_seq", "anon normalize_phone(text)", "public normalize_phone(text)",
			"anon old_v", "anon old_m", "anon old_p", "anon old_f"} {
			if !strings.Contains(before, want) {
				t.Fatalf("the database is not open before the migration (%q missing), so the test proves nothing", want)
			}
		}
		run(t, app, `GRANT SELECT (name) ON customers TO anon; GRANT SELECT ON outlets TO PUBLIC; GRANT SELECT ON products TO anon WITH GRANT OPTION;
			SET ROLE anon; GRANT SELECT ON products TO authenticated; RESET ROLE`)
		run(t, app, `DELETE FROM schema_migrations WHERE name >= '`+tableRightsMigration+`'`)
		migrate()
		none(t, app, "after this migration and all later ones")
		if len(list(t, app, `SELECT 'x' WHERE has_table_privilege('anon','ext_t','SELECT')`)) != 1 {
			t.Error("a table of an extension was changed")
		}

		run(t, app, later)
		none(t, app, "objects of a later migration")

		const keeps = `SELECT 'x' WHERE has_table_privilege('service_role','customers','SELECT') AND has_table_privilege('service_role','later_t','SELECT')
			AND has_function_privilege('service_role','normalize_phone(text)','EXECUTE') AND has_function_privilege('service_role','later_f()','EXECUTE')`
		if len(list(t, app, keeps)) != 1 {
			t.Error("service_role lost a right")
		}
		// The server's own role still does what needs a function: generated column, triggers, search, default ids.
		run(t, app, `INSERT INTO customers (name, phone) VALUES ('Uji', '0812345')`)
		if got := list(t, app, `SELECT phone_norm FROM customers WHERE name ILIKE '%uj%' AND similarity(name,'Uji') > 0.5 AND nextval('order_no_seq') > 0`); len(got) != 1 {
			t.Errorf("the server's role cannot use its own tables: %v", got)
		}
		run(t, app, `DELETE FROM customers WHERE name='Uji'`)
		if got := list(t, app, `SELECT customer_id::text FROM customer_deletions`); len(got) != 1 {
			t.Errorf("trigger function did not run: %v", got)
		}

		const acl = `SELECT 'c '||oid||' '||relacl::text FROM pg_class WHERE relnamespace='public'::regnamespace AND relacl IS NOT NULL
			UNION ALL SELECT 'f '||oid||' '||proacl::text FROM pg_proc WHERE pronamespace='public'::regnamespace AND proacl IS NOT NULL
			UNION ALL SELECT 'd '||defaclnamespace||' '||defaclobjtype::text||' '||defaclacl::text FROM pg_default_acl ORDER BY 1`
		was := strings.Join(list(t, app, acl), "\n")
		run(t, app, string(file))
		if strings.Join(list(t, app, acl), "\n") != was {
			t.Error("a second run changed rights")
		}
		// A restored copy: the rows of schema_migrations say "done", the rights are the provider's again.
		run(t, app, `GRANT ALL ON customers, orders TO anon, authenticated; GRANT ALL ON FUNCTION normalize_phone(text) TO PUBLIC, anon`)
		run(t, app, string(file))
		none(t, app, "after running the file again on an open copy")

		// Another open transaction changes the rights of a table: the migration gives up and the next start tries again.
		busy, err := app.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = busy.Rollback(ctx) }()
		if _, err := busy.Exec(ctx, `GRANT SELECT ON customers TO wr_provider`); err != nil {
			t.Fatal(err)
		}
		run(t, app, `DELETE FROM schema_migrations WHERE name='`+tableRightsMigration+`'`)
		waiting, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		var pgErr *pgconn.PgError
		if err := (&db.DB{Pool: app}).Migrate(waiting); !errors.As(err, &pgErr) || pgErr.Code != "55P03" {
			t.Errorf("behind another change of the same table: %v, want lock timeout (55P03)", err)
		}
	})
}
