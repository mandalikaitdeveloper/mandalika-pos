# Part 3 — Change log

| Rev. | Date | Change | By |
|---|---|---|---|
| 00 | 2026-12-21 | First issue. Checked against `main` `517044e9`. | System Analyst |
| 01 | 2026-12-29 | Receipt counter repaired at start, refused writes, banner before the offline lock (3.3, 3.4). | IT Dev |
| 02 | 2026-12-29 | "Ganti kata sandi" in the account menu (6.5). | IT Dev |
| 03 | 2026-12-30 | Tablet updates: the app names its outlet and asks while open; pilot first when releasing (5, 13.3, 13.6). | IT Dev |
| 04 | 2026-12-30 | No CI skip markers, five release gates, Backoffice release steps (8, 12, 13). | IT Dev |
| 05 | 2026-12-30 | Server before Backoffice for the list of cash entries without a shift (13.2). Tablet storage of sent refund payouts (7). | IT Dev |
| 06 | 2026-12-30 | Backoffice session shared by all tabs, sign-out signal, waiting screen (6.5). | IT Dev |
| 07 | 2026-12-31 | Response headers of the websites, written by the build; the Backoffice content policy that only reports (8.7). | IT Dev |
| 08 | 2026-12-31 | Queue report of the tablet and how often the sidebar badges refresh (3, 6). | IT Dev |
| 09 | 2026-12-31 | Full lists refresh once a minute; the browser tab names the Backoffice page (6). | IT Dev |
| 10 | 2026-12-31 | A version that failed to start is not tried again; the updater's statistics and channel addresses are empty (5.1 to 5.3, 13.3). | IT Dev |
| 11 | 2026-12-31 | Deleted customers leave the tablet, what Lepas terminal clears, where the Riwayat and recap copy is kept (2.3, 3.5). | IT Dev |
| 12 | 2026-12-31 | Failed requests read in Indonesian in the Backoffice; faster retry for menu counts and form choices; grey "?" for an unknown count (6.6, 7.2). | IT Dev |
| 13 | 2026-12-31 | The tablet keeps the server id of sent cash entries for the shift recap (3). | IT Dev |
| 14 | 2026-12-31 | Stock, rights and money screens say what did not load instead of an empty list or a zero (6.6). | IT Dev |
| 15 | 2026-12-31 | The tablet says in Indonesian what could not be loaded and offers to try again: sign-in, Riwayat, recap, transfer history, customer profile and search (3.1). | IT Dev |
| 16 | 2027-01-01 | Screen "Riwayat Perubahan" under Sistem (6.3). | IT Dev |
| 17 | 2027-01-01 | Staging copies carry invented customers (12). | IT Dev |
| 18 | 2027-01-01 | The remaining Backoffice buttons and pickers say what did not load and offer to try again; the tablet recap on a stored copy has a retry (3.1, 6.6). | IT Dev |
| 19 | 2027-01-01 | Checked against the code before the release: chapters 1 to 13, names and counts by script, rules by sample. Printing follows the setting, message texts, the browser suite limit, the app version, the style report (1, 12). | IT Dev |
| 20 | 2027-01-01 | Loyalty points and gifts are checked with the server before the sale (2.8). | IT Dev |
| 21 | 2027-01-01 | A tablet update names the app file the tablets run when the code already carries a newer one (2.7, 13.1, 13.3). | IT Dev |
| 22 | 2027-01-02 | Content policy of the browser POS that only reports, build check of both pages, scenario `POS-POLICY` (8.7, 12). | IT Dev |
| 23 | 2027-01-02 | Report directory, return links and filters for Transaksi and Rekap penjualan (6.3). | IT Dev |

## How to add a row

1. Make the change in the part's markdown file, in the same pull request as the code change it describes.
2. Raise Rev. by one (00 to 01) in the FRM-IT-03 block of `README.md`.
3. Add a row here with the date and one line on what changed and why.
4. Tell the team what changed.

## Items not verified for Rev. 00

- Whether the live staging server's CORS list still contains only the two staging sites and the Capacitor origin (taken from the staging plan, chapter 1).
- The values of the Cloudflare Pages build settings and variables (they live in the dashboard, not in the repository, chapter 8).
- Whether the older POS transfer-receive approval PIN flow is planned for removal (chapter 2).
- The POS touch and motion numbers in chapter 9 (for example sheet slides of 150 to 200 ms, 44 to 48 dp chips) come from the UX direction plan and were not measured in the build.

## Related documents

These repository paths feed Part 3.

- `README.md`, `AGENTS.md`, `ONBOARDING.md` (fixed 2026-12-21, PR #233), `RUNBOOK.md`, `HANDOFF.md`
- `apps/pos/NATIVE.md`, `apps/pos/STORE_LISTING.md`
- `docs/plans/2026-10-27-pos-ux-direction.md` (POS "Kertas & Emas" direction and copy rules)
- `docs/plans/2026-11-06-kaca-fidelity-gaps.md`, `docs/plans/2026-11-12-receipt-designer-fidelity/`
- `docs/plans/2026-12-20-staging-plan.md`
- `docs/runbooks/staging.md`
- `docs/runbooks/brand-builds.md`
- `docs/runbooks/browser-pos-support-policy.md`
- `docs/runbooks/ci-mirror-org.md`
- `docs/audits/react-doctor-handoff.md`
- `tests/browser/README.md`
- `scripts/ci/README.md`, `scripts/ci/app_env_guard.mjs`, `scripts/ota-release.sh`, `scripts/lib/ota-journal-guard.sh`
- `.github/workflows/android-release.yml`, `quality.yml`, `browser.yml`, `react-doctor.yml`
