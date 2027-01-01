# Staging environment runbook

Operator guide for the staging environment. Production steps are in `RUNBOOK.md`.
Design history: `docs/plans/2026-12-20-staging-plan.md`.

## What staging is

| Piece | Staging |
|---|---|
| Git branch | `staging` |
| Server | Cloud Run service `mandalika-pos-staging`, project `mandalika-pos`, region `asia-southeast2`, min 0 / max 2 instances |
| Server address | https://mandalika-pos-staging-538849926142.asia-southeast2.run.app |
| Runtime account | `mandalika-pos-staging-run`, access only to the `*_STAGING` secrets plus `SENTRY_DSN`, `CLOUDINARY_API_SECRET`, `ERP_STAGING_API_KEY` |
| Database | own Supabase project, secret `DATABASE_URL_STAGING`; Data API off; default anon/authenticated access removed (migration 0132) |
| Redis | own instance, secret `REDIS_URL_STAGING` |
| OTA bucket | `gs://mandalika-pos-ota-staging` |
| Scheduler | `erp-catalog-pull-incremental-staging` (`7-59/15 * * * *`), `erp-relay-staging` (`1-59/2 * * * *`) |
| ERP | the same staging ERP and the same key as production; relay ON |
| Android app | `com.mandalika.pos.staging`, "Mandalika POS Staging" |
| Backoffice | preview at `staging.mandalika-pos.pages.dev` (branch `staging`) |
| Browser POS | Cloudflare Pages project `mandalika-kasir-staging` |

Service environment variables: `APP_ENV=staging`, `ENV=production` (the boot safety checks run only
when `ENV=production`), `SENTRY_ENVIRONMENT=staging`, `PUBLIC_LINK_BASE_URL` set to the staging
address above, `BROWSER_POS_ORIGINS=https://mandalika-kasir-staging.pages.dev` (the login history then names a sign-in
from the browser POS "POS"), `ERP_OUTLET_PUSH_ENABLED=false`, `OTA_BUCKET=mandalika-pos-ota-staging` (without it
the server refuses to publish a tablet update; a staging server refuses to start with production's
bucket).

## Cloudflare

- Backoffice: Pages project `mandalika-pos`. Preview builds are on for the `staging` branch only; the Preview
  variables are `VITE_API_URL` (staging server) and `VITE_APP_ENV=staging`. Preview variables apply to every
  preview branch, so keep the branch list to `staging`.
- Browser POS: Pages project `mandalika-kasir-staging`, production branch `staging`, preview builds off, with
  `VITE_API_URL`, `VITE_APP_ENV=staging` and `VITE_BACKOFFICE_URL=https://staging.mandalika-pos.pages.dev`.
- A staging build fails (by design) when `VITE_APP_ENV=staging` comes with production's server address, so a
  wrong variable shows up as a failed build, not as a staging screen talking to production.
- A merge into `staging` builds both sites unless the head commit carries `[CF-Pages-Skip]`.
- Check after a change: the page title starts with `STAGING · `, a STAGING label sits at the top, and a
  wrong sign-in from the page returns 401 from the staging server.

## Release flow

Staging first for server, database and POS changes. Backoffice-only fixes and docs may go to
`main` without the staging test (then merge `main` back into `staging`).

1. Open the feature PR into `staging` and merge it once CI is green.
2. Backend: `scripts/deploy-backend.sh stg-<tag> --target staging`, then smoke `/readyz`, then
   `scripts/promote-backend.sh stg-<tag> --target staging`.
3. POS web layer: `make ota-release VERSION=x.y.z TARGET=staging` (uses `SEED_ADMIN_PASSWORD_STAGING`).
   It reaches the pilot outlet only; after the check, open it in the staging Backoffice
   (Pengaturan > Tablet POS), then add the printed row to `docs/RELEASES.md`.
4. Staging APK: push first (the workflow builds from origin), then
   `gh workflow run android-release.yml --ref staging -f app_env=staging -f api_url=<staging address>`.

Production, backend first. Every commit of a release is tested before `main` moves to it.

1. T is the tested tip of `staging` and contains `main`. On top of T make M, subject `[CF-Pages-Skip] release <date>`
   (release note, `HANDOFF.md`), and push it: `git push origin HEAD:refs/heads/gate/release-<date>-server`.
2. On top of M make P: `git commit --allow-empty -m "release <date>: publish the Backoffice"`, and push it to
   `gate/release-<date>-backoffice`.
3. Wait until all gates are green on M and P: `gh run list --commit <sha> --event push`.
4. `git push origin <M>:refs/heads/main`. Cloudflare does not build.
5. `git checkout --detach <T>`, then `scripts/deploy-backend.sh <tag>` (production tags must not start with `stg-`),
   smoke `/readyz`, `scripts/promote-backend.sh <tag>`. Deploy from T: M gets new runs after the push and is not green
   until they finish.
6. `git push origin <P>:refs/heads/main`. Cloudflare publishes the Backoffice. Nothing else goes to `main` between M
   and P.
7. Production OTA from T, if the POS changed: `make ota-release` with `NATIVE_VERSION_CODE` and `APK_BUILD_SHA` of the
   app file the tablets run (RUNBOOK, "Web-layer OTA").
