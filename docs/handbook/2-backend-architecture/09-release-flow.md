# 9. Release flow

In short: server, database and POS changes go to staging first, then to production, backend first. Releases are done
with scripts that refuse to run unless the commit is clean, pushed, on the right branch and green in all five CI
gates. A backend deploy creates a revision with 0 percent traffic; you smoke it, then promote it. Every push to
`main`, every deploy and every database write needs the System Analyst's go-ahead.

## 9.1 Release rules

| Change | Path |
|---|---|
| Server, database, POS web layer or native app | Feature PR into `staging`, test on staging, then production |
| Backoffice-only fix, docs | May go to `main` without the staging test, with the SA's OK: a pull request, or a gate branch and then a fast-forward; afterwards merge `main` back into `staging` |
| Migration | Always through staging (it runs at boot of the first revision that contains it) |
| Anything touching sync, stock, outbox, generated types, auth, payments or client-IP trust | Needs a careful second review before merge, even for a one-line diff (project rule) |

Order inside one release: **backend, then Backoffice, then POS web layer (OTA), then native app (APK)**. A client that
calls a new route must never reach a server that does not have it. For risky changes (a new refund or payment path,
a schema contract), soak the backend for 24 hours before the client that can use it ships, and check logs first.

```mermaid
flowchart TD
    A["Feature branch"] --> B["Pull request into staging"]
    B --> C["CI gates: quality, backend, postgres, browser, dependency-security"]
    C --> D["Merge into staging, the push CI run on the merge commit must be green"]
    D --> E["deploy-backend.sh stg-tag --target staging: revision at 0 percent"]
    E --> F["Smoke the tag URL: readyz, livez, 401 without token, CORS"]
    F --> G["promote-backend.sh stg-tag --target staging"]
    G --> H["Staging Backoffice via Cloudflare Pages, staging OTA via make ota-release VERSION=x.y.z TARGET=staging, staging APK if native"]
    H --> I["QA tests on staging"]
    I --> J["SA go-ahead: test marker M and publish commit P on gate branches, then fast-forward main to M"]
    J --> K["deploy-backend.sh tag from the tested commit: revision at 0 percent"]
    K --> L["Smoke the tag URL, then promote-backend.sh tag"]
    L --> M["Backoffice: fast-forward main to P, Cloudflare Pages builds"]
    M --> N["POS web layer: make ota-release VERSION=x.y.z"]
    N --> O["Native change only: android-release.yml builds the APK"]
```

Figure 1: the release path for a server, database or POS change. A Backoffice-only fix or docs may go to `main`
without the staging test, with the SA's OK, and `main` is then merged back into `staging`.

## 9.2 The scripts

| Script | Purpose |
|---|---|
| `scripts/deploy-backend.sh <tag> [--target <production or staging>] [--env KEY=VALUE]` | Builds from a clean export of the tested commit, deploys a **0 percent** revision with a traffic tag, prints the tag URL and the rollback revision |
| `scripts/promote-backend.sh <tag> [--target ...]` | Re-checks CI for the revision's commit and `/readyz`, then moves 100 percent traffic to the tag |
| `scripts/lib/require-green-ci.sh` | The release gate: clean tracked tree, commit on origin, push-event runs green for `quality.yml`, `backend.yml`, `postgres.yml`, `browser.yml`, `dependency-security.yml`. No bypass flag. |
| `scripts/lib/cloudrun.sh` | Target selection (`production` or `staging`), `stg-` tag rule, staging service assertions |
| `scripts/ota-release.sh` (`make ota-release`) | Builds, zips, uploads and registers a POS web-layer bundle |
| `scripts/lib/ota-journal-guard.sh` | Refuses journal-adjacent changes since the APK build unless acknowledged |
| `scripts/staging/copy-prod-to-staging.sh`, `guard.sh`, `mask.sql`, `neutralise.sql` | Staging data copy with invented customers (chapter 8.4) |
| `scripts/db-backup.sh`, `scripts/db-restore.sh` | Portable backup, and a restore that only fills a new, empty database (`RUNBOOK.md`, "Backups and restore") |
| `scripts/db-after-restore.sh` | Moves the counters of a restored database past the lost ones (`docs/runbooks/recovery.md`) |
| `ops/backup/setup.sh`, `ops/backup/check.py`, `ops/backup/restore.sh` | Set up the daily backup job, check the newest copy, open and restore a copy (`docs/runbooks/backup.md`). The job is deployed by `setup.sh`, not with the server |
| `scripts/check_runtime_account.py [--target staging]` | Reads whether a server's own Google account has exactly the rights it needs (`docs/runbooks/runtime-account.md`) |
| `scripts/gen-secrets.sh` | Strong JWT secrets and a seed password |
| `scripts/smoke/` | Node smoke scripts for a tag URL or the live URL |
| `.github/workflows/android-release.yml` | APK build and signing (manual dispatch only) |

