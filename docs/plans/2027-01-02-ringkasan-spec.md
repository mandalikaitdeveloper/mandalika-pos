# Spec — Ringkasan penjualan

2027-01-02 · kujangga/redesign-dashboard · Full · Backoffice, all brands

## Discovery

### Problem and impact

Admin, SPV and analyst readers lose sight of important cards when stock names wrap or zero-use promotions fill a grid row. The main measure and its chart should show turnover before refunds. Keep the existing shell, grants and role-specific priorities. No POS, server, report export, accounting, stock, pricing or permission changes.

### Codebase findings and weak points

- Dashboard.tsx:74–83, 219–229 reads the catalogue and promotion list separately and puts cards in a shared row. RingkasanCards.tsx:13,70,121 shows 12 variants and every promotion.
- dashboardView.ts:95–120, 176–206 computes net revenue twice, from the order fallback and the aggregate. Renaming alone would report the wrong measure. metrics.ts:172–184 assigns refunds by refund day. Preserve that rule for net and payments including refund-only periods.
- overview.ts:30–60 and Dashboard.tsx:78–80 preserve roles and route rights. The Inventory matrix (OverviewMatrix.tsx:85) has a different PAR predicate. Keep existing links and use dashboard data for the exact preview.
- Tests in dashboardParity.test.ts:43–88 use shared, frozen backend fixtures. Preserve the net checks. No tablet consumes this view model. No competing Ringkasan PR at discovery.

### Rules and examples

| ID | Rule and source | Acceptance and verification |
|---|---|---|
| BR1 | Approved Omzet KPI, comparison, chart and table use gross sales in the same period | AC1 · 120000 gross, 20000 refunds, previous gross 100000 → 120000, +20%, 100000 after refunds on both paths. Test totals and buckets. |
| BR2 | Refund day and old-server behavior follow metrics.ts and fetchDashboard.ts | AC2 · Refund alone → zero turnover and negative net, no empty summary. Missing refund support → completed sales labeled Penjualan with warning. Test. |
| BR3 | Approved previews and words, existing stock and promo totals | AC3 · 377 depleted variants and 30 unused promos → four stock rows, full count and no zero-use ranking. An empty catalogue cannot imply all stock is safe. Test. |
| BR4 | Approved no-sale state, independent reads and permissions | AC4 · Empty today → one message, switch to 7 days. Never hide a read error. Users without the target grant cannot open restricted destinations. Test and visual. |
| BR5 | Responsive overview and profile order per mockup and overview.ts | AC5 · Long cashier names stay in separate rows, four rankings open details without stretching neighbors. Keep SPV team and analyst reports. Browser. |
| BR6 | Current filters, query windows and navigation per ringkasanView.ts:69–83 | AC6 · Period and outlet changes keep correct scope. Transaction link carries dates. Test cache and browser. |

### Coverage

| Category | Status and basis |
|---|---|
| CV1–4, CV7, CV14 | Clear · approved overview, BR1–6 and AC1–6 |
| CV5–6, CV9–10 | Clear · read only, current product state independent from dated sales. Existing money and stock rules. Failed reads and stale values remain distinguishable. |
| CV8, CV11, CV13 | N/A for writes, integrations, export and personal data changes. Keep existing online reads and recovery. |
| CV12 | Clear · Backoffice only, revert application commits to roll back. |

### Clarifications

2027-01-02 · Owner selected Omzet and the latest interactive mockup with the original labels. The examples are illustrative. Real data, grants and destination routes prevail over simulated links.

Approved 2027-01-02. Implemented locally. Review and verification tracked in the [plan](2027-01-02-ringkasan-plan.md).

Additional owner request on 2027-01-02. Use the same inset for dropdown chevrons in both directions throughout Backoffice. Keep native selection and forced colours. Check the ranking and outlet controls in Chromium.

## Design

The approved Admin desktop frame and empty state are in [mockups](2027-01-02-ringkasan/). Keep the shared PageHeader, outlet control, chart library, kit controls and tokens. Adapt the content grid to the space left by navigation. Use one column on phones and a compact two-column KPI grid. Give long names flexible rows. Only short previews appear inline.

| Screen element | Read and action | Scope and states | Acceptance |
|---|---|---|---|
| Omzet, Transaksi, Produk terjual, Pelanggan teridentifikasi | GET /reports/dashboard or /orders fallback. Period filter, Grafik / Tabel, Lihat transaksi | Existing dashboard access, active outlet, date window, transaction grant. Loading, retry, stale warning, empty and results. | AC1,2,4,6 |
| Stok produk and Promosi | GET /products and /promotions, same outlet. View bounded lists and additional items on demand. | Keep Inventori and Daftar promosi grants. Independent loading, warning, empty and results even without sales. | AC3,4 |
| Peringkat produk, Performa kasir, Operasional | Same aggregate. Terlaris / Terbawah and accessible detail. Real shortcuts. | Role-specific team or analysis shortcuts and current badges. | AC5,6 |

Keep existing endpoints, request shape, authentication and cache scopes. No writes or offline queue. Render a separate gross series from sales, retaining the existing after-refund summary and order-derived totals. Report no comparison for a missing base and Tetap for no change. Only hide sales cards after a successful, truly empty response. Display the timestamp of the sales snapshot. Use the existing full destination pages instead of simulated destination screens.

Release Backoffice through staging first with owner approval. No flag, migration, tablet release or data rollback.
