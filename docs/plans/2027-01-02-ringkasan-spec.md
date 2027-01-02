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

Ready: 2027-01-02, user approved implementation of this mockup.
