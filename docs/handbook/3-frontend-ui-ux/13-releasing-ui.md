# 13. Releasing UI changes

In short: a UI change reaches users by one of three routes. Backoffice changes go out when `main` is pushed (Cloudflare Pages builds it). POS web-layer changes go out as an OTA bundle. Native changes need a new APK. Server, database and POS changes go through staging first. Pushes to `main`, deploys, OTA publishes, APK builds and settings changes need the System Analyst's (SA's) go-ahead every time.

## 13.1 The rules

| Rule | Detail |
|---|---|
| Staging first | Server, database and POS changes are merged into `staging`, deployed to staging and checked there before production |
| Straight to `main` | Backoffice-only fixes and docs may go to `main` without the staging test, with the SA's OK. After that, merge `main` back into `staging` so the branches do not drift |
| Backend first | If a UI change needs a server change, release the server first, then the Backoffice or the app that uses it. The server must accept something before an app starts sending it |
| Go-ahead | Pushes to `main`, deploys, OTA publishes, APK builds, database writes and settings changes need the SA's go-ahead. A "yes" for one release is not a standing permission |
| Build from origin | The APK workflow and the OTA script build from what is on `origin`. Push first, or you ship stale code |
| Skip marker | A commit that must not deploy the Backoffice starts with `[CF-Pages-Skip]`. Use it for docs-only commits and release marker commits. Never write `[skip ci]` or another skip marker: the commit gets no CI result |
| Testing | Test on staging, never production. See [Part 1](../1-qa-security/README.md) |

The three routes at a glance:

| What changed | Route | Staging step | Production step |
|---|---|---|---|
| Backoffice screens and styles | Cloudflare Pages (the Backoffice project) | Merge into `staging`: the preview site builds | Push to `main`: the production site builds |
| POS web layer (TypeScript, CSS, assets in `apps/pos/src`, `packages/*` used by the POS) | OTA bundle | `make ota-release VERSION=x.y.z TARGET=staging` | `make ota-release VERSION=x.y.z`, naming the app file the tablets run (13.3) |
| Native layer (Java, manifest, Gradle, Capacitor plugins and config, journal format) | APK | `android-release.yml` with `app_env=staging` | `android-release.yml` with `app_env=production` |

## 13.2 Backoffice release

The Backoffice is a static site on Cloudflare Pages (project `mandalika-pos`). Its build settings are in the Cloudflare dashboard, not in the repository.

Staging:

1. Open the pull request into `staging`. Wait for CI to pass.
2. Merge it with the SA's OK. The preview site `staging.mandalika-pos.pages.dev` builds from the `staging` branch (preview builds are on for `staging` only). A staging build uses `VITE_APP_ENV=staging` and the staging server address, so the page title starts with `STAGING · ` and a red STAGING label shows.
3. Check the preview site as a staging user (chapter 12, section 12.5). If the build failed, read the build log in Cloudflare: a wrong variable fails the build by design, and a changed `package.json` without its lockfile fails with `ERR_PNPM_OUTDATED_LOCKFILE`.

The list "Kas masuk/keluar tanpa shift" ("Laporan" > "Shift") is such a change: with an older server it ignores the chosen period.

Production, for a Backoffice that depends on a server change: the server goes live before the Backoffice, but `deploy-backend.sh` deploys only a commit that is already on `origin/main`. So:

1. Make the marker commit (`[CF-Pages-Skip]`) and the publish commit on the tested `staging` commit, and test both on gate branches (Part 2, chapter 9.4). Then fast-forward `main` to the marker. The marker keeps Pages from building yet.
2. Deploy the server (Part 2) and run its smoke check. Then fast-forward `main` to the publish commit, which triggers the Cloudflare Pages build.
3. Watch the Pages build go green in the dashboard. Open the live Backoffice, sign in with an admin account and check the changed screens. After a dependency change this check is mandatory.