### Tag rules

- A tag is 3 to 40 characters of `[a-z0-9-]`, starts with a letter, no trailing hyphen.
- Staging tags **must** start with `stg-`; production tags **must not**. Traffic tags are per service and never
  removed, so a forgotten `--target` could otherwise promote an old revision that carries the same tag name.
- `--env` passes plain values only (no secrets, no commas). Git Bash on Windows rewrites values that look like paths
  (`--env KEY=/path`); avoid them.
- `MAX_INSTANCES` (environment variable) overrides the instance cap. Raise it only together with a matching
  `--env DB_MAX_CONNS=n` so that instances times pool size still fits the database pooler.

## 9.3 Procedure: staging leg

1. Open the feature PR into `staging`. Wait for the PR checks, get the review, merge. Write no skip marker in the
   merge text (9.4): the release gate needs push-event runs on that exact commit.
2. In a clean checkout, put HEAD on the merge commit and wait for the five gates to finish green on that commit:

```bash
git fetch origin
git checkout --detach origin/staging
gh run list --commit "$(git rev-parse HEAD)" --event push
```

3. Deploy to 0 percent:

```bash
scripts/deploy-backend.sh stg-<tag> --target staging
```

   The script prints the tag URL and the previous 100 percent revision (your rollback target). If it applied a
   migration, the new revision log shows it.

4. Smoke the tag URL:

```bash
curl -s <tag-url>/readyz
curl -s <tag-url>/livez
```

   Expect 200 for both, a 401 from any authenticated route without a token, the staging Backoffice origin allowed by
   CORS, and the production Backoffice origin refused.

5. Promote, then smoke again:

```bash
scripts/promote-backend.sh stg-<tag> --target staging
```

6. If the POS web layer changed, publish a staging OTA:

```bash
make ota-release VERSION=<x.y.z> TARGET=staging
```

   It reaches the pilot outlet only. After the check, open it for everyone in the staging Backoffice and add the row to
   `docs/RELEASES.md`.

   If native code changed, push first, then build a staging APK:

```bash
git push origin staging
gh workflow run android-release.yml --ref staging -f app_env=staging -f api_url=<staging address> -f release_type=test
```

7. QA tests on staging. Fix forward through new PRs into `staging`.

## 9.4 Procedure: production leg

Needs the System Analyst's explicit go-ahead, once for the push and once per deploy. Every commit of a release is
tested on a gate branch before `main` moves to it. Three commits are involved: T, the tested tip of `staging`, which
contains `main`; M, a marker commit on T; and P, an empty publish commit on M.

1. On top of T make M, whose subject starts with `[CF-Pages-Skip] release <date>` (it carries the release note and the
   `HANDOFF.md` update), and push it to a gate branch:

```bash
git push origin HEAD:refs/heads/gate/release-<date>-server
```

2. On top of M make P and push it to a second gate branch:

```bash
git commit --allow-empty -m "release <date>: publish the Backoffice"
git push origin HEAD:refs/heads/gate/release-<date>-backoffice
```

3. Wait until all gates are green on M and on P (`gh run list --commit <sha> --event push`).
4. Fast-forward `main` to M: `git push origin <M>:refs/heads/main`. Cloudflare does not build.
5. Deploy from a detached checkout of **T**, which is an ancestor of `origin/main` and keeps its green runs. M gets new
   runs after the push to `main` and is not green until they finish.

