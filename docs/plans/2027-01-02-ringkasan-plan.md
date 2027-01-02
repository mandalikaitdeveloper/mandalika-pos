# Plan — Ringkasan penjualan

2027-01-02 · kujangga/redesign-dashboard · staging · Full · [Spec](2027-01-02-ringkasan-spec.md)

Implement the approved web mockup for the active outlet. Show gross turnover and retain net and refund figures separately.
Preserve the current dashboard routes and role order. Keep the catalogue, order and promotion reads intact.
Use existing responsive primitives and real permissions. Keep all mock data outside production code.
Verify empty, busy, failed and restricted states and both calculation paths.
No new workflows, endpoint changes, releases or changes outside Backoffice and its tests and documentation.

## Tasks

Paths below are relative to apps/backoffice/src/screens/dashboard unless prefixed with / for the repository root.

| # | Track | Layer | Files | Skill | Rules | Verification | Depends |
|---|---|---|---|---|---|---|---|
| T1 | fe-bo | Turnover | dashboardView.ts, fetchDashboard.ts, dashboardParity.test.ts, omzet.test.ts, metrics.ts as needed | frontend-dev-flow C/E | F01–03,09,15 | AC1–2 failing first, run dashboard tests | – |
| T2 | fe-bo | Previews | RingkasanCards.tsx, RingkasanCards.test.tsx, ProductRanking.tsx, rankingView.ts, rankingView.test.tsx, components.tsx, kpi.test.tsx | frontend-dev-flow C/E | F02,05–09,18 | AC3–5 red first, run dashboard tests | T1 |
| T3 | fe-bo | Screen | ../Dashboard.tsx, dashboard.css, OverviewCards.tsx, Charts.tsx, ringkasanView.ts, ringkasanView.test.ts, OverviewCards.test.tsx, dashboardActions.test.tsx | frontend-dev-flow C/E | F01–09,18–20 | AC1–6 red first, dashboard tests and typecheck | T2 |
| T4 | fe-bo | Browser | /tests/browser/backoffice-dashboard-scenarios.ts, /tests/browser/backoffice-catalogue-scenarios.ts, /tests/browser/backoffice-scenarios.ts, /tests/browser/required-scenarios.json | frontend-dev-flow F | F13,18–20 | Existing Ringkasan scenarios, visually compare 390, 834, 1024, 1366, 1440 and 1920 | T3 |
| T4b | fe-bo | Native dropdown insets | /apps/backoffice/src/erp.css, /apps/backoffice/src/outlet.tsx, /tests/browser/backoffice-dashboard-scenarios.ts | frontend-dev-flow | F06–07,18–19 | Browser styles, open/closed, forced colors | T4 |
| T5 | docs | QA | /docs/handbook/1-qa-security/05e-ota-apk-reports.md, /docs/handbook/1-qa-security/README.md, /docs/handbook/3-frontend-ui-ux/{README,10-tokens-components,99-change-log}.md, /docs/handbook/1-qa-security/99-change-log.md, /HANDOFF.md | frontend-dev-flow 0 | HB 1/05e, 3/10 | Check QA examples, links and diff | T4b |
| T6 | fe-bo | Review fixes | ../Dashboard.tsx, OverviewCards.tsx, ProductRanking.tsx, RingkasanCards.tsx, ringkasanView.ts, ringkasanView.test.ts, /tests/browser/backoffice-dashboard-scenarios.ts | bug-fix | F02,18 | Failed catalogue poll and first sale with search open, incomplete refund data | T5 |
| T7 | fe-bo | Filter widths | /apps/backoffice/src/erp.css | bug-fix | F18,19 | BO-COLUMNS at 1280 and 1366 px | T4b |
| T8 | fe-bo | Typed order fixtures | omzet.test.ts | bug-fix | F09 | Backoffice test config, browser typecheck and turnover tests | T1 |

## Execution Context

- Owner approved the exact latest mockup and requested implementation on 2027-01-02. Flow §5. No unresolved business assumptions.
- Full execution, Codex session with independent review. Sequential Backoffice tasks. Base 577258f1. No contract change.
- Backoffice staging before production, no push or release here.