Production, Backoffice-only fix (with the SA's OK): wait for the pull request's checks, merge it into `main`, check the Pages build, then merge `main` back into `staging`.

Rollback: redeploy the Backoffice from the previous good commit (Cloudflare can redeploy an earlier build, or push a revert). The server can stay as it is if the change was compatible.

## 13.3 Procedure: ship a POS OTA to staging, then production

An OTA ships only the web layer. First decide it is OTA-safe (section 13.5). If not, it is an APK.

### Before you start

- The code is merged into `staging` and CI is green on that commit.
- The change is OTA-safe, and if the server must accept something new, the server is already deployed (staging first).
- You have the tools: Git, Node 22 and pnpm 9.15.0, Python, the Google Cloud CLI signed in to the right project, and access to the secret `SEED_ADMIN_PASSWORD_STAGING` (staging) or `SEED_ADMIN_PASSWORD` (production). Ask the SA for access. Never copy a secret value anywhere.
- You know which APK build the tablets run (Backoffice, Pengaturan, "Tablet POS"). An OTA bundle reaches only the build it was made for. Without a number the script takes the `versionCode` in `apps/pos/android/app/build.gradle`: the newest app file in the code, not always the one on the tablets. See "Tablets on an older app file" below.
- If journal-adjacent files changed since that APK was built, stop. The script refuses unless `OTA_JOURNAL_CHANGE_ACK=1`. This is the case chapter 3, section 3.8 describes. Prefer an APK and ask the SA.
- You have the SA's go-ahead.

### Tablets on an older app file

The code can already carry a newer `versionCode` than the tablets, for example while a new app file is only on staging. Then name the build and its commit. Both stand in the row of that app file in [docs/RELEASES.md](../../RELEASES.md). For the production app file of 2026-11-10 (version 2.3):

```bash
NATIVE_VERSION_CODE=14 APK_BUILD_SHA=cdcfa44e301e999afd1f0e6f6059cdadd07a2d2e make ota-release VERSION=<x.y.z>
```

Without the two values the release is made for a build that no shop tablet has. Nobody receives it, and the tablet list then shows the tablets on the older build as "Perlu APK baru". While tablets run two app files, publish the update once for each of them.

### Staging OTA

1. Pick a new version `x.y.z` higher than the current one (semantic version, three numbers). The script refuses a number that was released before for that APK build, or that is not higher than the releases still offered. A version that was rolled back on a tablet is not tried again there (from 2.38.0, see chapter 5, section 5.3), so never reuse a number.
2. Make sure your commit is pushed and is on `origin/staging`. The script requires a clean, pushed, CI-green commit on the target's branch.
3. Run:

   ```bash
   make ota-release VERSION=<x.y.z> TARGET=staging
   ```

   The script then:
   - checks the release gate (clean, pushed, five CI gates green, commit on `origin/staging`),
   - runs the journal rollback-compatibility guard,
   - builds from a clean checkout of exactly that commit with `VITE_APP_ENV=staging`, the staging server address and the staging Backoffice address,
   - zips the bundle with a pinned Capgo CLI,
   - uploads it to the staging bucket `mandalika-pos-ota-staging`,
   - signs in to the staging server with the admin secret (the password never appears on a command line) and registers the release for the target APK version code, for the pilot outlet only.
4. It ends with `OTA <version> published for the pilot outlet (id=..., size=...)` and a row for `docs/RELEASES.md`. If it prints anything else, read the message. Common refusals: not on the target branch, journal guard, a production address given for a staging target, a server without the release list, another bucket, or a version that was already released. After a lost connection, look into the release list before running it again.
5. On a staging test tablet of the pilot outlet (the app "Mandalika POS Staging"), open the app with the network on. After a short while the banner "Versi baru siap, mulai ulang saat kasir kosong" appears. Empty the cart, open the connection sheet and tap "Mulai ulang sekarang". Check the new behaviour, and check in the Backoffice (Pengaturan, "Tablet POS") that the tablet reports the new version.
6. Test the update with a cart open: the button must refuse with "Keranjang belum kosong." and the cart must survive.

### Production OTA

1. The same change has been through staging and the SA has said go. For a POS change, the server part is already live on production.
2. `main` contains the commit (the release push in section 13.2). The production script requires a commit on `origin/main`.
3. Confirm 0 pending sales on production tablets if the release is journal-adjacent or you are unsure (chapter 3).
4. Choose the release type with the SA. `OTA_RELEASE_TYPE=test` is the default (debug settings allowed). `OTA_RELEASE_TYPE=production` also runs the release debug gate and refuses a bundle that enables debug settings.

   ```bash
   NATIVE_VERSION_CODE=<build> APK_BUILD_SHA=<commit> make ota-release VERSION=<x.y.z>
   ```

   (The two values name the app file on the tablets, see above. `TARGET` defaults to production. The script refuses a production target whose server address looks like staging.)
5. Watch the pilot tablets. A tablet there may need two restarts when an older open release is downloading at the same time. When they run the version without trouble, open it in the Backoffice (Pengaturan, "Tablet POS", "Buka untuk semua"), or withdraw it ("Tarik"). The first update that carries the pilot stage has to be opened for everyone, because no tablet sends its outlet before it has it.
6. If a bundle fails to start on a tablet, the updater rolls it back after its first launch. The app does not try that version again when the bundle the tablet goes back to is 2.38.0 or later; an older one does, while the release is offered. Withdraw it, fix the code, publish a higher version (roll forward) and, after the pilot, open it. A bundle that has already confirmed is never rolled back automatically, so a later defect needs the same steps or an APK.

## 13.4 When an APK is needed instead

A new APK is required, an OTA is not enough, when the change touches the native layer or anything an older bundle cannot tolerate:

| Change | Why it cannot be OTA |
|---|---|
| Java code (`OutboxJournalPlugin`, `ClassicPrinterPlugin`, `MainActivity`) | Native code is compiled into the APK |
| `AndroidManifest.xml`, permissions (for example Bluetooth), icons, splash, `build.gradle`, Gradle or SDK versions | Part of the native build |
| A new or upgraded Capacitor plugin, or a Capacitor or Capgo version bump | The plugin code is native |
| `capacitor.config.ts` values that are baked in (app id, app name, plugin settings, the OTA address) | Read at `cap sync` into the APK |
| The `journalBoot.ts` migration states and keys, the sentinel, `OUTBOX_KEY`, the journal meta formats, removing or renaming an `OutboxItem` field, changing the meaning of a status | The rollback rule (chapter 3, section 3.8) |
| A new `OutboxType` or required payload key that the built-in bundle's local views cannot tolerate | The built-in bundle is the rollback floor |
| A change that must reach tablets whose OTA is blocked by the min-version guard | The server offers a bundle only to the APK build it was made for |
| First install of the staging app on a test tablet | The app has to exist before it can update |

When in doubt, ask the SA. If an OTA must carry a journal-adjacent change, the safer path is still an APK.

## 13.5 Procedure: build and install an APK

Never build the release APK on a laptop. It is built by GitHub Actions and signed with the project keystore from the GitHub environment `android-signing`. The keystore is irreplaceable: if it is lost, installed apps cannot be updated. Never create a new keystore.

1. Bump `versionCode` (and `versionName` if the SA asks) in `apps/pos/android/app/build.gradle`. Use a number that has never been used. One OTA bundle targets one `versionCode`, so reusing a code would let a bundle reach the wrong native layer.
2. Commit, merge through the normal route, and push. The workflow builds from `origin`.
3. Trigger the build with the SA's go-ahead.

   Staging app:

   ```bash
   gh workflow run android-release.yml --ref staging \
     -f app_env=staging \
     -f api_url=https://mandalika-pos-staging-538849926142.asia-southeast2.run.app
   ```

   (`backoffice_url` defaults to the staging Backoffice.)

   Production app:

   ```bash
   gh workflow run android-release.yml --ref main \
     -f app_env=production \
     -f api_url=https://mandalika-pos-538849926142.asia-southeast2.run.app \
     -f release_type=test
   ```

   `release_type=production` runs the release debug gate and fails on any debug setting. The workflow refuses a mismatch between `app_env` and `api_url`, and refuses a production app built from the `staging` branch.
4. The workflow runs the quality, database, backend, browser and dependency gates first. If Docker Hub rate-limits the build (`toomanyrequests`), re-run the failed jobs with `gh run rerun <id> --failed`.
5. When it finishes, download the artifact. It holds the APK and `release-manifest.json` (commit, ref, run id, release type, app environment, app id, server address, version name and code, APK checksum, build time). The workflow has already verified the package id, label, bundled config and signature. Store the files outside the repository.
6. Install on a tablet. First confirm the tablet has 0 pending sales. Then install over the existing app and never uninstall:

   ```bash
   adb install -r <path-to-apk>
   ```

   Never clear the app data while items are pending. After installing, check the session and queue survived, sign in, and make one test sale.
7. A staging APK installs next to the production app because its application id is different. Bind it to a test outlet.
8. After a new APK, publish the next OTA for the new `versionCode`. Tablets still on the old APK keep their old bundles and show "Perlu APK baru" in the Backoffice list.

## 13.6 Rollback summary

| Change | How to go back |
|---|---|
| Backoffice | Redeploy the Backoffice from the previous good commit. The server may stay |
| POS OTA | Withdraw the release ("Tarik"), publish a higher version with the fix, check it at the pilot outlet and open it. A bundle that never confirms is rolled back by the updater on that tablet ([Part 2, 12.5](../2-backend-architecture/12-rollback.md)) |
| APK | Ship a new APK with a higher `versionCode`. Never uninstall a tablet that has queued sales |
| Server and database | [Part 2, chapter 12](../2-backend-architecture/12-rollback.md) |

## 13.7 Release checklist

| Step | Done |
|---|---|
| SA has approved this release and the route | |
| Change classified: Backoffice, OTA-safe POS, or APK | |
| Server change (if any) is live first | |
| Tested on staging (and on a staging tablet if POS) | |
| Lockfile updated for any dependency change | |
| Mock-up comparison done (if visual) | |
| Commit is pushed and on the right branch | |
| For OTA: higher version number, target APK version code known, journal guard clean | |
| For APK: `versionCode` bumped, pending sales 0 on the tablet, install over, never uninstall | |
| After release: Pages build green or first tablets updated; STAGING marker correct on staging | |
| After a straight-to-`main` change: `main` merged back into `staging` | |