```bash
git fetch origin
git checkout --detach <T>
scripts/deploy-backend.sh <tag>
```

   Production tags must not start with `stg-`. The script refuses unless HEAD is an ancestor of `origin/main` (origin's default branch).
6. Smoke the tag URL as in 9.3 (`/readyz`, `/livez`, an authenticated route returns 401, production Backoffice origin
   allowed, staging origin refused), plus the path you changed. Then promote and smoke again:

```bash
scripts/promote-backend.sh <tag>
```

7. Publish the Backoffice: `git push origin <P>:refs/heads/main` (Cloudflare builds on that push). Nothing else goes to
   `main` between M and P. Check the live page loads as production, with no STAGING label. The Cloudflare build result is
   seen in the dashboard; the repo does not report it.
8. Production OTA from T if the POS web layer changed:

```bash
NATIVE_VERSION_CODE=<build> APK_BUILD_SHA=<commit> make ota-release VERSION=<x.y.z>
```

   The two values name the app file the tablets run and stand in `docs/RELEASES.md`; the code can already carry a
   newer number (Part 3, 13.3). `OTA_RELEASE_TYPE=production` also runs the debug gate. The update reaches the pilot
   outlet first; open it after the check and add the row to `docs/RELEASES.md`. Release soak: see 9.1.
9. Production APK only for native changes (9.6).
10. When the new runs on the tip of `main` are green, bring `staging` up to it
    (`git push origin <tip>:refs/heads/staging`; if `staging` moved on, merge through a gate branch). Then delete the
    gate branches.
11. Record the new revision, tag, commit and migration number in `HANDOFF.md`.

Never write `[skip ci]`, `[ci skip]`, `[no ci]`, `[skip actions]`, `[actions skip]` or a `skip-checks` line in a
commit message, a merge text or a pull request title: the commit gets no
result, the release scripts refuse it, and it must not go to `main` or `staging`. Open no pull request from a `gate/`
branch.

### What the gate checks

`require_green_ci` refuses when tracked files are dirty, HEAD is not on any origin branch, `gh` is missing, or any of the
five workflows lacks a successful **push-event** run for the commit. Push runs exist only for commits pushed to `main`,
`staging` or a `gate/<name>` branch. `promote-backend.sh` repeats the CI check for the commit named in the revision's
`commit-sha` label, verifies the `deploy-tag` label matches, and for staging also checks the commit is on `origin/staging`.
For a staging target the deploy also asserts the service runs as the staging account, `APP_ENV=staging` and the
staging database secret.

## 9.5 Release types and what to run

| Release type | Steps |
|---|---|
| Backend only | 9.3, or 9.4 without steps 2, 7, 8 and 9 |
| Backend with a migration | Same; the migration runs when the 0 percent revision boots. Check logs before promote. Additive only (chapter 4.6) |
| Backoffice only | PR to `main` (SA OK), green checks, merge, Cloudflare builds on push, then merge `main` into `staging` |
| POS web layer | Backend first, soak if risky, then OTA to staging, test on the staging APK, then OTA to production |
| Native change | New APK with a higher `versionCode`; OTA cannot carry it |
| ERP change (flags, key, mapping) | Config-only revision or label refresh (chapter 7.5); check the outbox counts after |
| Docs | A pull request, or a gate branch and then a fast-forward; the subject of the merge starts with `[CF-Pages-Skip]` |

## 9.6 APK

1. Push the commit first. The workflow builds from **origin**, not the local tree.
2. Bump `versionCode` in `apps/pos/android/app/build.gradle` for every build. One OTA bundle targets one versionCode,
   so never reuse one.
3. Dispatch (manual only):

```bash
gh workflow run android-release.yml --ref main -f api_url=<production server address> -f app_env=production -f release_type=test
```

   Inputs: `api_url`, `app_env` (`production` or `staging`), `backoffice_url` (staging only), `release_type`
   (`test` keeps debug settings; `production` fails on any debug setting). The workflow checks that the app environment
   matches the server address, builds, decodes the signing keystore from the GitHub environment `android-signing`, verifies
   app id, label and signature, and writes `release-manifest.json` (commit, run id, release type, address, version, APK sha256).
4. Install over the existing app (`adb install -r <apk>`), never uninstall, and only with 0 pending sales on the
   tablet (RUNBOOK, "Tablet upgrade rules").
5. The signing keystore must never be regenerated. Losing or replacing it strands every installed tablet.
6. If Docker Hub rate-limits the build (`toomanyrequests`), rerun the failed jobs.

## 9.7 Common mistakes

- Deploying from the marker M right after it was pushed to `main` (new runs, not green yet): deploy from T.
- Using a production tag name for staging or the reverse: the script refuses; do not edit the script.
- Forgetting that a no-traffic revision already migrated the database.
- Changing a `package.json` without regenerating `pnpm-lock.yaml`: Cloudflare fails, the backend stays green.
- Releasing the client before the server it calls.
- Writing a skip marker in a commit message: that commit can never be released.