8. When the new runs on P are green: `git push origin <P>:refs/heads/staging`. If `staging` moved on, merge through a
   gate branch. Then delete the gate branches.

Documents and Backoffice-only changes: a pull request, or a gate branch and then a fast-forward. The subject of a
documents-only merge starts with `[CF-Pages-Skip]`.

Never write `[skip ci]`, `[ci skip]`, `[no ci]`, `[skip actions]`, `[actions skip]` or a `skip-checks` line in a
commit message, a merge text or a pull request title: the commit gets no
result, the release scripts refuse it, and it must not go to `main` or `staging`. Open no pull request from a `gate/`
branch.

Staging tags must start with `stg-`. A reused production tag could otherwise promote an old
production revision.

After a new ERP key version, create a no-change revision so running revisions pick up the new
value (running revisions keep the old one):
`gcloud run services update <service> --update-labels erp-key-refresh=<date>`.

## Refreshing staging data

Script: `scripts/staging/copy-prod-to-staging.sh`. Subcommands:

- `inspect`: read-only look at production.
- `dump <file>`: dump the `public` schema to a file. Refuses (and keeps no file) when production is older than
  migration 0121.
- `restore <file>`: needs `TRGM_SCHEMA=public CRYPTO_SCHEMA=extensions` and the typed project ref. Loads the copy with
  invented customers (below). Before the first write it refuses a schema `public` that holds tables, a dump from before
  migration 0121, and PostgreSQL programs older than 17.6.
- `neutralise`: runs the neutralising SQL (below).
- `reset-admin`: needs `SEED_ADMIN_EMAIL`.
- `counts <prod|staging>`: row counts for comparison.

What `restore` replaces (`scripts/staging/mask.sql`, in the same transaction as the data, so the copy can only be read
afterwards):

- Customers: names `Pelanggan Uji …`, phones `0840…` (one number per person), invented email, birthday and anniversary.
  Sales without a customer record get `Pembeli Uji …`.
- Discount codes of one customer, and code texts that are no longer a code for everybody: `PRIBADI-…`.
- Typed notes: `Catatan disamarkan`. Saved receipts, stored answers of repeated sends and fingerprints: emptied or
  replaced.
- Emptied: `change_log`, `cross_outlet_lookups`, `error_logs`, `login_events`, `receipt_links`, `sync_review_items`.

Names and email addresses of employees stay. Ids, amounts, dates, points and purchase history stay.
Never fill staging with `scripts/db-restore.sh` or `ops/backup/restore.sh`: they do not replace customers.

What `neutralise` changes:

- `ota_releases` emptied (production bundles must not reach staging apps).
- `refresh_tokens` emptied.
- Undelivered `erp_outbox` rows (pending, held, sending, dead) deleted. Delivered and replayed rows stay.
- Staging device code `STA` inserted, so staging receipt codes start at `STB`.
- `+90000` added to document and transfer sequences (SJ, TT, ADJ, PB, SMK, RT, ISJ, ITT, MND, TRF,
  ITRF), so document numbers stay apart. The sequences were moved for 2026 and 2027 only.
- `receipt_links` emptied (customer ratings stay, with `link_id` cleared).
- Test prints and error logs cleared.
- `change_log` (Riwayat Perubahan) emptied.
- Open documents closed.

Steps for a refresh:

1. Staging tablets and browsers at 0 pending, then cleared (their device codes go away with the refresh).
2. `dump`, from a checkout at least as new as production's code: `restore` stops at a table or column that its
   `mask.sql` does not know. `dump` says when production is too old to be copied; staging is still filled then.
3. Close every staging page and tablet and pause the `-staging` scheduler jobs, so that no server starts and fills the
   emptied database.
4. In the SQL editor of the **staging** Supabase project (check the project ref):
   `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`
5. At once: `restore`, then `neutralise`, `reset-admin`, `counts`.
6. Resume the jobs.

The dump holds customer data. Keep it outside the repo and delete it when done. If `restore` was cut off (power loss,
closed window), also delete its work folder, a `tmp.*` folder in the temporary folder (`$TMPDIR`, else `/tmp`): it
holds the copy as readable text.

Do a refresh after 2027. The document sequences were only moved for 2026 and 2027.

A fresh copy of live data also carries the shops' tablets and open shifts, so staging can mark them as tablets to look
at (Pengaturan > Tablet POS; they stay in the sidebar number up to 30 days after their last contact). Ignore the marks
on tablets that are not staging tablets.

## Rollback

| Change | Rollback |
|---|---|
| Code slice | revert the PR into `staging` |
| Database | drop `public` and restore again, or delete the Supabase project |
| Secrets | disable the secret version |
| Cloud Run | delete the service, or update traffic to the previous revision |
| Scheduler | pause or delete the `-staging` jobs |
| OTA bucket | delete the bucket |
| Cloudflare | turn preview builds off |
| Tablet | 0 pending, then uninstall the staging app |

## Known limits

- The browser POS skips the native journal and printing. Sync-sensitive changes need the staging APK.
- Staging sends real documents to the shared staging ERP, so ERP stock and reports mix production
  and staging test data. The owner accepted this.