- Owner approved merging updated staging (854fb3cf) and requested a shared dropdown spacing fix. Merge 719e03d5 kept the separate Stok Minus count.

## Ledger

| Stage | Task | Agent | Commit | Command | Exit | Evidence |
|---|---|---|---|---|---|---|
| Baseline | Backoffice | Codex | 577258f1 | corepack pnpm --filter @mandalika/backoffice test | 0 | 3362 passed, 1 skipped |
| Build | T1 | Codex | 666530a8 | Backoffice test src/screens/dashboard | 0 | 19 new failures before change, 206 passing afterwards. Net fixtures unchanged. |
| Build | T2 | Codex | 450f9eef | Backoffice test src/screens/dashboard | 0 | 8 failed before change, 210 passed afterwards. |
| Build | T3 | Codex | 0bc66ed7 | Backoffice test src/screens/dashboard and tsc -p apps/backoffice/tsconfig.json | 0 | 3 card failures and 1 date failure first, 214 passed afterwards. |
| Build | T4 | Codex | fdcb65d2 | Chromium BO-PAGES-CSV, BO-CATALOGUE-CACHE, BO-DASHBOARD-AGGREGATE | 0 | 3 passed. Admin, SPV and analyst smoke checks. |
| Build | T4b | Codex | 78f8f794 | Chromium BO-DASHBOARD-AGGREGATE | 0 | Inset failed first, passed after fix. Both dropdowns flipped on open and retained native forced-colors rendering. |
| Docs | T5 | Codex | ce05adb0 | Check plan links and handbook revisions, git diff --check | 0 | Part 1 rev 34, Part 3 rev 23. |
| Review fixes | T6 | Codex | 9fa7aa41 | Dashboard tests, Backoffice tsc, Chromium repro | 0 | 216 passed, search survives first sale. All four dialogs show retry during a failed refresh. |
| Filter layout | T7 | Codex | 961b83c7 | BO-COLUMNS and BO-DASHBOARD-AGGREGATE | 0 | The extra inset left too little room at 1280 px. Reflow five filters into two rows through 82 rem. Both scenarios passed unchanged. |
| Test fixture | T8 | Codex | 13ea7b52 | Backoffice test tsc, typecheck:browser, omzet.test | 0 | TS2352 identified an incomplete example order. All four turnover tests and both type checks passed with required fields supplied. Independent review returned ship. |

## Record

Security gate: closed on 13ea7b52.

Compared desktop, tablet and phone screens at 320, 390, 834, 1024, 1366, 1440 and 1920 px. Kept the application's navigation widths, live routes and badges. The kit and chart library retain their colours and axis spacing. On narrow screens the cashier name gets its own line. On desktop long data can wrap within the bounded previews. No horizontal page overflow. Keyboard, 200% text, error/retry, stale warning and restricted links checked with synthetic data.

Round one found refresh warnings behind dialogs (RingkasanCards.tsx:61), a stock search remount on the first sale (Dashboard.tsx:216), and overly broad empty wording for old servers. Reproduced in Chromium and a unit test. T6 shares the warnings with the affected dialogs, preserves the grid and qualifies the message. The independent reviewer verified all three fixes on 9fa7aa41 and returned ship.

The full local Chromium run stopped at BO-COLUMNS after 33 passes. T7 fixed the affected layout and the reviewer returned ship. The two targeted Chromium scenarios passed after T7. The full browser run continues through PR CI.

Implementation complete. [PR #289](https://github.com/mandalikaitdeveloper/mandalika-pos/pull/289) targets staging for cross-device review. Full verification pending on the PR. The three focused browser flows passed before the merge. The dashboard scenario was repeated after the merge. A local concurrent spreadsheet test exceeded five seconds and passed in isolation. A subsequent run crossed the red phase of T6. Local unit runs passed on POS (3207), Backoffice (3464, one skipped), sync (991) and printer (241) before T8. Use the PR checks for the final revision, builds and schema check. No deployment.
